// Hook theo dõi trạng thái thanh toán SePay, tiến trình cấp/gia hạn bản quyền, mở phiên thanh toán và xử lý deep link quay về ở tầng application.
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking } from 'react-native';

import {
  createCheckout,
  getLicense,
  getOrder,
  getPaymentRetryDecision,
  listPaymentHistory,
  type MobileCheckoutSession,
  type MobileLicense,
  type MobileOrderDetail,
} from '../../infrastructure/api/client';
import type {
  PaymentHistoryDto,
  PaymentRetryDecisionDto,
} from '../../infrastructure/api/generated';
import { clearCheckoutIntent } from '../../infrastructure/checkout-intent';
import { useCustomerSession } from '../auth/useCustomerSession';
import { providerHandoffLabel, providerLicenseReady } from '../licenses/licensePresentation';
import { markFocusRefreshStale } from '../navigation/useSafeFocusRefresh';
import { matchesPaymentReturn } from './sepayHelpers';

// Chu kỳ polling trạng thái đơn hàng và bản quyền (5 giây) khi đang chờ thanh toán hoặc cấp phát.
const POLL_INTERVAL_MS = 5_000;

/**
 * Hook điều phối màn hình thanh toán đơn hàng: polling trạng thái đơn/bản quyền, kiểm tra quyền thử lại SePay,
 * mở phiên checkout WebView và lắng nghe URL quay về từ cổng thanh toán.
 */
export function usePaymentStatus(orderId: string, activeScreen = true) {
  const { user } = useCustomerSession();
  const [order, setOrder] = useState<MobileOrderDetail | null>(null);
  const [license, setLicense] = useState<MobileLicense | null>(null);
  const [checkout, setCheckout] = useState<MobileCheckoutSession | null>(null);
  const [decision, setDecision] = useState<PaymentRetryDecisionDto | null>(null);
  const [paymentHistory, setPaymentHistory] = useState<PaymentHistoryDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [licenseReady, setLicenseReady] = useState(false);
  const [licenseProgress, setLicenseProgress] = useState<string | null>(null);

  const checkoutRef = useRef<MobileCheckoutSession | null>(null);
  checkoutRef.current = checkout;
  const generationRef = useRef(0);
  const nextRefresh = useRef(0);
  const appliedRefresh = useRef(0);
  const inFlightRef = useRef(false);
  const inFlightIdRef = useRef<number | null>(null);

  const refresh = useCallback(async () => {
    const gen = generationRef.current;
    const refreshId = ++nextRefresh.current;
    inFlightRef.current = true;
    inFlightIdRef.current = refreshId;
    const canApply = () =>
      gen === generationRef.current && refreshId > appliedRefresh.current;
    try {
      const value = await getOrder(orderId);
      if (!canApply()) return;

      const [nextDecision, historyRows] =
        value.orderStatus === 'WAITING_PAYMENT'
          ? await Promise.all([
              getPaymentRetryDecision(value.id),
              listPaymentHistory({ orderId: value.id }).catch(() => [] as PaymentHistoryDto[]),
            ])
          : [null, [] as PaymentHistoryDto[]];
      if (!canApply()) return;

      let ready = false;
      let progress: string | null = null;
      let loadedLicense: MobileLicense | null = null;

      if (value.orderStatus === 'PAYMENT_ACCEPTED') {
        if (
          value.orderType === 'RENEWAL' &&
          value.targetLicenseId &&
          value.renewalStatus === 'CONFIRMED' &&
          value.renewalExpiresAt
        ) {
          loadedLicense = await getLicense(value.targetLicenseId);
          // So sánh theo giây để bỏ qua sai lệch mili giây khi kiểm tra hạn mới của đơn gia hạn đã đồng bộ chưa.
          const expiryUpdated =
            Math.floor(Date.parse(loadedLicense.expiresAt) / 1000) >=
            Math.floor(Date.parse(value.renewalExpiresAt) / 1000);
          if (loadedLicense.fulfillmentMode === 'PROVIDER_HANDOFF') {
            progress = providerHandoffLabel(
              expiryUpdated
                ? loadedLicense
                : {
                    ...loadedLicense,
                    status: 'PENDING_ONCHAIN',
                    activationKeyTrustStatus: 'PENDING_FINALITY',
                  },
            );
          }
          ready =
            providerLicenseReady(loadedLicense) &&
            loadedLicense.status === 'ACTIVE' &&
            loadedLicense.activationKeyTrustStatus === 'TRUSTED' &&
            ['CONFIRMED', 'CHAIN_CONFIRMED'].includes(loadedLicense.finality) &&
            expiryUpdated;
        } else if (value.licenseId) {
          loadedLicense = await getLicense(value.licenseId);
          if (loadedLicense.fulfillmentMode === 'PROVIDER_HANDOFF') {
            progress = providerHandoffLabel(loadedLicense);
          }
          ready =
            providerLicenseReady(loadedLicense) &&
            loadedLicense.status === 'ACTIVE' &&
            loadedLicense.activationKeyTrustStatus === 'TRUSTED' &&
            ['CONFIRMED', 'CHAIN_CONFIRMED'].includes(loadedLicense.finality);
        }
      }

      if (!canApply()) return;
      if (
        value.orderStatus === 'PAYMENT_ACCEPTED' ||
        value.orderStatus === 'CANCELLED' ||
        value.orderStatus === 'EXPIRED'
      ) {
        // Đơn đã rời trạng thái chờ thanh toán: xóa checkout intent và đánh dấu làm mới các màn hình danh sách.
        void clearCheckoutIntent(user?.id, value.id);
        markFocusRefreshStale();
      }
      appliedRefresh.current = refreshId;
      setOrder(value);
      setDecision(nextDecision);
      setPaymentHistory(historyRows);
      setLicense(loadedLicense);
      setLicenseReady(ready);
      setLicenseProgress(progress);
      setError(null);
    } catch {
      if (!canApply()) return;
      appliedRefresh.current = refreshId;
      setDecision(null);
      setError('Không thể cập nhật trạng thái đơn hàng.');
    } finally {
      if (inFlightIdRef.current === refreshId) {
        inFlightRef.current = false;
        inFlightIdRef.current = null;
      }
      if (gen === generationRef.current && refreshId === appliedRefresh.current) {
        setLoading(false);
      }
    }
  }, [orderId, user?.id]);

  const handlePaymentReturn = useCallback(
    (url: string): boolean => {
      if (
        !matchesPaymentReturn(
          url,
          orderId,
          checkoutRef.current?.checkoutFields.success_url,
        )
      ) {
        return false;
      }
      setCheckout(null);
      setError(
        'Đã quay lại từ cổng thanh toán. Hệ thống đang kiểm tra trạng thái đơn từ backend.',
      );
      void refresh();
      return true;
    },
    [orderId, refresh],
  );

  useEffect(() => {
    const subscription = Linking.addEventListener('url', ({ url }) => {
      handlePaymentReturn(url);
    });
    void Promise.resolve(Linking.getInitialURL?.())
      .then((url) => {
        if (url) handlePaymentReturn(url);
      })
      .catch(() => undefined);
    return () => subscription?.remove?.();
  }, [handlePaymentReturn]);

  // Trạng thái kết thúc polling: đơn đã hủy/hết hạn hoặc đã nhận tiền và bản quyền sẵn sàng.
  const isTerminal =
    order?.orderStatus === 'CANCELLED' ||
    order?.orderStatus === 'EXPIRED' ||
    (order?.orderStatus === 'PAYMENT_ACCEPTED' && licenseReady);

  useEffect(() => {
    generationRef.current += 1;
    setLoading(true);
    void refresh();
    return () => {
      generationRef.current += 1;
    };
  }, [orderId, refresh]);

  useEffect(() => {
    // Tạm dừng polling khi màn hình không active, đang mở WebView SePay hoặc đã đạt trạng thái cuối.
    if (!activeScreen || Boolean(checkout) || isTerminal) return undefined;

    const timer = setInterval(() => {
      if (AppState.currentState !== 'background' && !inFlightRef.current) {
        void refresh();
      }
    }, POLL_INTERVAL_MS);
    const foreground = AppState.addEventListener('change', (state) => {
      if (state === 'active' && !inFlightRef.current) {
        void refresh();
      }
    });
    return () => {
      clearInterval(timer);
      foreground?.remove?.();
    };
  }, [activeScreen, checkout, isTerminal, orderId, refresh]);

  const openCheckout = useCallback(async (): Promise<MobileCheckoutSession | null> => {
    if (busy) return null;
    setBusy(true);
    setError(null);
    try {
      const latest = await getPaymentRetryDecision(orderId);
      setDecision(latest);
      if (!latest.allowed && !latest.canResume) {
        return null;
      }
      const session = await createCheckout(orderId);
      // Chỉ chấp nhận URL cổng thanh toán qua HTTPS để tránh mở liên kết không an toàn trong WebView.
      if (!session.checkoutUrl.startsWith('https://')) {
        throw new Error('UNSAFE_CHECKOUT_URL');
      }
      setCheckout(session);
      return session;
    } catch {
      setDecision(null);
      setError('Không thể tạo phiên thanh toán SePay.');
      return null;
    } finally {
      setBusy(false);
    }
  }, [busy, orderId]);

  const closeCheckout = useCallback(() => {
    setCheckout(null);
    setDecision(null);
    void refresh();
  }, [refresh]);

  const hasOpenReview = paymentHistory.some((item) => item.reviewStatus === 'OPEN');

  return {
    order,
    license,
    checkout,
    decision,
    paymentHistory,
    hasOpenReview,
    loading,
    busy,
    error,
    licenseReady,
    licenseProgress,
    refresh,
    openCheckout,
    closeCheckout,
    handlePaymentReturn,
  };
}
