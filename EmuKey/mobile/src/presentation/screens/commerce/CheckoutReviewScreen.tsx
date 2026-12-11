/**
 * Màn hình xem lại cấu hình mua, áp dụng mã khuyến mãi và tạo đơn hàng trong tầng presentation.
 * Bao gồm cả `CheckoutScreen` để giữ tương thích với route checkout cũ và bộ test hiện có.
 */
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { useCart } from '../../../application/cart/cartContext';
import {
  useCheckoutOrder,
  usePromotionQuote,
} from '../../../application/orders/useCheckout';
import { orderStatusLabel } from '../../../application/orders/orderPresentation';
import type { MobileCreateOrderInput } from '../../../infrastructure/api/client';
import { KeyValueList } from '../../components/KeyValueList';
import { PromotionCodeBox } from '../../components/PromotionCodeBox';
import { TermsAcceptance } from '../../components/TermsAcceptance';
import { AppHeader } from '../../components/layout/AppHeader';
import { BottomActionBar } from '../../components/layout/BottomActionBar';
import { Screen } from '../../components/layout/Screen';
import { AppButton } from '../../components/ui/AppButton';
import { AppText } from '../../components/ui/AppText';
import { InlineNotice } from '../../components/ui/InlineNotice';
import { SurfaceCard } from '../../components/ui/SurfaceCard';
import { formatDateTimeVi, formatPlanDisplayName, formatVnd } from '../../formatters';
import { spacing } from '../../theme/tokens';

export interface CheckoutReviewScreenProps {
  readonly draftId?: string;
  readonly orderId?: string;
  readonly productId?: string;
  readonly planId?: string;
  readonly productName?: string;
  readonly planName?: string;
  readonly priceVnd?: number;
  readonly deviceQuantity?: number;
  readonly durationMonths?: 1 | 2 | 3 | 6 | 12;
  readonly customized?: boolean;
  readonly onBack: () => void;
  readonly onOpenTerms: (orderId: string) => void;
  readonly onOpenPayment: (orderId: string) => void;
}

/**
 * Hiển thị thông tin tóm tắt gói đã chọn, cho phép áp mã giảm giá và xác nhận tạo đơn hàng.
 * Tự động khôi phục phiên tạo đơn dang dở, đối chiếu giá snapshot từ server rồi điều hướng sang điều khoản hoặc thanh toán.
 */
export function CheckoutReviewScreen({
  draftId,
  orderId,
  planId,
  productName,
  planName,
  priceVnd,
  deviceQuantity,
  durationMonths,
  customized = false,
  onBack,
  onOpenTerms,
  onOpenPayment,
}: CheckoutReviewScreenProps) {
  const { attachOrderToDraft } = useCart();
  const { order, busy, recovering, recoveryError, error, prepareOrder, recoverPendingIntent } =
    useCheckoutOrder(orderId);
  const promotion = usePromotionQuote(
    planId
      ? {
          planId,
          ...(customized && deviceQuantity ? { deviceQuantity } : {}),
          ...(customized && durationMonths ? { durationMonths } : {}),
        }
      : null,
  );
  const [priceAckRequired, setPriceAckRequired] = useState(false);

  // Tự động kiểm tra intent tạo đơn còn dang dở khi chưa có orderId để tránh tạo trùng đơn hàng.
  useEffect(() => {
    if (!orderId && planId) {
      void recoverPendingIntent(planId, draftId, customized ? deviceQuantity : undefined, customized ? durationMonths : undefined);
    }
  }, [customized, deviceQuantity, draftId, durationMonths, orderId, planId, recoverPendingIntent]);

  const expectedPriceVnd = promotion.quote ? promotion.quote.payableVnd : priceVnd;
  const priceChanged = Boolean(
    order && typeof expectedPriceVnd === 'number' && order.priceVndSnapshot !== expectedPriceVnd,
  );

  useEffect(() => {
    if (priceChanged) setPriceAckRequired(true);
  }, [priceChanged]);

  // Xác nhận tạo đơn mới (hoặc tiếp tục đơn đã có), gắn orderId vào draft giỏ hàng và rẽ nhánh theo trạng thái đơn.
  const confirmConfiguration = async () => {
    if (order) {
      if (order.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE') {
        onOpenTerms(order.id);
      } else {
        onOpenPayment(order.id);
      }
      return;
    }
    if (!planId) return;
    const payload: MobileCreateOrderInput = {
      planId,
      ...(customized && deviceQuantity ? { deviceQuantity } : {}),
      ...(customized && durationMonths ? { durationMonths } : {}),
      ...(promotion.quote ? { promotionCode: promotion.quote.code } : {}),
    };
    const created = await prepareOrder(payload, draftId);
    if (!created) return;
    if (draftId) {
      await attachOrderToDraft(draftId, created.id);
    }
    if (typeof expectedPriceVnd === 'number' && created.priceVndSnapshot !== expectedPriceVnd) {
      // Price changed on server: pause here so buyer explicitly reviews new snapshot.
      setPriceAckRequired(true);
      return;
    }
    if (created.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE') {
      onOpenTerms(created.id);
    } else if (
      created.orderStatus === 'WAITING_PAYMENT' ||
      created.orderStatus === 'PAYMENT_ACCEPTED'
    ) {
      onOpenPayment(created.id);
    }
  };

  const orderDiscountVnd =
    order && typeof order.discountVnd === 'number' && order.discountVnd > 0
      ? order.discountVnd
      : 0;
  const orderListPriceVnd = order
    ? (order.listPriceVnd ?? order.priceVndSnapshot + orderDiscountVnd)
    : undefined;

  const snapshot = order?.purchaseSnapshot;
  const basePlanPrice = snapshot?.basePriceVnd ?? priceVnd;
  const basePriceChanged = Boolean(
    order &&
      snapshot &&
      typeof priceVnd === 'number' &&
      snapshot.basePriceVnd !== priceVnd,
  );
  // Phân biệt giá thay đổi do cấu hình tùy chỉnh (số thiết bị/thời hạn) với trường hợp giá gói cơ bản đổi trên server.
  const isConfigCalculated = Boolean(
    order && priceChanged && customized && !basePriceChanged,
  );

  return (
    <Screen
      footer={
        <BottomActionBar
          primary={
            <AppButton
              disabled={recovering || Boolean(recoveryError) || (!order && !planId)}
              label={
                order
                  ? order.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE'
                    ? 'Đọc & đồng ý điều khoản'
                    : 'Xem thanh toán'
                  : 'Xác nhận cấu hình'
              }
              loading={busy || recovering}
              onPress={() => void confirmConfiguration()}
              size="large"
            />
          }
          summaryLabel={
            order
              ? 'Tổng thanh toán chính thức'
              : promotion.quote
                ? 'Cần thanh toán'
                : customized
                  ? `Tổng theo ${deviceQuantity ?? '—'} thiết bị · ${durationMonths ?? '—'} tháng xác nhận khi tạo đơn`
                  : 'Giá gói tham khảo'
          }
          summaryValue={
            order
              ? formatVnd(order.priceVndSnapshot)
              : promotion.quote
                ? formatVnd(promotion.quote.payableVnd)
                : !customized && typeof priceVnd === 'number'
                  ? formatVnd(priceVnd)
                  : undefined
          }
        />
      }
      header={<AppHeader onBack={onBack} title="Xác nhận đơn hàng" />}
      keyboardAware={!order}
    >
      <SurfaceCard variant="inverse">
        <AppText tone="inverse" variant="cardTitle">
          {order ? order.productNameSnapshot : productName ?? 'Sản phẩm bản quyền'}
        </AppText>
        <AppText tone="inverseMuted" variant="secondary">
          {formatPlanDisplayName(order ? order.planNameSnapshot : planName ?? 'Gói đã chọn')}
        </AppText>
        {order ? (
          <View style={styles.priceStack}>
            {orderDiscountVnd > 0 && typeof orderListPriceVnd === 'number' ? (
              <>
                <AppText style={styles.strikethrough} tone="inverseMuted" variant="secondary">
                  {formatVnd(orderListPriceVnd)}
                </AppText>
                <AppText tone="inverseMuted" variant="secondary">
                  Giảm giá: -{formatVnd(orderDiscountVnd)}
                  {order.promotionCode ? ` (${order.promotionCode})` : ''}
                </AppText>
              </>
            ) : null}
            <AppText tone="inverse" variant="priceDetail">
              {formatVnd(order.priceVndSnapshot)}
            </AppText>
          </View>
        ) : promotion.quote ? (
          <View style={styles.priceStack}>
            <AppText style={styles.strikethrough} tone="inverseMuted" variant="secondary">
              {formatVnd(promotion.quote.listPriceVnd)}
            </AppText>
            <AppText tone="inverseMuted" variant="secondary">
              Giảm giá: -{formatVnd(promotion.quote.discountVnd)} ({promotion.quote.code})
            </AppText>
            <AppText tone="inverse" variant="priceDetail">
              {formatVnd(promotion.quote.payableVnd)}
            </AppText>
          </View>
        ) : !customized && typeof priceVnd === 'number' ? (
          <AppText tone="inverse" variant="priceDetail">
            {formatVnd(priceVnd)}
          </AppText>
        ) : null}
      </SurfaceCard>

      <SurfaceCard>
        <KeyValueList
          rows={[
            ...(order
              ? [
                  { label: 'Mã đơn hàng', value: order.orderNumber, mono: true },
                  { label: 'Nhà cung cấp', value: order.providerNameSnapshot },
                  { label: 'Trạng thái', value: orderStatusLabel(order.orderStatus) },
                  { label: 'Hạn thanh toán', value: formatDateTimeVi(order.paymentDueAt) },
                ]
              : []),
            ...(order && orderDiscountVnd > 0 && typeof orderListPriceVnd === 'number'
              ? [
                  { label: 'Giá gốc', value: formatVnd(orderListPriceVnd) },
                  {
                    label: 'Giảm giá',
                    value: `-${formatVnd(orderDiscountVnd)}${order.promotionCode ? ` (${order.promotionCode})` : ''}`,
                  },
                  { label: 'Cần thanh toán', value: formatVnd(order.priceVndSnapshot) },
                ]
              : []),
            ...(snapshot
              ? [
                  { label: 'Người mua', value: `${snapshot.buyerName} (${snapshot.buyerEmail})` },
                  { label: 'Giá gói gốc', value: formatVnd(snapshot.basePriceVnd) },
                ]
              : typeof priceVnd === 'number' && (order || customized)
                ? [{ label: 'Giá gói gốc (tham khảo)', value: formatVnd(priceVnd) }]
                : []),
            {
              label: 'Cấu hình đã chọn',
              value: `${order ? order.maxActiveDevicesSnapshot : deviceQuantity ?? '—'} thiết bị · ${order ? order.durationMonthsSnapshot : durationMonths ?? '—'} tháng`,
            },
          ]}
        />
      </SurfaceCard>

      {!order && planId ? (
        <PromotionCodeBox
          applying={promotion.applying}
          code={promotion.codeInput}
          disabled={busy || recovering}
          error={promotion.error}
          onApply={() => void promotion.apply()}
          onChangeCode={promotion.setCodeInput}
          onRemove={promotion.remove}
          quote={promotion.quote}
        />
      ) : null}

      {priceAckRequired && order ? (
        <InlineNotice
          message={
            isConfigCalculated
              ? `Tổng thanh toán theo cấu hình (${order.maxActiveDevicesSnapshot} thiết bị · ${order.durationMonthsSnapshot} tháng) là ${formatVnd(order.priceVndSnapshot)} (giá gói cơ bản: ${formatVnd(basePlanPrice ?? order.priceVndSnapshot)}). Vui lòng xác nhận trước khi tiếp tục.`
              : `Giá thanh toán của gói đã cập nhật thành ${formatVnd(order.priceVndSnapshot)} so với mức tham khảo trước đó (${formatVnd(priceVnd ?? order.priceVndSnapshot)}). Vui lòng kiểm tra lại trước khi tiếp tục.`
          }
          title={isConfigCalculated ? 'Đã tính giá theo cấu hình' : 'Giá gói đã cập nhật'}
          tone={isConfigCalculated ? 'info' : 'warning'}
        />
      ) : null}

      {!order ? (
        <InlineNotice
          message={
            customized && deviceQuantity && durationMonths
              ? `Tổng thanh toán chính thức cho cấu hình ${deviceQuantity} thiết bị · ${durationMonths} tháng sẽ được xác nhận khi nhấn "Xác nhận cấu hình".`
              : 'Nhấn "Xác nhận cấu hình" để tạo đơn hàng và nhận tổng thanh toán chính thức.'
          }
          tone="info"
        />
      ) : null}

      {recovering ? (
        <InlineNotice
          message="Đang kiểm tra đơn hàng chưa hoàn tất..."
          tone="info"
        />
      ) : null}

      {recoveryError ? (
        <InlineNotice
          actionLabel="Thử lại"
          actionLoading={recovering}
          message={recoveryError}
          onAction={() => {
            if (planId) {
              void recoverPendingIntent(planId, draftId, customized ? deviceQuantity : undefined, customized ? durationMonths : undefined);
            }
          }}
          tone="error"
        />
      ) : null}

      {error ? <InlineNotice message={error} tone="error" /> : null}
    </Screen>
  );
}

/**
 * Legacy compatibility wrapper for the `Checkout` route and existing tests.
 */
export function CheckoutScreen({
  navigation,
  route,
}: {
  readonly navigation: { replace: (screen: 'Payment', params: { orderId: string }) => void; goBack?: () => void };
  readonly route: {
    params: {
      orderId?: string;
      planId: string;
      planName: string;
      priceVnd: number;
      productName: string;
    };
  };
}) {
  const {
    order,
    terms,
    termsState,
    accepted,
    setAccepted,
    busy,
    error,
    loadTerms,
    prepareOrder,
    resumeOrder,
    acceptTerms,
  } = useCheckoutOrder();
  const promotion = usePromotionQuote(
    route.params.orderId ? null : { planId: route.params.planId },
  );

  const startOrder = async () => {
    const result = route.params.orderId
      ? await resumeOrder(route.params.orderId)
      : await prepareOrder({
          planId: route.params.planId,
          ...(promotion.quote ? { promotionCode: promotion.quote.code } : {}),
        });
    if (
      result &&
      (result.orderStatus === 'WAITING_PAYMENT' ||
        result.orderStatus === 'PAYMENT_ACCEPTED')
    ) {
      navigation.replace('Payment', { orderId: result.id });
    }
  };

  const continueToPayment = async () => {
    const updated = await acceptTerms();
    if (updated) navigation.replace('Payment', { orderId: updated.id });
  };

  return (
    <Screen
      footer={
        !order ? (
          <BottomActionBar
            primary={
              <AppButton
                label="Tiếp tục"
                loading={busy}
                onPress={() => void startOrder()}
                size="large"
              />
            }
          />
        ) : order.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE' ? (
          <BottomActionBar
            primary={
              <AppButton
                disabled={busy || termsState !== 'ready' || !accepted}
                label="Tiếp tục thanh toán"
                loading={busy}
                onPress={() => void continueToPayment()}
                size="large"
              />
            }
          />
        ) : undefined
      }
      header={
        <AppHeader
          onBack={navigation.goBack}
          title="Hoàn tất mua bản quyền"
        />
      }
    >
      <SurfaceCard variant="accent">
        <AppText variant="cardTitle">
          {order ? order.productNameSnapshot : route.params.productName}
        </AppText>
        <AppText tone="secondary" variant="secondary">
          {order ? order.planNameSnapshot : route.params.planName}
        </AppText>
        <AppText tone="primaryText" variant="priceDetail">
          {formatVnd(
            order
              ? order.priceVndSnapshot
              : promotion.quote
                ? promotion.quote.payableVnd
                : route.params.priceVnd,
          )}
        </AppText>
        {order &&
        order.priceVndSnapshot !== (promotion.quote?.payableVnd ?? route.params.priceVnd) ? (
          <InlineNotice
            message={`Tổng thanh toán đã cập nhật theo đơn hàng: ${formatVnd(order.priceVndSnapshot)}.`}
            tone="warning"
          />
        ) : null}
      </SurfaceCard>

      {!order && !route.params.orderId ? (
        <PromotionCodeBox
          applying={promotion.applying}
          code={promotion.codeInput}
          disabled={busy}
          error={promotion.error}
          onApply={() => void promotion.apply()}
          onChangeCode={promotion.setCodeInput}
          onRemove={promotion.remove}
          quote={promotion.quote}
        />
      ) : null}

      {!order ? null : order.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE' ? (
        <View style={styles.termsBlock}>
          <TermsAcceptance
            accepted={accepted}
            disabled={busy}
            onChangeAccepted={setAccepted}
            onRetry={() => void loadTerms(order.id)}
            state={termsState}
            terms={terms}
          />
        </View>
      ) : (
        <InlineNotice message={orderStatusLabel(order.orderStatus)} tone="info" />
      )}

      {error ? <InlineNotice message={error} tone="error" /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  priceStack: {
    gap: spacing.xxs,
  },
  strikethrough: {
    textDecorationLine: 'line-through',
  },
  termsBlock: {
    gap: spacing.md,
  },
});
