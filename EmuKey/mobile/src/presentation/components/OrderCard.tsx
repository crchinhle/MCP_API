// Domain component thẻ tóm tắt đơn hàng trong danh sách đơn thuộc tầng presentation.
import { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import {
  orderStatusLabel,
  orderStatusTone,
  selectOrderPrimaryAction,
  type OrderPrimaryAction,
} from '../../application/orders/orderPresentation';
import type { MobileOrderSummary } from '../../infrastructure/api/client';
import { formatDateTimeVi, formatVnd } from '../formatters';
import { spacing } from '../theme/tokens';
import { AppButton } from './ui/AppButton';
import { AppText } from './ui/AppText';
import { StatusBadge } from './ui/StatusBadge';
import { SurfaceCard } from './ui/SurfaceCard';

export interface OrderCardProps {
  readonly order: MobileOrderSummary;
  readonly fulfillmentHint?: string | null;
  readonly onOpenDetail: (orderId: string) => void;
  readonly onPrimaryAction?: (order: MobileOrderSummary, action: OrderPrimaryAction) => void;
}

/**
 * Hiển thị snapshot sản phẩm/gói, trạng thái, giá sau giảm và nút hành động chính từ `selectOrderPrimaryAction`;
 * fallback sang mở chi tiết đơn nếu hành động là `'detail'` hoặc không truyền `onPrimaryAction`.
 */
export const OrderCard = memo(function OrderCard({
  order,
  fulfillmentHint,
  onOpenDetail,
  onPrimaryAction,
}: OrderCardProps) {
  const action = selectOrderPrimaryAction(order);
  const discountVnd =
    typeof order.discountVnd === 'number' && order.discountVnd > 0
      ? order.discountVnd
      : 0;
  // Dự phòng cộng ngược discountVnd vào priceVndSnapshot cho các đơn cũ chưa lưu listPriceVnd.
  const listPriceVnd = order.listPriceVnd ?? order.priceVndSnapshot + discountVnd;

  return (
    <SurfaceCard
      accessibilityLabel={`${order.productNameSnapshot}, ${order.orderNumber}, ${orderStatusLabel(order.orderStatus)}`}
      onPress={() => onOpenDetail(order.id)}
    >
      <View style={styles.headerBlock}>
        <AppText variant="cardTitle">{order.productNameSnapshot}</AppText>
        <AppText tone="secondary" variant="secondary">
          {order.planNameSnapshot} · {order.durationMonthsSnapshot} tháng ·{' '}
          {order.maxActiveDevicesSnapshot} thiết bị
        </AppText>
        <View style={styles.statusRow}>
          <StatusBadge
            label={orderStatusLabel(order.orderStatus)}
            tone={orderStatusTone(order.orderStatus)}
          />
        </View>
      </View>

      <View style={styles.body}>
        <View style={styles.subMetaRow}>
          <AppText
            ellipsizeMode="middle"
            numberOfLines={1}
            style={styles.orderNumber}
            tone="muted"
            variant="mono"
          >
            {order.orderNumber}
          </AppText>
          <AppText tone="muted" variant="secondary">
            · {formatDateTimeVi(order.createdAt)}
          </AppText>
        </View>
        {fulfillmentHint ? (
          <AppText tone="info" variant="secondary">
            {fulfillmentHint}
          </AppText>
        ) : null}
      </View>

      <View style={styles.footerRow}>
        <View style={styles.priceBlock}>
          {discountVnd > 0 ? (
            <>
              <AppText style={styles.strikethrough} tone="muted" variant="secondary">
                {formatVnd(listPriceVnd)}
              </AppText>
              <AppText tone="success" variant="secondary">
                Giảm giá: -{formatVnd(discountVnd)}
                {order.promotionCode ? ` (${order.promotionCode})` : ''}
              </AppText>
            </>
          ) : null}
          <AppText variant="priceCard">{formatVnd(order.priceVndSnapshot)}</AppText>
        </View>
        <AppButton
          label={action.label}
          onPress={() => {
            if (onPrimaryAction && action.kind !== 'detail') {
              onPrimaryAction(order, action);
            } else {
              onOpenDetail(order.id);
            }
          }}
          variant={action.kind === 'detail' ? 'secondary' : 'primary'}
        />
      </View>
    </SurfaceCard>
  );
});

const styles = StyleSheet.create({
  headerBlock: {
    gap: spacing.xs,
  },
  statusRow: {
    alignItems: 'flex-start',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  body: {
    gap: spacing.xxs,
  },
  subMetaRow: {
    alignItems: 'center',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xxs,
  },
  orderNumber: {
    flexShrink: 1,
  },
  footerRow: {
    alignItems: 'center',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    justifyContent: 'space-between',
    marginTop: spacing.xxs,
  },
  priceBlock: {
    gap: 2,
  },
  strikethrough: {
    textDecorationLine: 'line-through',
  },
});
