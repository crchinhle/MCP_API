import { Alert, Button, Steps } from 'antd';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

import { describeApiError } from '../../application/auth/authContext';
import {
  orderStatusLabel,
  orderStatusTone,
  useOrder,
  useOrderMutations,
  useOrderTerms,
  useRenewalPreview,
} from '../../application/orders/orderQueries';
import type { PromotionQuoteResult } from '../../application/promotions/promotionQueries';
import { OrderEntitlements } from '../components/OrderSummary';
import { PromotionCodeBox } from '../components/PromotionCodeBox';
import { ServiceTermsAcceptance } from '../components/ServiceTermsAcceptance';
import {
  CodeValue,
  ErrorState,
  FormActions,
  KeyValueList,
  LoadingOverlay,
  LoadingState,
  MoneyValue,
  PageHeader,
  Section,
  StatusChip,
  formatMoney,
} from '../components/WorkspacePrimitives';
import { formatDateTimeVi, formatDateVi } from '../formatters';

export function BuyerRenewalScreen() {
  const { licenseId = '' } = useParams();
  const navigate = useNavigate();
  const preview = useRenewalPreview(licenseId);
  const mutations = useOrderMutations();
  const [createdOrderId, setCreatedOrderId] = useState('');
  const liveOrder = useOrder(createdOrderId || preview.data?.pendingOrder?.id || '');
  const order = liveOrder.data ?? preview.data?.pendingOrder;
  const waitingTerms = order?.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE';
  const terms = useOrderTerms(waitingTerms ? order.id : '');
  const [accepted, setAccepted] = useState(false);
  const [appliedQuote, setAppliedQuote] = useState<PromotionQuoteResult | null>(null);

  useEffect(() => {
    setAccepted(false);
  }, [order?.id, terms.data?.version, terms.data?.hash]);

  if (preview.isPending) {
    return (
      <div className="buyer-renewal-screen buyer-account-page">
        <PageHeader
          breadcrumb={[
            { label: 'Bản quyền', to: '/buyer/licenses' },
            { label: 'Gia hạn bản quyền' },
          ]}
          title="Gia hạn bản quyền"
        />
        <LoadingState variant="detail" label="Đang tải thông tin gia hạn" />
      </div>
    );
  }

  if (preview.isError || !preview.data) {
    return (
      <div className="buyer-renewal-screen buyer-account-page">
        <PageHeader
          breadcrumb={[
            { label: 'Bản quyền', to: '/buyer/licenses' },
            { label: 'Gia hạn bản quyền' },
          ]}
          title="Gia hạn bản quyền"
        />
        <ErrorState
          title="Không thể tải thông tin gia hạn"
          message="Bản quyền có thể không thuộc tài khoản này hoặc kết nối đang gián đoạn."
          onRetry={() => void preview.refetch()}
        />
      </div>
    );
  }

  const offer = preview.data;
  const terminal = order && ['CANCELLED', 'EXPIRED'].includes(order.orderStatus);
  const continuing = order && ['WAITING_PAYMENT', 'PAYMENT_ACCEPTED'].includes(order.orderStatus);
  const requestError =
    mutations.create.error ?? mutations.acceptServiceTerms.error ?? terms.error ?? liveOrder.error;
  const durationMonths = order?.durationMonthsSnapshot ?? offer.durationMonths;
  const planName = order?.planNameSnapshot ?? offer.planName;
  const totalVnd = order?.priceVndSnapshot ?? appliedQuote?.payableVnd ?? offer.priceVnd;
  const discountVnd = order ? (order.discountVnd ?? 0) : (appliedQuote?.discountVnd ?? 0);
  const listPriceVnd = order
    ? (order.listPriceVnd ?? (discountVnd > 0 ? order.priceVndSnapshot + discountVnd : order.priceVndSnapshot))
    : (appliedQuote?.listPriceVnd ?? offer.priceVnd);
  const promotionCode = order ? order.promotionCode : appliedQuote?.code;
  const busy =
    mutations.create.isPending ||
    mutations.acceptServiceTerms.isPending ||
    (Boolean(createdOrderId) && liveOrder.isPending);

  const proceed = () => {
    if (continuing) {
      void navigate(`/buyer/orders/${order.id}/payment`);
    } else if (waitingTerms && accepted) {
      if (!terms.data || terms.isFetching || terms.isError) return;
      mutations.acceptServiceTerms.mutate(
        { order, terms: terms.data },
        { onSuccess: (value) => void navigate(`/buyer/orders/${value.id}/payment`) },
      );
    } else if (!order && offer.canRenew) {
      mutations.create.mutate(
        {
          planId: offer.planId,
          targetLicenseId: licenseId,
          ...(appliedQuote ? { promotionCode: appliedQuote.code } : {}),
        },
        {
          onSuccess: (value) => {
            setCreatedOrderId(value.id);
            setAccepted(false);
          },
        },
      );
    }
  };

  const summaryItems = liveOrder.data
    ? [
        ...(liveOrder.data.orderNumber
          ? [
              {
                key: 'orderNumber',
                label: 'Mã đơn hàng',
                value: (
                  <CodeValue
                    copyLabel="Sao chép mã đơn"
                    value={liveOrder.data.orderNumber}
                  />
                ),
              },
            ]
          : []),
        ...(liveOrder.data.providerNameSnapshot
          ? [{ key: 'provider', label: 'Nhà cung cấp', value: liveOrder.data.providerNameSnapshot }]
          : []),
        ...(liveOrder.data.maxActiveDevicesSnapshot != null
          ? [
              {
                key: 'devices',
                label: 'Số thiết bị',
                value: `${liveOrder.data.maxActiveDevicesSnapshot} thiết bị`,
              },
            ]
          : []),
        { key: 'duration', label: 'Thời hạn', value: `${durationMonths} tháng` },
        ...(formatDateTimeVi(liveOrder.data.createdAt)
          ? [
              {
                key: 'createdAt',
                label: 'Ngày tạo đơn',
                value: formatDateTimeVi(liveOrder.data.createdAt),
              },
            ]
          : []),
        ...(formatDateTimeVi(liveOrder.data.paymentDueAt)
          ? [
              {
                key: 'paymentDueAt',
                label: 'Hạn thanh toán',
                value: formatDateTimeVi(liveOrder.data.paymentDueAt),
              },
            ]
          : []),
      ]
    : [
        { key: 'type', label: 'Loại đơn', value: 'Gia hạn bản quyền' },
        { key: 'duration', label: 'Thời hạn', value: `${durationMonths} tháng` },
      ];

  const primaryActionLabel =
    order?.orderStatus === 'PAYMENT_ACCEPTED'
      ? 'Theo dõi gia hạn'
      : continuing
        ? 'Tiếp tục thanh toán'
        : waitingTerms
          ? 'Đồng ý và thanh toán'
          : 'Tạo đơn gia hạn';

  return (
    <main className="buyer-renewal-screen buyer-account-page" id="main-content" tabIndex={-1}>
      <PageHeader
        breadcrumb={[
          { label: 'Bản quyền', to: '/buyer/licenses' },
          { label: 'Gia hạn bản quyền' },
        ]}
        title="Gia hạn bản quyền"
        description="Gia hạn thời gian sử dụng mà vẫn giữ nguyên mã bản quyền và các thiết bị hiện có."
      />

      {!offer.canRenew && !order ? (
        <Alert
          className="renewal-top-banner"
          showIcon
          type="warning"
          title="Bản quyền hoặc gói hiện không hỗ trợ gia hạn. Vui lòng liên hệ hỗ trợ."
          action={
            <Button size="small" href={`/buyer/support?licenseId=${encodeURIComponent(licenseId)}`}>
              Liên hệ hỗ trợ
            </Button>
          }
        />
      ) : null}

      {terminal ? (
        <Alert
          className="renewal-top-banner"
          showIcon
          type="warning"
          title="Đơn gia hạn đã hủy hoặc hết hạn"
          action={
            <Button
              size="small"
              onClick={() => {
                setCreatedOrderId('');
                setAccepted(false);
                void preview.refetch();
              }}
            >
              Tải lại thông tin gia hạn
            </Button>
          }
        />
      ) : null}

      {order && !terminal ? (
        <Alert
          className="renewal-top-banner"
          showIcon
          type="info"
          title={
            order.orderStatus === 'PAYMENT_ACCEPTED'
              ? 'Đơn gia hạn đã thanh toán. Bạn có thể theo dõi tiến trình, không cần thanh toán lại.'
              : 'Bạn đang có đơn gia hạn chưa hoàn tất. Tiếp tục đơn này để tránh thanh toán trùng.'
          }
        />
      ) : null}

      {requestError ? (
        <Alert
          className="renewal-top-banner"
          showIcon
          role="alert"
          type="error"
          title={describeApiError(requestError, 'Không thể xử lý gia hạn. Vui lòng thử lại.')}
        />
      ) : null}

      <Section padding="compact" className="renewal-steps-card" ariaLabel="Tiến trình gia hạn">
        <Steps
          current={continuing ? 2 : order ? 1 : 0}
          items={[
            { title: 'Thông tin gia hạn' },
            { title: 'Điều khoản' },
            { title: 'Thanh toán' },
          ]}
        />
      </Section>

      <div className="renewal-layout">
        <div className="renewal-main-col">
          <Section
            title="Thông tin gia hạn"
            description="Xác nhận gói và thời hạn dự kiến trước khi tiếp tục."
          >
            <KeyValueList
              items={[
                { key: 'product', label: 'Sản phẩm', value: offer.productName },
                { key: 'plan', label: 'Gói', value: planName },
                { key: 'duration', label: 'Thời gian gia hạn', value: `${durationMonths} tháng` },
                {
                  key: 'currentExpires',
                  label: 'Hết hạn hiện tại',
                  value: <span className="buyer-license-date">{formatDateVi(offer.currentExpiresAt)}</span>,
                },
                {
                  key: 'estimatedExpires',
                  label: 'Hết hạn dự kiến',
                  value: <span className="buyer-license-date">{formatDateVi(offer.estimatedExpiresAt)}</span>,
                },
              ]}
            />
            <div className="renewal-info-notes">
              <p>
                Giữ nguyên mã bản quyền và thiết bị đang sử dụng. Bạn không cần nhập mã để gia hạn.
              </p>
              <p>
                Hạn mới dự kiến nếu thanh toán lúc này. Thời gian còn lại được giữ nguyên; bản quyền
                đã hết hạn sẽ tính từ thời điểm thanh toán hợp lệ. Gia hạn không tự mở lại bản quyền
                đang tạm ngưng.
              </p>
            </div>
          </Section>

          {!order && offer.canRenew ? (
            <Section padding="compact" ariaLabel="Mã khuyến mãi">
              <PromotionCodeBox
                planId={offer.planId}
                targetLicenseId={licenseId}
                disabled={busy}
                appliedQuote={appliedQuote}
                onQuoteChange={setAppliedQuote}
              />
            </Section>
          ) : null}

          {waitingTerms ? (
            <Section>
              <ServiceTermsAcceptance
                terms={terms}
                accepted={accepted}
                onAcceptedChange={setAccepted}
                title="Điều khoản gia hạn"
              />
            </Section>
          ) : null}
        </div>

        <aside className="renewal-summary-aside">
          <Section
            title="Chi tiết đơn hàng"
            actions={
              order?.orderStatus ? (
                <StatusChip tone={orderStatusTone({ orderStatus: order.orderStatus })}>
                  {orderStatusLabel({ orderStatus: order.orderStatus })}
                </StatusChip>
              ) : undefined
            }
            className="renewal-summary-card"
          >
            <div className="renewal-summary-package">
              <strong>{offer.productName}</strong>
              <span>{planName}</span>
            </div>

            <KeyValueList compact items={summaryItems} />

            {!liveOrder.data ? (
              <p className="renewal-summary-pending-note">
                Mã đơn hàng, nhà cung cấp và hạn thanh toán sẽ được xác nhận sau khi tạo đơn.
              </p>
            ) : null}

            {discountVnd > 0 ? (
              <div className="order-summary__discount-breakdown">
                <div className="order-summary__subtotal-row">
                  <span>Giá gốc</span>
                  <MoneyValue amount={formatMoney(listPriceVnd)} />
                </div>
                <div className="order-summary__discount-row">
                  <span>Giảm giá{promotionCode ? ` (${promotionCode})` : ''}</span>
                  <MoneyValue
                    amount={formatMoney(discountVnd)}
                    prefix="-"
                    className="order-summary__discount-amount"
                  />
                </div>
              </div>
            ) : null}

            <div className="renewal-summary-total">
              <span>Tổng thanh toán</span>
              <MoneyValue
                amount={formatMoney(totalVnd)}
                strong
                className="renewal-summary-total-amount"
              />
            </div>

            {liveOrder.data?.entitlementsSnapshot ? (
              <OrderEntitlements entitlements={liveOrder.data.entitlementsSnapshot} />
            ) : null}

            <p className="renewal-summary-price-note">
              {order
                ? 'Giá đã được lưu cho đơn gia hạn này.'
                : 'Giá hiện tại của gói. Giá chính thức được xác nhận khi tạo đơn.'}
            </p>

            <Alert
              showIcon
              type="info"
              title="Hạn sử dụng được cập nhật sau khi thanh toán và giao dịch gia hạn được xác nhận."
            />

            <FormActions align="between" className="renewal-summary-actions">
              <Button onClick={() => void navigate('/buyer/licenses')}>Quay lại</Button>
              <Button
                type="primary"
                disabled={
                  Boolean(terminal) ||
                  liveOrder.isError ||
                  (waitingTerms
                    ? !accepted || !terms.data || terms.isFetching || terms.isError
                    : !order && !offer.canRenew) ||
                  busy
                }
                loading={busy}
                onClick={proceed}
              >
                {primaryActionLabel}
              </Button>
              <LoadingOverlay active={busy} label="Đang xử lý yêu cầu" />
            </FormActions>
          </Section>
        </aside>
      </div>
    </main>
  );
}
