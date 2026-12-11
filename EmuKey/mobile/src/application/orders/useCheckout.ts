// Các hook điều phối quy trình checkout đơn hàng (khôi phục đơn dở, tạo đơn, tải và xác nhận điều khoản) và áp dụng mã khuyến mãi ở tầng application.
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  acceptServiceTerms,
  createOrder,
  getOrder,
  getOrderTerms,
  MobileApiError,
  quotePromotion,
  type MobileCreateOrderInput,
  type MobileOrderDetail,
  type MobileOrderTerms,
  type MobilePromotionQuote,
} from '../../infrastructure/api/client';
import {
  clearCheckoutIntent,
  readCheckoutIntent,
} from '../../infrastructure/checkout-intent';
import { useCustomerSession } from '../auth/useCustomerSession';
import { markFocusRefreshStale } from '../navigation/useSafeFocusRefresh';
import { describeRequestError } from '../requestError';

export type TermsLoadState = 'idle' | 'loading' | 'ready' | 'error';
export type RecoveryResult = 'recovered' | 'none' | 'error';

// Các trạng thái kết thúc luồng checkout; khi đạt tới các trạng thái này cần xóa checkout intent lưu trên thiết bị.
const TERMINAL_CHECKOUT_STATUSES = new Set([
  'PAYMENT_ACCEPTED',
  'CANCELLED',
  'EXPIRED',
]);

/**
 * Hook quản lý vòng đời đơn hàng trong luồng checkout: khôi phục đơn chưa hoàn tất,
 * tạo đơn mới, tải và xác nhận điều khoản dịch vụ có khóa chống thao tác đồng thời.
 */
export function useCheckoutOrder(initialOrderId?: string) {
  const { user } = useCustomerSession();
  const userId = user?.id;
  const [order, setOrder] = useState<MobileOrderDetail | null>(null);
  const [terms, setTerms] = useState<MobileOrderTerms | null>(null);
  const [termsState, setTermsState] = useState<TermsLoadState>('idle');
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const actionLockRef = useRef(false);
  const lockOwnerRef = useRef<number | null>(null);
  const nextLockIdRef = useRef(0);
  const recoveringRef = useRef(false);
  const recoveryBlockedRef = useRef(false);
  const recoveryGenerationRef = useRef(0);
  const termsGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const lastTermsIdentityRef = useRef<string>('');

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      recoveryGenerationRef.current += 1;
      termsGenerationRef.current += 1;
    };
  }, []);

  const loadTerms = useCallback(async (orderId: string) => {
    const gen = ++termsGenerationRef.current;
    setError(null);
    setTermsState('loading');
    try {
      const loaded = await getOrderTerms(orderId);
      if (!mountedRef.current || gen !== termsGenerationRef.current) return null;
      const identity = `${orderId}:${loaded.version}:${loaded.hash}`;
      // Đặt lại trạng thái đã tích đồng ý nếu phiên bản hoặc nội dung (hash) điều khoản thay đổi.
      if (lastTermsIdentityRef.current !== identity) {
        setAccepted(false);
        lastTermsIdentityRef.current = identity;
      }
      setTerms(loaded);
      setTermsState('ready');
      return loaded;
    } catch {
      if (!mountedRef.current || gen !== termsGenerationRef.current) return null;
      setTermsState('error');
      setError('Không thể tải điều khoản. Vui lòng thử lại.');
      return null;
    }
  }, []);

  const resumeOrder = useCallback(
    async (orderId: string): Promise<MobileOrderDetail | null> => {
      if (actionLockRef.current) return null;
      const opId = ++nextLockIdRef.current;
      actionLockRef.current = true;
      lockOwnerRef.current = opId;
      setBusy(true);
      setError(null);
      try {
        const fetched = await getOrder(orderId);
        if (!mountedRef.current) return null;
        setOrder(fetched);
        if (TERMINAL_CHECKOUT_STATUSES.has(fetched.orderStatus)) {
          await clearCheckoutIntent(user?.id, fetched.id);
        } else if (fetched.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE') {
          await loadTerms(fetched.id);
        }
        return fetched;
      } catch {
        if (!mountedRef.current) return null;
        setError('Không thể mở đơn hàng.');
        return null;
      } finally {
        if (lockOwnerRef.current === opId) {
          actionLockRef.current = false;
          lockOwnerRef.current = null;
        }
        if (mountedRef.current) setBusy(false);
      }
    },
    [loadTerms, user?.id],
  );

  const recoverPendingIntent = useCallback(
    async (
      planId: string,
      draftId?: string,
      deviceQuantity?: number,
      durationMonths?: number,
    ): Promise<RecoveryResult> => {
      if (!user?.id || initialOrderId || order) return 'none';
      if (actionLockRef.current && !recoveringRef.current) return 'none';

      const opId = ++nextLockIdRef.current;
      const gen = ++recoveryGenerationRef.current;
      actionLockRef.current = true;
      lockOwnerRef.current = opId;
      recoveringRef.current = true;
      recoveryBlockedRef.current = false;
      setRecovering(true);
      setRecoveryError(null);

      try {
        const intent = await readCheckoutIntent(user.id, {
          planId,
          ...(draftId ? { draftId } : {}),
          ...(deviceQuantity !== undefined ? { deviceQuantity } : {}),
          ...(durationMonths !== undefined ? { durationMonths } : {}),
        });
        if (recoveryGenerationRef.current !== gen || !intent) return 'none';

        const fetched = await getOrder(intent.orderId);
        if (recoveryGenerationRef.current !== gen) return 'none';
        if (fetched.orderType === 'RENEWAL') return 'none';
        // Đơn đã kết thúc thì dọn checkout intent cũ để người dùng có thể tạo đơn mới sạch sẽ.
        if (TERMINAL_CHECKOUT_STATUSES.has(fetched.orderStatus)) {
          await clearCheckoutIntent(user.id, intent.orderId);
          return 'none';
        }
        setOrder(fetched);
        if (fetched.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE') {
          await loadTerms(fetched.id);
        }
        return 'recovered';
      } catch {
        if (recoveryGenerationRef.current !== gen) return 'none';
        // Chặn tạo đơn mới khi chưa xác minh được intent cũ để tránh tạo trùng đơn hàng ngoài ý muốn.
        recoveryBlockedRef.current = true;
        setRecoveryError('Không thể kiểm tra đơn hàng chưa hoàn tất. Vui lòng thử lại.');
        return 'error';
      } finally {
        if (lockOwnerRef.current === opId) {
          actionLockRef.current = false;
          lockOwnerRef.current = null;
        }
        if (recoveryGenerationRef.current === gen) {
          recoveringRef.current = false;
          setRecovering(false);
        }
      }
    },
    [initialOrderId, loadTerms, order, user?.id],
  );

  useEffect(() => {
    if (initialOrderId) {
      void resumeOrder(initialOrderId);
    }
  }, [initialOrderId, resumeOrder]);

  const prepareOrder = useCallback(
    async (
      input: MobileCreateOrderInput,
      draftId?: string,
    ): Promise<MobileOrderDetail | null> => {
      if (actionLockRef.current || recoveringRef.current || recoveryBlockedRef.current) {
        return null;
      }
      const opId = ++nextLockIdRef.current;
      actionLockRef.current = true;
      lockOwnerRef.current = opId;
      setBusy(true);
      setError(null);
      try {
        const created = userId
          ? await createOrder(input, undefined, { userId, ...(draftId ? { draftId } : {}) })
          : await createOrder(input);
        markFocusRefreshStale();
        if (!mountedRef.current) return created;
        setOrder(created);
        if (created.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE') {
          await loadTerms(created.id);
        }
        return created;
      } catch (cause) {
        if (!mountedRef.current) return null;
        if (cause instanceof MobileApiError && cause.status === 404) {
          setError('Gói bản quyền không còn khả dụng. Vui lòng chọn lại gói.');
        } else if (cause instanceof MobileApiError && cause.status === 422 && cause.message) {
          setError(cause.message);
        } else {
          setError('Không thể tạo đơn hàng. Bạn có thể thử lại an toàn.');
        }
        return null;
      } finally {
        if (lockOwnerRef.current === opId) {
          actionLockRef.current = false;
          lockOwnerRef.current = null;
        }
        if (mountedRef.current) setBusy(false);
      }
    },
    [loadTerms, userId],
  );

  const acceptTerms = useCallback(async (): Promise<MobileOrderDetail | null> => {
    if (
      actionLockRef.current ||
      !order ||
      !accepted ||
      !terms ||
      termsState !== 'ready'
    ) {
      return null;
    }
    const opId = ++nextLockIdRef.current;
    actionLockRef.current = true;
    lockOwnerRef.current = opId;
    setBusy(true);
    setError(null);
    try {
      const updated = await acceptServiceTerms(order, terms);
      markFocusRefreshStale();
      if (!mountedRef.current) return updated;
      setOrder(updated);
      if (TERMINAL_CHECKOUT_STATUSES.has(updated.orderStatus)) {
        await clearCheckoutIntent(user?.id, updated.id);
      }
      return updated;
    } catch (cause) {
      if (!mountedRef.current) return null;
      if (cause instanceof MobileApiError && cause.status === 409) {
        // Xung đột trạng thái đơn hoặc phiên bản điều khoản: tải lại đơn và điều khoản mới nhất để đồng bộ UI.
        const refreshed = await getOrder(order.id).catch(() => null);
        if (!mountedRef.current) return null;
        let reloadedTerms: MobileOrderTerms | null = null;
        if (refreshed) {
          setOrder(refreshed);
          if (TERMINAL_CHECKOUT_STATUSES.has(refreshed.orderStatus)) {
            await clearCheckoutIntent(user?.id, refreshed.id);
          } else if (refreshed.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE') {
            reloadedTerms = await loadTerms(refreshed.id);
          }
        }
        if (
          mountedRef.current &&
          (!refreshed ||
            refreshed.orderStatus !== 'WAITING_SERVICE_TERMS_ACCEPTANCE' ||
            reloadedTerms)
        ) {
          setError('Trạng thái đơn hoặc phiên bản điều khoản đã thay đổi. Đã tải lại thông tin mới nhất.');
        }
      } else {
        setError('Không thể xác nhận điều khoản của đơn hàng.');
      }
      return null;
    } finally {
      if (lockOwnerRef.current === opId) {
        actionLockRef.current = false;
        lockOwnerRef.current = null;
      }
      if (mountedRef.current) setBusy(false);
    }
  }, [accepted, loadTerms, order, terms, termsState, user?.id]);

  const resetOrder = useCallback(() => {
    termsGenerationRef.current += 1;
    setOrder(null);
    setTerms(null);
    setTermsState('idle');
    setAccepted(false);
    setError(null);
    lastTermsIdentityRef.current = '';
  }, []);

  return {
    order,
    terms,
    termsState,
    accepted,
    setAccepted,
    busy,
    recovering,
    recoveryError,
    error,
    setError,
    loadTerms,
    resumeOrder,
    recoverPendingIntent,
    prepareOrder,
    acceptTerms,
    resetOrder,
  };
}

export interface PromotionQuoteConfig {
  readonly planId?: string;
  readonly targetLicenseId?: string;
  readonly deviceQuantity?: number;
  readonly durationMonths?: 1 | 2 | 3 | 6 | 12;
}

/**
 * Hook quản lý nhập, báo giá (quote) và gỡ mã khuyến mãi; tự động reset mã khi cấu hình gói/số thiết bị/thời hạn thay đổi.
 */
export function usePromotionQuote(config: PromotionQuoteConfig | null) {
  const [codeInput, setCodeInputState] = useState('');
  const [quote, setQuote] = useState<MobilePromotionQuote | null>(null);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const quoteGenRef = useRef(0);
  const mountedRef = useRef(true);
  const applyingRef = useRef(false);

  const planId = config?.planId;
  const targetLicenseId = config?.targetLicenseId;
  const deviceQuantity = config?.deviceQuantity;
  const durationMonths = config?.durationMonths;

  const configKey = `${planId ?? ''}|${targetLicenseId ?? ''}|${deviceQuantity ?? ''}|${durationMonths ?? ''}`;
  const prevConfigKeyRef = useRef(configKey);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      quoteGenRef.current += 1;
    };
  }, []);

  useEffect(() => {
    // Khi thông số đơn hàng thay đổi, hủy báo giá cũ vì điều kiện áp dụng mã khuyến mãi có thể không còn khớp.
    if (prevConfigKeyRef.current !== configKey) {
      prevConfigKeyRef.current = configKey;
      quoteGenRef.current += 1;
      applyingRef.current = false;
      setQuote(null);
      setCodeInputState('');
      setError(null);
      setApplying(false);
    }
  }, [configKey]);

  const setCodeInput = useCallback((value: string) => {
    setCodeInputState(value);
    setError(null);
  }, []);

  const apply = useCallback(async (): Promise<MobilePromotionQuote | null> => {
    const trimmed = codeInput.trim().toUpperCase();
    if (!planId || !trimmed || applyingRef.current) return null;
    const gen = ++quoteGenRef.current;
    applyingRef.current = true;
    setApplying(true);
    setError(null);
    try {
      const result = await quotePromotion({
        planId,
        code: trimmed,
        ...(targetLicenseId ? { targetLicenseId } : {}),
        ...(typeof deviceQuantity === 'number' ? { deviceQuantity } : {}),
        ...(durationMonths ? { durationMonths } : {}),
      });
      if (!mountedRef.current || gen !== quoteGenRef.current) return null;
      setQuote(result);
      setCodeInputState(result.code);
      return result;
    } catch (cause) {
      if (!mountedRef.current || gen !== quoteGenRef.current) return null;
      setQuote(null);
      if (cause instanceof MobileApiError && cause.status === 422 && cause.message) {
        setError(cause.message);
      } else {
        setError(
          describeRequestError(
            cause,
            'Không thể áp dụng mã khuyến mãi. Vui lòng thử lại.',
          ),
        );
      }
      return null;
    } finally {
      if (gen === quoteGenRef.current) {
        applyingRef.current = false;
        if (mountedRef.current) setApplying(false);
      }
    }
  }, [codeInput, deviceQuantity, durationMonths, planId, targetLicenseId]);

  const remove = useCallback(() => {
    quoteGenRef.current += 1;
    applyingRef.current = false;
    setQuote(null);
    setCodeInputState('');
    setError(null);
    setApplying(false);
  }, []);

  return {
    codeInput,
    setCodeInput,
    quote,
    applying,
    error,
    apply,
    remove,
  };
}
