/**
 * Tầng presentation: hiển thị bản tóm tắt snapshot đơn hàng (sản phẩm, gói, giảm giá, tổng tiền, hạn thanh toán và quyền lợi).
 */
import { CheckOutlined, ClockCircleOutlined, MinusOutlined } from '@ant-design/icons';
import { useEffect, useState } from 'react';
import type { StatusTone } from '../../domain/workspace';
import { formatDateTimeVi } from '../formatters';
import {
  CodeValue,
  formatMoney,
  KeyValueList,
  MoneyValue,
  Section,
  StatusChip,
  type KeyValueItem,
} from './WorkspacePrimitives';

/** All purchase values are the backend's immutable order snapshot. */
export interface OrderSummarySnapshot {
  readonly providerName?: string;
  readonly buyerName?: string;
  readonly buyerEmail?: string;
  readonly createdAt?: string;
  readonly paymentDueAt?: string;
  readonly orderStatus?: string;
  readonly orderType?: string;
  readonly pricing?: { basePriceVnd: number; baseDeviceQuantity: number; baseDurationMonths: number } | null;
  readonly total: number;
  readonly listPriceVnd?: number | null;
  readonly discountVnd?: number | null;
  readonly promotionCode?: string | null;
  readonly productName?: string;
  readonly planName?: string;
  readonly billingCycle?: string;
  readonly durationMonths?: number;
  readonly maxActiveDevices?: number;
  readonly entitlements?: Readonly<Record<string, unknown>>;
  readonly orderNumber?: string;
}

const billingCycleLabels: Record<string, string> = {
  MONTHLY: 'Theo tháng',
  QUARTERLY: 'Theo quý',
  YEARLY: 'Theo năm',
};

// Only documented customer-facing features are rendered; internal/unknown keys stay private.
const entitlementLabels: Record<string, string> = {
  desktop: 'Ứng dụng máy tính',
  desktopApp: 'Ứng dụng máy tính',
  analytics: 'Báo cáo và phân tích',
  cloudSync: 'Đồng bộ dữ liệu đám mây',
  prioritySupport: 'Hỗ trợ ưu tiên',
};

// Labels/tones mirror orderStatusLabel/orderStatusTone (application/orders) so the same
// order shows the same chip on the list, the payment page and this summary.
const orderStatuses: Record<string, { label: string; tone: StatusTone }> = {
  WAITING_SERVICE_TERMS_ACCEPTANCE: { label: 'Chờ đồng ý điều khoản', tone: 'neutral' },
  WAITING_PAYMENT: { label: 'Chờ thanh toán', tone: 'warning' },
  PAYMENT_ACCEPTED: { label: 'Đã nhận thanh toán', tone: 'success' },
  EXPIRED: { label: 'Đã hết hạn', tone: 'error' },
  CANCELLED: { label: 'Đã hủy', tone: 'error' },
};

/** Chuyển cặp key-value quyền lợi sang nhãn tiếng Việt hiển thị cho khách hàng; bỏ qua key nội bộ không công khai. */
export function entitlementLabel(key: string, value: unknown): string | null {
  const label = entitlementLabels[key];
  if (!label) return null;
  if (value === true) return label;
  if (value === false) return `${label}: Không bao gồm`;
  return `${label}: Chưa có thông tin`;
}

/** Hiển thị danh sách quyền lợi công khai của gói dựa trên bảng ánh xạ `entitlementLabels`. */
export function OrderEntitlements({
  entitlements,
}: {
  readonly entitlements?: Readonly<Record<string, unknown>> | undefined;
}) {
  const entries = Object.entries(entitlements ?? {}).filter(([key]) =>
    Object.hasOwn(entitlementLabels, key),
  );
  if (!entries.length) return null;
  return (
    <section className="order-summary__benefit-section" aria-label="Quyền lợi của gói">
      <h3>Quyền lợi của gói</h3>
      <ul className="order-summary__benefits">
        {entries.map(([key, value]) => (
          <li key={key} className={value === true ? 'is-included' : 'is-excluded'}>
            <span aria-hidden="true" className="order-summary__benefit-icon">
              {value === true ? <CheckOutlined /> : <MinusOutlined />}
            </span>
            <span>{entitlementLabel(key, value)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// Loại bỏ chuỗi rỗng và ký tự gạch ngang placeholder ('—') để phân biệt rõ trường chưa có dữ liệu.
function hasValue(value?: string | null): value is string {
  return Boolean(value && value.trim() !== '' && value.trim() !== '—');
}

/** Đồng hồ đếm ngược thời gian còn lại trước hạn thanh toán, tự cập nhật mỗi giây. */
function PaymentCountdown({ dueAt }: { readonly dueAt: string }) {
  const [now, setNow] = useState(() => Date.now());
  const deadline = Date.parse(dueAt);
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [deadline]);
  if (!Number.isFinite(deadline)) return null;
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
  const expired = seconds <= 0;
  return (
    <div
      className={`order-summary__countdown${expired ? ' order-summary__countdown--expired' : ''}`}
      role="timer"
      aria-live="off"
    >
      <div className="order-summary__countdown-head">
        <ClockCircleOutlined aria-hidden="true" />
        <strong>
          {expired
            ? 'Đã đến hạn thanh toán'
            : `Còn ${Math.floor(seconds / 60)} phút ${seconds % 60} giây`}
        </strong>
      </div>
      <span>
        {expired
          ? 'Đang chờ hệ thống xác nhận trạng thái đơn hàng. Nếu đã chuyển tiền, không thanh toán lại.'
          : 'Vui lòng hoàn tất thanh toán trong thời gian này.'}
      </span>
    </div>
  );
}

/**
 * Hiển thị khối chi tiết đơn hàng từ snapshot bất biến do backend trả về, hỗ trợ ghim sticky và đếm ngược khi đang chờ thanh toán.
 */
export function OrderSummary({
  order,
  sticky = false,
  className,
}: {
  readonly order: OrderSummarySnapshot;
  readonly sticky?: boolean;
  readonly className?: string;
}) {
  const status = order.orderStatus ? orderStatuses[order.orderStatus] : undefined;
  const createdLabel = formatDateTimeVi(order.createdAt);
  const dueLabel = formatDateTimeVi(order.paymentDueAt);
  const durationLabel = order.durationMonths
    ? `${order.durationMonths} tháng`
    : (billingCycleLabels[order.billingCycle ?? ''] ?? null);

  const optionalRows: { label: string; value: string | null }[] = [
    { label: 'Nhà cung cấp', value: hasValue(order.providerName) ? order.providerName : null },
    { label: 'Người mua', value: hasValue(order.buyerName) ? order.buyerName : null },
    { label: 'Email người mua', value: hasValue(order.buyerEmail) ? order.buyerEmail : null },
    { label: 'Ngày tạo đơn', value: createdLabel },
    { label: 'Hạn thanh toán', value: dueLabel },
  ];

  const items: KeyValueItem[] = [
    ...optionalRows
      .filter((row): row is { label: string; value: string } => row.value !== null)
      .map((row) => ({ key: row.label, label: row.label, value: row.value })),
    {
      key: 'Số thiết bị',
      label: 'Số thiết bị',
      value: order.maxActiveDevices != null ? `${order.maxActiveDevices} thiết bị` : null,
    },
    {
      key: 'Thời hạn',
      label: 'Thời hạn',
      value: durationLabel,
    },
  ];

  const missingLabels = [
    ...(!hasValue(order.orderNumber) ? ['Mã đơn hàng'] : []),
    ...optionalRows.filter((row) => row.value === null).map((row) => row.label),
  ];

  return (
    <Section
      title="Chi tiết đơn hàng"
      actions={status ? <StatusChip tone={status.tone}>{status.label}</StatusChip> : null}
      className={[
        'order-summary',
        sticky ? 'order-summary--sticky' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="order-summary__body">
        <div className="order-summary__package">
          <h3>{order.productName || 'Chưa có tên sản phẩm'}</h3>
          <p>{order.planName || 'Chưa có tên gói'}</p>
        </div>

        {hasValue(order.orderNumber) ? (
          <div className="order-summary__identifier">
            <span className="order-summary__identifier-label">Mã đơn hàng</span>
            <CodeValue value={order.orderNumber} copyLabel="Sao chép mã đơn" />
          </div>
        ) : null}

        <KeyValueList compact items={items} emptyPlaceholder="—" className="order-summary__kv" />

        {missingLabels.length > 0 ? (
          <p className="order-summary__missing-note">
            Chưa có thông tin: {missingLabels.join(', ')}.
          </p>
        ) : null}

        {(order.discountVnd ?? 0) > 0 ? (
          <div className="order-summary__discount-breakdown">
            <div className="order-summary__subtotal-row">
              <span>Giá gốc</span>
              <MoneyValue
                amount={formatMoney(order.listPriceVnd ?? order.total + (order.discountVnd ?? 0))}
              />
            </div>
            <div className="order-summary__discount-row">
              <span>Giảm giá{order.promotionCode ? ` (${order.promotionCode})` : ''}</span>
              <MoneyValue
                amount={formatMoney(order.discountVnd!)}
                prefix="-"
                className="order-summary__discount-amount"
              />
            </div>
          </div>
        ) : null}

        <div className="order-summary__total-row">
          <span>Tổng thanh toán</span>
          <MoneyValue
            amount={formatMoney(order.total)}
            strong
            className="order-summary__total-amount"
          />
        </div>

        {order.orderStatus === 'WAITING_PAYMENT' && order.paymentDueAt ? (
          <PaymentCountdown dueAt={order.paymentDueAt} />
        ) : null}

        <OrderEntitlements entitlements={order.entitlements} />
      </div>
    </Section>
  );
}
