/**
 * Màn hình lịch sử giao dịch thanh toán của khách hàng trong tầng presentation.
 * Hiển thị các giao dịch đã ghi nhận từ cổng thanh toán, trạng thái đối soát và liên kết tới chi tiết đơn hàng tương ứng.
 */
import { memo, useCallback } from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';

import {
  paymentClassificationLabel,
  paymentClassificationTone,
  paymentReviewLabel,
} from '../../../application/orders/orderPresentation';
import { usePaymentHistory } from '../../../application/orders/usePaymentHistory';
import type { PaymentHistoryDto } from '../../../infrastructure/api/generated';
import { AppHeader } from '../../components/layout/AppHeader';
import { Screen } from '../../components/layout/Screen';
import { AppButton } from '../../components/ui/AppButton';
import { AppText } from '../../components/ui/AppText';
import { FeedbackState } from '../../components/ui/FeedbackState';
import { InlineNotice } from '../../components/ui/InlineNotice';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { SurfaceCard } from '../../components/ui/SurfaceCard';
import { formatDateTimeVi, formatVnd } from '../../formatters';
import { colors, spacing } from '../../theme/tokens';

export interface PaymentHistoryScreenProps {
  readonly onBack: () => void;
  readonly onOpenOrderDetail: (orderId: string) => void;
}

/**
 * Thẻ hiển thị một giao dịch thanh toán kèm phân loại, mã tham chiếu và nút mở chi tiết đơn hàng (nếu giao dịch đã gắn đơn).
 */
const PaymentHistoryCard = memo(function PaymentHistoryCard({
  item,
  onOpenOrderDetail,
}: {
  readonly item: PaymentHistoryDto;
  readonly onOpenOrderDetail: (orderId: string) => void;
}) {
  const reviewLabel = paymentReviewLabel(item.reviewStatus);
  const orderLabel = item.orderNumber ?? 'Chưa gắn đơn';
  const productLabel = item.productNameSnapshot ?? 'Chưa xác định';
  const orderTypeLabel =
    item.orderType === 'RENEWAL'
      ? 'Gia hạn'
      : item.orderType === 'NEW_PURCHASE'
        ? 'Mua mới'
        : null;

  return (
    <SurfaceCard
      accessibilityLabel={
        item.orderId
          ? `${productLabel}, ${orderLabel}, ${formatVnd(item.amountVnd)}`
          : undefined
      }
      onPress={item.orderId ? () => onOpenOrderDetail(item.orderId!) : undefined}
    >
      <View style={styles.headerRow}>
        <View style={styles.titleBlock}>
          <AppText variant="cardTitle">{productLabel}</AppText>
          {item.planNameSnapshot ? (
            <AppText tone="secondary" variant="secondary">
              {item.planNameSnapshot}
              {orderTypeLabel ? ` · ${orderTypeLabel}` : ''}
            </AppText>
          ) : orderTypeLabel ? (
            <AppText tone="secondary" variant="secondary">
              {orderTypeLabel}
            </AppText>
          ) : null}
        </View>
        <StatusBadge
          label={paymentClassificationLabel(item.classification)}
          tone={paymentClassificationTone(item.classification)}
        />
      </View>

      <View style={styles.metaBlock}>
        <View style={styles.metaRow}>
          <AppText tone="secondary" variant="secondary">
            Mã đơn:
          </AppText>
          <AppText
            selectable
            style={styles.metaCode}
            tone={item.orderNumber ? 'default' : 'secondary'}
            variant={item.orderNumber ? 'mono' : 'secondary'}
          >
            {orderLabel}
          </AppText>
        </View>
        <AppText tone="secondary" variant="secondary">
          Thời điểm: {formatDateTimeVi(item.providerOccurredAt)}
        </AppText>
        {item.providerTransactionReference ? (
          <View style={styles.metaRow}>
            <AppText tone="secondary" variant="secondary">
              Mã tham chiếu:
            </AppText>
            <AppText selectable style={styles.metaCode} variant="mono">
              {item.providerTransactionReference}
            </AppText>
          </View>
        ) : null}
        {reviewLabel ? (
          <AppText tone="muted" variant="secondary">
            Kiểm tra: {reviewLabel}
          </AppText>
        ) : null}
      </View>

      <View style={styles.footerRow}>
        <AppText variant="priceCard">{formatVnd(item.amountVnd)}</AppText>
        {item.orderId ? (
          <AppButton
            label="Xem đơn hàng"
            onPress={() => onOpenOrderDetail(item.orderId!)}
            variant="secondary"
          />
        ) : null}
      </View>
    </SurfaceCard>
  );
});

/**
 * Tải và hiển thị danh sách giao dịch thanh toán từ `usePaymentHistory` với hỗ trợ kéo để làm mới.
 * Phân biệt lỗi lần tải đầu (trạng thái lỗi toàn màn hình) với lỗi khi làm mới (thông báo cảnh báo phía trên danh sách).
 */
export function PaymentHistoryScreen({
  onBack,
  onOpenOrderDetail,
}: PaymentHistoryScreenProps) {
  const { items, loading, refreshing, error, refreshError, reload, refresh } =
    usePaymentHistory();

  const renderPaymentItem = useCallback(
    ({ item }: { item: PaymentHistoryDto }) => (
      <PaymentHistoryCard item={item} onOpenOrderDetail={onOpenOrderDetail} />
    ),
    [onOpenOrderDetail],
  );

  return (
    <Screen
      header={<AppHeader onBack={onBack} title="Lịch sử thanh toán" />}
      padded={false}
      scroll="none"
    >
      {loading && items.length === 0 ? (
        <FeedbackState mode="loading" title="Đang tải lịch sử thanh toán..." />
      ) : error && items.length === 0 ? (
        <FeedbackState
          actionLabel="Thử lại"
          mode="error"
          onAction={() => void reload()}
          title={error}
        />
      ) : (
        <FlatList
          contentContainerStyle={styles.listContent}
          data={items}
          keyExtractor={(item) => item.transactionId}
          ListHeaderComponent={
            refreshError && items.length > 0 ? (
              <InlineNotice
                actionLabel="Thử lại"
                actionLoading={refreshing}
                message={refreshError}
                onAction={() => void refresh()}
                tone="warning"
              />
            ) : null
          }
          ListEmptyComponent={
            <FeedbackState
              description="Các giao dịch thanh toán đã ghi nhận sẽ hiển thị tại đây."
              mode="empty"
              title="Chưa có giao dịch thanh toán"
            />
          }
          refreshControl={
            <RefreshControl
              colors={[colors.primary]}
              onRefresh={() => void refresh()}
              refreshing={refreshing}
              tintColor={colors.primary}
            />
          }
          renderItem={renderPaymentItem}
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  listContent: {
    flexGrow: 1,
    gap: spacing.sm,
    padding: spacing.md,
  },
  headerRow: {
    alignItems: 'flex-start',
    flexDirection: 'row',
    gap: spacing.sm,
    justifyContent: 'space-between',
  },
  titleBlock: {
    flex: 1,
    gap: spacing.xxs,
  },
  metaBlock: {
    gap: spacing.xxs,
  },
  metaRow: {
    alignItems: 'center',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xxs,
  },
  metaCode: {
    flexShrink: 1,
  },
  footerRow: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: spacing.xs,
  },
});
