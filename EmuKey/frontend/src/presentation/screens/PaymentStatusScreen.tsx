/**
 * Màn hình chi tiết đơn hàng và theo dõi thanh toán SePay (tầng presentation).
 * Dùng chung cho cả route chi tiết `/buyer/orders/:id` và route thanh toán `/buyer/orders/:id/payment`,
 * xử lý hiển thị VietQR/form SePay, polling trạng thái đơn & blockchain, chống thanh toán trùng và cấp mã bản quyền một lần.
 */
import {
  ArrowRightOutlined,
  CheckCircleFilled,
  ClockCircleOutlined,
  CloseCircleFilled,
  CreditCardOutlined,
  ExclamationCircleFilled,
  QrcodeOutlined,
  SafetyCertificateOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { Alert, Button, Input, Modal, QRCode, Spin } from 'antd';
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { useCreateConversation } from '../../application/assistance/assistanceQueries';
import { describeApiError, useAuth } from '../../application/auth/authContext';
import {
  activationKeyErrorLabel,
  providerHandoffStatus,
  providerLicenseReady,
  useAcknowledgeActivationKey,
  useOrderLicense,
  useRetrieveActivationKey,
} from '../../application/licenses/licenseQueries';
import { clearCheckoutIntent } from '../../application/orders/checkoutIntent';
import {
  orderStatusLabel,
  type PaymentAttempt,
  useOrder,
  useOrderMutations,
  usePaymentHistory,
  usePaymentRetryDecision,
} from '../../application/orders/orderQueries';
import type { StatusTone } from '../../domain/workspace';
import { OrderCancelModal } from '../components/OrderCancelModal';
import { OrderProviderLicense } from '../components/OrderProviderLicense';
import { OrderEntitlements, OrderSummary } from '../components/OrderSummary';
import { OrderTermsPanel } from '../components/OrderTermsPanel';
import { ProviderHandoffNotice } from '../components/ProviderHandoffNotice';
import { submitSignedCheckout } from '../components/PurchaseFlowModal';
import {
  CodeValue,
  ErrorState,
  formatMoney,
  KeyValueList,
  LoadingOverlay,
  LoadingState,
  MoneyValue,
  PageHeader,
  Section,
  StatusChip,
} from '../components/WorkspacePrimitives';

/** Trả về biểu tượng tương ứng với mức độ trạng thái của từng mốc trong tiến trình đơn hàng. */
function timelineDotIcon(tone: StatusTone) {
  if (tone === 'success') return <CheckCircleFilled aria-hidden="true" />;
  if (tone === 'error') return <CloseCircleFilled aria-hidden="true" />;
  if (tone === 'warning') return <ExclamationCircleFilled aria-hidden="true" />;
  if (tone === 'info') return <SyncOutlined aria-hidden="true" />;
  return <ClockCircleOutlined aria-hidden="true" />;
}

/** Tính chuỗi thời gian đã chờ xác nhận blockchain kể từ thời điểm thanh toán được ghi nhận. */
function formatElapsedWait(sinceIso: string | null | undefined, nowMs: number): string | null {
  if (!sinceIso) return null;
  const startedAt = Date.parse(sinceIso);
  if (!Number.isFinite(startedAt)) return null;
  const diffMs = nowMs - startedAt;
  if (diffMs < 0) return null;
  const totalMinutes = Math.floor(diffMs / 60_000);
  if (totalMinutes < 1) return 'Đang chờ dưới 1 phút';
  if (totalMinutes < 60) return `Đang chờ ${totalMinutes} phút`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `Đang chờ ${hours} giờ ${minutes} phút` : `Đang chờ ${hours} giờ`;
}

/**
 * Điều phối toàn bộ vòng đời sau khi tạo đơn:
 * - Khởi tạo/tiếp tục phiên thanh toán SePay (VietQR hoặc redirect POST có chữ ký) và đặt timer hết hạn mã QR.
 * - Tự động polling trạng thái đơn (`useOrder`), lịch sử đối soát SePay (`usePaymentHistory`) và tiến trình cấp/gia hạn bản quyền (`useOrderLicense`).
 * - Kiểm tra `usePaymentRetryDecision` trước mọi thao tác thanh toán lại để ngăn thanh toán trùng khi webhook về chậm.
 * - Hỗ trợ nhận mã bản quyền một lần (`useRetrieveActivationKey`) và xác nhận đã lưu mã (`useAcknowledgeActivationKey`).
 */
export function PaymentStatusScreen() {
  const { id = '' } = useParams();
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const isPaymentRoute = location.pathname.endsWith('/payment');
  const order = useOrder(id);
  const { cancel, checkout, simulatePayment } = useOrderMutations();
  const createConversation = useCreateConversation();
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const navigationCheckout = location.state as { orderId?: string; payment?: PaymentAttempt } | null;
  // Ưu tiên phiên thanh toán vừa tạo từ mutation `checkout`; fallback về `location.state` khi chuyển từ `PurchaseFlowModal`.
  const payment =
    checkout.variables === id && checkout.data
      ? checkout.data
      : navigationCheckout?.orderId === id
        ? navigationCheckout.payment
        : undefined;
  const vietQr = payment?.checkoutMethod === 'VIETQR' ? payment.vietQr : undefined;
  const [expiredAttemptId, setExpiredAttemptId] = useState<string>();
  // Đặt bộ hẹn giờ đúng tới `payment.expiresAt` để tự động khóa mã VietQR khi phiên thanh toán hết hạn.
  useEffect(() => {
    if (!vietQr || !payment || Date.parse(payment.expiresAt) <= Date.now()) return;
    const timer = window.setTimeout(
      () => setExpiredAttemptId(payment.attemptId),
      Date.parse(payment.expiresAt) - Date.now(),
    );
    return () => window.clearTimeout(timer);
  }, [payment, vietQr]);
  const waitingPayment = order.data?.orderStatus === 'WAITING_PAYMENT';
  const paidOrder = order.data?.orderStatus === 'PAYMENT_ACCEPTED';
  // Bật polling lịch sử đối soát SePay khi đơn đang `WAITING_PAYMENT` và hỏi server quyết định có an toàn để tạo phiên/thanh toán lại hay không.
  const history = usePaymentHistory(waitingPayment || paidOrder, waitingPayment);
  const retryDecision = usePaymentRetryDecision(id, waitingPayment);
  const paymentNeedsReview =
    waitingPayment &&
    history.data?.some((item) => item.orderId === id && item.reviewStatus === 'OPEN');
  const reviewClosedNeedsSupport =
    waitingPayment && retryDecision.data?.customerNextAction === 'CONTACT_SUPPORT';
  const [confirmationDelayed, setConfirmationDelayed] = useState(false);
  const retrieveKey = useRetrieveActivationKey();
  const acknowledgeKey = useAcknowledgeActivationKey();
  const [deliveredKey, setDeliveredKey] = useState<{ value: string; keyVersion: number } | null>(
    null,
  );
  const [keyDialogOpen, setKeyDialogOpen] = useState(false);
  const [retrieveError, setRetrieveError] = useState<unknown>(null);
  const providerReturned =
    ['success', 'error', 'cancel'].includes(searchParams.get('sepay') ?? '') ||
    searchParams.get('returned') === 'sepay';
  const unsuccessfulReturn = ['error', 'cancel'].includes(searchParams.get('sepay') ?? '');
  const isRenewal = order.data?.orderType === 'RENEWAL';
  const renewalConfirmed = order.data?.renewalStatus === 'CONFIRMED';
  const renewalTerminalFailure =
    isRenewal &&
    ['DEAD_LETTER', 'ABANDONED', 'SUPERSEDED'].includes(order.data?.renewalStatus ?? '');
  const renewalTerminal = renewalConfirmed || renewalTerminalFailure;
  // Polling thông tin bản quyền sau khi thanh toán được chấp nhận cho đến khi cấp mới/gia hạn hoàn tất trên blockchain và đồng bộ projection.
  const license = useOrderLicense(
    id,
    order.data?.orderStatus === 'PAYMENT_ACCEPTED',
    order.data?.licenseId ?? order.data?.targetLicenseId,
    isRenewal && !renewalTerminal,
    isRenewal && !renewalTerminalFailure ? order.data?.renewalExpiresAt : undefined,
  );
  const [copyStatus, setCopyStatus] = useState('');
  const activationKey =
    deliveredKey &&
    license.data?.activationKeyTrustStatus === 'TRUSTED' &&
    deliveredKey.keyVersion === license.data.keyVersion
      ? deliveredKey.value
      : null;
  // So sánh mốc hết hạn theo giây để tránh sai lệch mili-giây khi kiểm tra projection bản quyền đã cập nhật hạn gia hạn mới hay chưa.
  const renewalProjectionUpdated = Boolean(
    order.data?.renewalExpiresAt &&
      license.data &&
      Math.floor(Date.parse(license.data.expiresAt) / 1000) >=
        Math.floor(Date.parse(order.data.renewalExpiresAt) / 1000),
  );
  const awaitingRenewal = isRenewal && (!renewalConfirmed || !renewalProjectionUpdated);
  const displayLicense =
    license.data && awaitingRenewal
      ? {
          ...license.data,
          status: 'PENDING_ONCHAIN' as const,
          activationKeyTrustStatus: 'PENDING_FINALITY' as const,
        }
      : license.data;
  const handoff = displayLicense ? providerHandoffStatus(displayLicense) : null;
  const providerPurchase = Boolean(handoff) && !isRenewal;
  const chainConfirmed = Boolean(
    license.data &&
      !awaitingRenewal &&
      license.data.status !== 'PENDING_ONCHAIN' &&
      license.data.activationKeyTrustStatus === 'TRUSTED' &&
      ['CONFIRMED', 'CHAIN_CONFIRMED'].includes(license.data.finality),
  );
  const providerAccepted = chainConfirmed && license.data?.providerDeliveryStatus === 'DELIVERED';
  const licenseReady =
    license.data?.status === 'ACTIVE' &&
    license.data.activationKeyTrustStatus === 'TRUSTED' &&
    providerLicenseReady(license.data) &&
    (!isRenewal || (renewalConfirmed && renewalProjectionUpdated));
  const licenseNeedsReview =
    handoff?.stage === 'review' ||
    handoff?.stage === 'inactive' ||
    license.data?.activationKeyTrustStatus === 'UNTRUSTED_REORG' ||
    ['SUSPENDED', 'REVOKED'].includes(license.data?.status ?? '') ||
    (license.data?.status === 'EXPIRED' &&
      (!isRenewal || (renewalConfirmed && renewalProjectionUpdated))) ||
    (isRenewal &&
      ['DEAD_LETTER', 'ABANDONED', 'SUPERSEDED'].includes(order.data?.renewalStatus ?? ''));
  const [dismissedOrder, setDismissedOrder] = useState<string>();
  const [checking, setChecking] = useState(false);
  const awaitingBlockchain = Boolean(paidOrder && !chainConfirmed && !licenseNeedsReview);
  const [nowMs, setNowMs] = useState(() => Date.now());
  // Cập nhật đồng hồ mỗi 30 giây để hiển thị thời gian đã chờ xác nhận blockchain.
  useEffect(() => {
    if (!awaitingBlockchain) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [awaitingBlockchain]);
  const currentStatus = order.data?.orderStatus;
  // Xóa `checkoutIntent` lưu tạm ngay khi đơn đã được xác nhận thanh toán để tránh khôi phục lại đơn cũ.
  useEffect(() => {
    if (currentStatus === 'PAYMENT_ACCEPTED') clearCheckoutIntent(user?.id, id);
  }, [currentStatus, user?.id, id]);
  const pageTitle =
    isPaymentRoute && (!order.data || order.data.orderStatus === 'WAITING_PAYMENT')
      ? 'Thanh toán đơn hàng'
      : 'Chi tiết đơn hàng';
  const processingStage = order.isPending
    ? 'loading'
    : order.isError || paymentNeedsReview || reviewClosedNeedsSupport
      ? null
      : waitingPayment && providerReturned && !unsuccessfulReturn
        ? 'payment'
        : order.data?.orderStatus === 'PAYMENT_ACCEPTED' &&
            !licenseReady &&
            !licenseNeedsReview &&
            !license.isError &&
            license.data?.providerDeliveryStatus !== 'FAILED' &&
            !(providerPurchase && handoff?.stage === 'handoff')
          ? 'license'
          : null;
  // Nếu quá 30 giây vẫn đang chờ xác nhận thanh toán hoặc cấp bản quyền thì bật cờ `confirmationDelayed` để hiển thị hướng dẫn và nút kiểm tra lại.
  useEffect(() => {
    setConfirmationDelayed(false);
    if (!processingStage) return;
    const timer = window.setTimeout(() => setConfirmationDelayed(true), 30_000);
    return () => window.clearTimeout(timer);
  }, [id, processingStage]);

  /** Làm mới đồng thời trạng thái đơn hàng, lịch sử giao dịch/quyết định thanh toán lại và trạng thái bản quyền. */
  const checkStatus = async () => {
    setDismissedOrder(undefined);
    setChecking(true);
    try {
      await Promise.all([
        order.refetch(),
        ...(waitingPayment ? [history.refetch(), retryDecision.refetch()] : []),
        ...(order.data?.orderStatus === 'PAYMENT_ACCEPTED' ? [license.refetch()] : []),
      ]);
    } finally {
      setChecking(false);
    }
  };

  const processingTitle = confirmationDelayed
    ? processingStage === 'payment'
      ? 'Chưa nhận được xác nhận thanh toán'
      : processingStage === 'license'
        ? 'Bản quyền vẫn đang được xử lý'
        : 'Tải đơn hàng lâu hơn dự kiến'
    : processingStage === 'loading'
      ? 'Đang tải đơn hàng'
      : processingStage === 'license'
        ? (handoff?.label ?? (isRenewal ? 'Đang gia hạn bản quyền' : 'Đang cấp bản quyền'))
        : 'Đang xác nhận thanh toán';

  const processingModal = (
    <Modal
      centered
      className="payment-dialog payment-dialog--processing"
      open={isPaymentRoute && Boolean(processingStage) && dismissedOrder !== id}
      title={processingTitle}
      onCancel={() => setDismissedOrder(id)}
      footer={
        <div className="payment-dialog__actions">
          <Button onClick={() => void navigate('/buyer/orders')}>
            Về đơn hàng
          </Button>
          {confirmationDelayed ? (
            <Button
              type="primary"
              disabled={checking}
              loading={checking}
              onClick={() => void checkStatus()}
            >
              Kiểm tra lại
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="payment-processing" role="status" aria-live="polite">
        <span className="payment-processing__icon" aria-hidden="true">
          {!confirmationDelayed || checking ? (
            <Spin />
          ) : (
            <ClockCircleOutlined className="payment-processing__icon--warning" />
          )}
        </span>
        <div className="payment-processing__content">
          {checking ? (
            <p className="payment-processing__checking">Đang kiểm tra lại trạng thái…</p>
          ) : null}
          <p>
            {processingStage === 'loading'
              ? 'Đang lấy thông tin đơn hàng của bạn.'
              : processingStage === 'payment'
                ? confirmationDelayed
                  ? 'Việc xác nhận đang lâu hơn dự kiến. Nếu đã bị trừ tiền, không thanh toán lại.'
                  : 'Bạn đã quay lại từ SePay. Vui lòng chờ hệ thống xác nhận giao dịch.'
                : handoff
                  ? handoff.description
                  : isRenewal
                    ? 'Thanh toán đã xác nhận. Hạn sử dụng đang được cập nhật; mã bản quyền hiện tại được giữ nguyên.'
                    : 'Thanh toán đã xác nhận. Bản quyền đang được chuẩn bị, bạn không cần thanh toán lại.'}
          </p>
          <small>
            {confirmationDelayed
              ? 'Trạng thái tự cập nhật; bạn cũng có thể kiểm tra lại ngay.'
              : 'Bạn có thể đóng thông báo. Trạng thái sẽ tiếp tục được cập nhật tự động.'}
          </small>
          {confirmationDelayed ? (
            <p className="payment-processing__support">
              Cần trợ giúp? <Link to="/buyer/support">Liên hệ hỗ trợ</Link> kèm mã đơn.
            </p>
          ) : null}
        </div>
      </div>
    </Modal>
  );

  if (order.isPending) {
    return (
      <div className="workspace-screen payment-screen">
        <PageHeader
          breadcrumb={[
            { label: 'Đơn hàng của tôi', to: '/buyer/orders' },
            { label: pageTitle },
          ]}
          title={pageTitle}
          actions={
            isPaymentRoute ? (
              <Button onClick={() => setDismissedOrder(undefined)}>
                Xem tiến trình tải đơn hàng
              </Button>
            ) : undefined
          }
        />
        {processingModal}
        <LoadingState variant="detail" label="Đang tải đơn hàng" />
      </div>
    );
  }

  if (!order.data) {
    return (
      <div className="workspace-screen payment-screen">
        <PageHeader
          breadcrumb={[
            { label: 'Đơn hàng của tôi', to: '/buyer/orders' },
            { label: pageTitle },
          ]}
          title={pageTitle}
        />
        {processingModal}
        <ErrorState
          title="Không thể tải đơn hàng."
          message={describeApiError(
            order.error,
            'Vui lòng thử tải lại thông tin đơn hàng hoặc quay về danh sách đơn hàng.',
          )}
          action={
            <Button disabled={order.isFetching} onClick={() => void order.refetch()}>
              Thử lại
            </Button>
          }
        />
      </div>
    );
  }

  const current = order.data;
  const checkoutAttemptExpired = Boolean(
    payment && (expiredAttemptId === payment.attemptId || Date.parse(payment.expiresAt) <= Date.now()),
  );
  const paymentStatus =
    current.orderStatus === 'PAYMENT_ACCEPTED'
      ? license.data
        ? 'LICENSE_ISSUING'
        : 'PAYMENT_ACCEPTED'
      : current.orderStatus !== 'WAITING_PAYMENT'
        ? current.orderStatus
        : providerReturned && !unsuccessfulReturn
          ? 'PAYMENT_CONFIRMING'
          : 'WAITING_PAYMENT';
  const screenState = paymentNeedsReview
    ? 'PAYMENT_REVIEW'
    : activationKey
      ? 'KEY_RETRIEVED'
      : licenseReady
        ? 'LICENSE_READY'
        : licenseNeedsReview
          ? 'REVIEW'
          : paymentStatus;
  const paymentTone: StatusTone =
    current.orderStatus === 'PAYMENT_ACCEPTED'
      ? 'success'
      : paymentNeedsReview
        ? 'warning'
        : ['CANCELLED', 'EXPIRED'].includes(current.orderStatus) ||
            searchParams.get('sepay') === 'error'
          ? 'error'
          : confirmationDelayed || unsuccessfulReturn
            ? 'warning'
            : current.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE'
              ? 'neutral'
              : 'info';
  const keyAvailable = license.data?.activationKeyAvailable !== false;
  const retrieveErrorMessage = retrieveError !== null ? activationKeyErrorLabel(retrieveError) : null;
  const licenseQueryErrorMessage = license.error
    ? 'Thanh toán đã xác nhận. Bản quyền đang được xử lý; trạng thái blockchain chưa thể tải ngay lúc này.'
    : null;

  const isReorgOrStale = Boolean(
    license.data &&
      (license.data.activationKeyTrustStatus === 'UNTRUSTED_REORG' ||
        ['UNTRUSTED_REORG', 'REORGED', 'PROJECTION_STALE'].includes(license.data.finality)),
  );
  const renewalFailed = Boolean(
    isRenewal &&
      ['DEAD_LETTER', 'ABANDONED', 'SUPERSEDED'].includes(current.renewalStatus ?? ''),
  );
  const blockchainSubmitted = isRenewal
    ? Boolean(
        renewalConfirmed ||
          ['SUBMITTED', 'SUBMITTED_UNKNOWN'].includes(current.renewalStatus ?? ''),
      )
    : Boolean(
        chainConfirmed ||
          license.data?.transactionHash ||
          license.data?.blockNumber != null ||
          license.data?.finality === 'PENDING_FINALITY' ||
          (license.data?.confirmationCount ?? 0) > 0,
      );

  const matchedPayment = history.data
    ?.filter((item) => item.orderId === current.id && item.classification === 'MATCHED')
    .sort(
      (a, b) =>
        Date.parse(b.receivedAt || b.providerOccurredAt) -
        Date.parse(a.receivedAt || a.providerOccurredAt),
    )[0];
  const paymentAcceptedAt =
    matchedPayment?.receivedAt ??
    matchedPayment?.providerOccurredAt ??
    (!isRenewal ? license.data?.createdAt : undefined) ??
    null;
  const elapsedWaitLabel = awaitingBlockchain
    ? formatElapsedWait(paymentAcceptedAt, nowMs)
    : null;

  const fulfillmentProgress: { label: string; status: string; tone: StatusTone }[] = handoff
    ? [
        {
          label: isRenewal ? 'Xác nhận gia hạn trên blockchain' : 'Xác nhận blockchain',
          status: chainConfirmed
            ? 'Hoàn tất'
            : handoff.stage === 'review'
              ? 'Cần kiểm tra'
              : 'Đang xác nhận',
          tone: chainConfirmed ? 'success' : handoff.stage === 'review' ? 'warning' : 'info',
        },
        {
          label: 'Bàn giao cho nhà cung cấp',
          status: providerAccepted
            ? 'Đã bàn giao'
            : !chainConfirmed
              ? 'Chưa bắt đầu'
              : handoff.stage === 'failed'
                ? 'Cần xử lý'
                : 'Đang bàn giao',
          tone: providerAccepted
            ? 'success'
            : !chainConfirmed
              ? 'neutral'
              : handoff.stage === 'failed'
                ? 'warning'
                : 'info',
        },
        {
          label: isRenewal ? 'Tiếp tục dùng mã hiện tại' : 'Mã bản quyền',
          status: licenseNeedsReview
            ? 'Chưa sẵn sàng'
            : isRenewal
              ? licenseReady
                ? 'Giữ nguyên mã'
                : 'Chờ hoàn tất'
              : handoff.stage === 'received'
                ? 'Đã nhận mã'
                : licenseReady
                  ? 'Có thể sao chép'
                  : 'Chưa sẵn sàng',
          tone: licenseNeedsReview
            ? 'warning'
            : (isRenewal && licenseReady) || handoff.stage === 'received'
              ? 'success'
              : licenseReady
                ? 'info'
                : 'neutral',
        },
      ]
    : [
        {
          label: 'Ghi lên blockchain',
          status:
            current.orderStatus !== 'PAYMENT_ACCEPTED'
              ? 'Chưa bắt đầu'
              : renewalFailed
                ? 'Cần kiểm tra'
                : isRenewal && current.renewalStatus === 'RETRYABLE_FAILED'
                  ? 'Đang thử gửi lại'
                  : blockchainSubmitted
                    ? 'Đã gửi'
                    : licenseNeedsReview
                      ? 'Cần kiểm tra'
                      : isRenewal && current.renewalStatus === 'PENDING'
                        ? 'Đang chờ gửi'
                        : !isRenewal && license.data?.status === 'PENDING_ONCHAIN'
                          ? 'Đang gửi'
                          : 'Đang chờ',
          tone:
            current.orderStatus !== 'PAYMENT_ACCEPTED'
              ? 'neutral'
              : renewalFailed ||
                  (isRenewal && current.renewalStatus === 'RETRYABLE_FAILED') ||
                  (!blockchainSubmitted && licenseNeedsReview)
                ? 'warning'
                : blockchainSubmitted
                  ? 'success'
                  : 'info',
        },
        {
          label: 'Xác nhận blockchain',
          status:
            current.orderStatus !== 'PAYMENT_ACCEPTED'
              ? 'Chưa bắt đầu'
              : isReorgOrStale
                ? 'Đang xác minh lại'
                : renewalFailed || licenseNeedsReview
                  ? 'Cần kiểm tra'
                  : (isRenewal ? renewalConfirmed : chainConfirmed)
                    ? 'Hoàn tất'
                    : blockchainSubmitted || (!isRenewal && license.data?.status === 'PENDING_ONCHAIN')
                      ? !isRenewal && (license.data?.confirmationCount ?? 0) > 0
                        ? `Đang xác nhận (${license.data!.confirmationCount} xác nhận)`
                        : 'Đang xác nhận'
                      : 'Chưa bắt đầu',
          tone:
            current.orderStatus !== 'PAYMENT_ACCEPTED'
              ? 'neutral'
              : isReorgOrStale || renewalFailed || licenseNeedsReview
                ? 'warning'
                : (isRenewal ? renewalConfirmed : chainConfirmed)
                  ? 'success'
                  : blockchainSubmitted || (!isRenewal && license.data?.status === 'PENDING_ONCHAIN')
                    ? 'info'
                    : 'neutral',
        },
        isRenewal
          ? {
              label: 'Cập nhật hạn dùng',
              status:
                current.orderStatus !== 'PAYMENT_ACCEPTED'
                  ? 'Chưa bắt đầu'
                  : licenseReady
                    ? 'Hoàn tất'
                    : renewalFailed || licenseNeedsReview
                      ? 'Cần kiểm tra'
                      : renewalConfirmed && !renewalProjectionUpdated
                        ? 'Đang đồng bộ'
                        : 'Chờ xác nhận blockchain',
              tone:
                current.orderStatus !== 'PAYMENT_ACCEPTED'
                  ? 'neutral'
                  : licenseReady
                    ? 'success'
                    : renewalFailed || licenseNeedsReview
                      ? 'warning'
                      : renewalConfirmed && !renewalProjectionUpdated
                        ? 'info'
                        : 'neutral',
            }
          : {
              label: 'Mã bản quyền',
              status:
                current.orderStatus !== 'PAYMENT_ACCEPTED'
                  ? 'Chưa bắt đầu'
                  : licenseNeedsReview
                    ? 'Chưa sẵn sàng'
                    : licenseReady
                      ? activationKey
                        ? 'Đang hiển thị'
                        : keyAvailable
                          ? 'Sẵn sàng nhận'
                          : 'Đã nhận mã'
                      : 'Chưa sẵn sàng',
              tone:
                current.orderStatus !== 'PAYMENT_ACCEPTED'
                  ? 'neutral'
                  : licenseNeedsReview
                    ? 'warning'
                    : licenseReady
                      ? activationKey
                        ? 'info'
                        : 'success'
                      : 'neutral',
            },
      ];

  const timelineItems: { label: string; status: string; tone: StatusTone }[] = [
    { label: 'Tạo đơn hàng', status: 'Hoàn tất', tone: 'success' },
    {
      label: 'Chấp nhận điều khoản',
      status: current.serviceTermsAcceptedAt ? 'Đã xác nhận' : 'Chưa xác nhận',
      tone: current.serviceTermsAcceptedAt ? 'success' : 'warning',
    },
    {
      label: 'Thanh toán',
      status: paymentNeedsReview
        ? 'Cần kiểm tra'
        : current.orderStatus === 'PAYMENT_ACCEPTED'
          ? 'Hoàn tất'
          : ['CANCELLED', 'EXPIRED'].includes(current.orderStatus)
            ? orderStatusLabel(current)
            : unsuccessfulReturn
              ? 'Chưa hoàn tất'
              : providerReturned
                ? 'Đang xác nhận'
                : 'Đang chờ',
      tone: paymentTone,
    },
    ...fulfillmentProgress,
  ];

  const heroTone: StatusTone =
    handoff?.tone ??
    (screenState === 'REVIEW'
      ? 'warning'
      : current.orderStatus === 'PAYMENT_ACCEPTED'
        ? licenseReady
          ? 'success'
          : 'info'
        : paymentTone);

  const heroHeading = handoff
    ? isRenewal
      ? 'Gia hạn bản quyền'
      : 'Bản quyền của đơn hàng'
    : screenState === 'LICENSE_READY' || screenState === 'KEY_RETRIEVED'
      ? isRenewal
        ? 'Gia hạn đã hoàn tất'
        : 'Bản quyền đã sẵn sàng'
      : current.orderStatus === 'PAYMENT_ACCEPTED'
        ? 'Thanh toán đã được xác nhận'
        : current.orderStatus === 'WAITING_PAYMENT'
          ? 'Thanh toán qua SePay'
          : 'Trạng thái đơn hàng';

  const heroChipText = handoff
    ? activationKey
      ? 'Mã bản quyền đang hiển thị'
      : handoff.label
    : screenState === 'PAYMENT_REVIEW'
      ? 'Thanh toán cần kiểm tra'
      : screenState === 'WAITING_PAYMENT'
        ? 'Đang chờ thanh toán'
        : screenState === 'PAYMENT_CONFIRMING'
          ? 'Đang xác nhận thanh toán'
          : screenState === 'PAYMENT_ACCEPTED'
            ? 'Thanh toán đã được xác nhận'
            : screenState === 'LICENSE_ISSUING'
              ? 'Đang chuẩn bị bản quyền'
              : screenState === 'LICENSE_READY'
                ? isRenewal
                  ? 'Gia hạn đã hoàn tất'
                  : 'Bản quyền đã sẵn sàng'
                : screenState === 'KEY_RETRIEVED'
                  ? 'Mã bản quyền đã được cấp'
                  : screenState === 'REVIEW'
                    ? 'Cần kiểm tra'
                    : orderStatusLabel(current);

  const heroSubtitle =
    current.orderStatus === 'PAYMENT_ACCEPTED'
      ? licenseReady
        ? isRenewal
          ? 'Hạn sử dụng mới đã được xác nhận trên blockchain.'
          : 'Bản quyền đã được xác nhận và sẵn sàng sử dụng.'
        : 'Hệ thống đang hoàn tất xác nhận và bàn giao bản quyền.'
      : current.orderStatus === 'WAITING_PAYMENT'
        ? 'Hoàn tất chuyển khoản đúng số tiền và nội dung để hệ thống tự động cấp bản quyền.'
        : current.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE'
          ? 'Xem và xác nhận điều khoản dịch vụ bên dưới để tiếp tục thanh toán.'
          : current.orderStatus === 'CANCELLED'
            ? 'Đơn hàng này đã bị hủy và không còn hiệu lực thanh toán.'
            : 'Thời hạn thanh toán của đơn hàng đã kết thúc.';

  const canCancel = ['WAITING_SERVICE_TERMS_ACCEPTANCE', 'WAITING_PAYMENT'].includes(
    current.orderStatus,
  );
  const primarySectionTitle =
    current.orderStatus === 'PAYMENT_ACCEPTED'
      ? 'Thông tin bản quyền'
      : current.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE'
        ? 'Điều khoản dịch vụ'
        : current.orderStatus === 'WAITING_PAYMENT'
          ? 'Hướng dẫn thanh toán'
          : 'Trạng thái đơn hàng';

  /** Tạo hội thoại hỗ trợ gắn trực tiếp với `orderId` hiện tại và chuyển hướng tới trung tâm hỗ trợ. */
  const requestSupport = () => {
    if (createConversation.isPending) return;
    createConversation.mutate(
      {
        contextType: 'ORDER',
        contextId: current.id,
        title: `Hỗ trợ đơn ${current.orderNumber}`,
      },
      {
        onSuccess: (conversation) => {
          void navigate(`/buyer/support?conversation=${encodeURIComponent(conversation.id)}`);
        },
      },
    );
  };

  const copyActivationKey = async () => {
    const key = activationKey;
    if (!key || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(key);
      setCopyStatus('Đã sao chép');
    } catch {
      setCopyStatus('Không thể sao chép. Vui lòng lưu mã thủ công.');
    }
  };

  /**
   * Bắt đầu hoặc tiếp tục phiên thanh toán SePay.
   * Luôn refetch `retryDecision` từ backend trước để chặn thanh toán trùng; nếu phương thức là `POST` sẽ tự động submit form có chữ ký sang SePay.
   */
  const startCheckout = async () => {
    const latest = await retryDecision.refetch();
    if ((!latest.data?.allowed && !latest.data?.canResume) || latest.isError) {
      await checkStatus();
      return;
    }
    simulatePayment.reset();
    checkout.mutate(id, {
      onSuccess: (session) => {
        if (session.checkoutMethod === 'POST') submitSignedCheckout(session);
      },
    });
  };

  /** Kiểm tra lại quyền thanh toán lại từ backend trước khi xóa tham số quay về từ SePay (`?sepay=...`) để mở lại nút thanh toán. */
  const prepareRetry = async () => {
    const latest = await retryDecision.refetch();
    if (!latest.data?.allowed || latest.isError) {
      await checkStatus();
      return;
    }
    checkout.reset();
    setSearchParams({});
  };

  return (
    <div className="workspace-screen payment-screen">
      <PageHeader
        breadcrumb={[
          { label: 'Đơn hàng của tôi', to: '/buyer/orders' },
          { label: current.orderNumber || pageTitle },
        ]}
        title={pageTitle}
        actions={
          current.orderNumber ? (
            <CodeValue value={current.orderNumber} copyLabel="Sao chép mã đơn" />
          ) : null
        }
      />

      {processingModal}
      <OrderCancelModal
        order={cancelModalOpen ? current : undefined}
        cancelMutation={cancel}
        onClose={() => setCancelModalOpen(false)}
      />
      {displayLicense && !providerPurchase ? (
        <ProviderHandoffNotice license={displayLicense} />
      ) : null}
      <LoadingOverlay
        active={checking && !(isPaymentRoute && Boolean(processingStage))}
        label="Đang kiểm tra trạng thái thanh toán"
      />
      <LoadingOverlay
        active={createConversation.isPending}
        label="Đang xử lý yêu cầu: Cần hỗ trợ về đơn này"
      />

      {/* 1. Hero status card (always first on desktop and mobile) */}
      <section className={`payment-hero-card payment-hero-card--${heroTone}`} aria-label="Trạng thái đơn hàng">
        <div className="payment-hero-card__lead">
          <span className={`payment-hero-card__icon payment-hero-card__icon--${heroTone}`}>
            {current.orderStatus === 'PAYMENT_ACCEPTED' ? (
              <SafetyCertificateOutlined aria-hidden="true" />
            ) : (
              <CreditCardOutlined aria-hidden="true" />
            )}
          </span>
          <div className="payment-hero-card__copy">
            <div className="payment-hero-card__title-row" aria-live="polite">
              <h2 className="heading-display">{heroHeading}</h2>
              <StatusChip tone={heroTone}>{heroChipText}</StatusChip>
            </div>
            <p className="payment-hero-card__desc">{heroSubtitle}</p>
            <div className="payment-hero-card__summary">
              <span>{current.productNameSnapshot}</span>
              {/* Separator lives inside the following item so "·" never dangles at a line end. */}
              {current.planNameSnapshot ? (
                <span className="payment-hero-card__item">
                  <span aria-hidden="true" className="payment-hero-card__sep">
                    ·
                  </span>
                  <span>{current.planNameSnapshot}</span>
                </span>
              ) : null}
              <span className="payment-hero-card__item">
                <span aria-hidden="true" className="payment-hero-card__sep">
                  ·
                </span>
                <MoneyValue amount={formatMoney(current.priceVndSnapshot)} strong />
              </span>
            </div>
          </div>
        </div>

        <div className="payment-hero-card__actions">
          {processingStage && isPaymentRoute ? (
            <Button onClick={() => setDismissedOrder(undefined)}>Xem tiến trình</Button>
          ) : waitingPayment || processingStage ? (
            <Button disabled={checking} onClick={() => void checkStatus()}>
              Kiểm tra lại trạng thái
            </Button>
          ) : null}
          <Button disabled={createConversation.isPending} onClick={requestSupport}>
            Cần hỗ trợ về đơn này
          </Button>
          {canCancel ? (
            <Button
              danger
              disabled={cancel.isPending}
              onClick={() => {
                cancel.reset();
                setCancelModalOpen(true);
              }}
            >
              Hủy đơn
            </Button>
          ) : null}
          <Button href="/buyer/orders">Về đơn hàng</Button>
        </div>
      </section>

      {createConversation.isError ? (
        <Alert
          className="payment-support-alert"
          showIcon
          role="alert"
          type="error"
          title={describeApiError(
            createConversation.error,
            'Không thể tạo yêu cầu hỗ trợ. Vui lòng thử lại.',
          )}
          action={
            <Button disabled={createConversation.isPending} onClick={requestSupport}>
              Thử lại
            </Button>
          }
        />
      ) : null}

      {/* 2. Balanced 2/3 – 1/3 layout: main = thanh toán + tiến trình, aside = chi tiết đơn (sticky ≥992px). Mobile stacks: trạng thái -> thanh toán -> tiến trình -> chi tiết */}
      <div className="payment-layout">
        <div className="payment-main-col">
          <Section
            {...(current.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE'
              ? {}
              : { title: primarySectionTitle, ariaLabel: primarySectionTitle })}
            className="payment-card"
          >
            {providerPurchase && displayLicense ? (
              <OrderProviderLicense key={displayLicense.id} license={displayLicense} />
            ) : null}

            {paymentNeedsReview ? (
              <Alert
                showIcon
                type="warning"
                title="Giao dịch đã được ghi nhận nhưng cần kiểm tra"
                description={
                  <>
                    Giao dịch cho đơn {current.orderNumber} đang chờ đối soát. Nếu đã chuyển tiền,
                    đừng thanh toán lại. <a href="/buyer/support">Liên hệ hỗ trợ</a> kèm mã đơn và
                    chứng từ giao dịch.
                  </>
                }
              />
            ) : null}

            {order.isError || (waitingPayment && history.isError) ? (
              <Alert
                showIcon
                type="warning"
                title="Không thể cập nhật đầy đủ trạng thái. Dữ liệu đang hiển thị có thể chưa mới nhất."
              />
            ) : null}

            {licenseQueryErrorMessage ? (
              <Alert showIcon type="info" title={licenseQueryErrorMessage} />
            ) : null}

            {licenseReady && !handoff ? (
              <Alert
                showIcon
                type="success"
                title={isRenewal ? 'Gia hạn đã hoàn tất' : 'Bản quyền đã sẵn sàng'}
                description={
                  isRenewal
                    ? 'Hạn sử dụng mới đã được xác nhận trên blockchain. Tiếp tục sử dụng mã bản quyền hiện tại, không cần nhận mã mới.'
                    : 'Bản quyền đã được xác nhận trên blockchain. Bạn có thể nhận mã bản quyền một lần.'
                }
              />
            ) : null}

            {searchParams.get('sepay') === 'error' &&
            current.orderStatus === 'WAITING_PAYMENT' &&
            !paymentNeedsReview ? (
              <Alert
                showIcon
                type="error"
                title="SePay báo giao dịch không thành công. Đang kiểm tra trạng thái thanh toán để xác định bước tiếp theo an toàn."
              />
            ) : null}

            {searchParams.get('sepay') === 'cancel' &&
            current.orderStatus === 'WAITING_PAYMENT' &&
            !paymentNeedsReview ? (
              <Alert
                showIcon
                type="warning"
                title="Bạn đã hủy thanh toán trên SePay. Đang xác minh không có giao dịch nào còn chờ xác nhận."
              />
            ) : null}

            {licenseNeedsReview && current.orderStatus === 'PAYMENT_ACCEPTED' ? (
              <Alert
                showIcon
                type="warning"
                title="Thanh toán đã xác nhận. Bản quyền đang cần được kiểm tra thêm."
                description={
                  handoff
                    ? 'Chưa thể nhận mã mới. Kiểm tra trạng thái bản quyền hoặc liên hệ hỗ trợ theo đơn hàng; việc sử dụng sản phẩm do nhà cung cấp quản lý.'
                    : 'Quyền sử dụng và mã bản quyền vẫn bị khóa cho đến khi trạng thái blockchain được xác nhận lại.'
                }
              />
            ) : current.orderStatus === 'PAYMENT_ACCEPTED' ? (
              !licenseReady && !providerPurchase && !licenseQueryErrorMessage ? (
                <p className="payment-card__intro" role="status" aria-live="polite">
                  {isRenewal
                    ? 'Thanh toán đã xác nhận. Hạn sử dụng đang được cập nhật trên blockchain; mã bản quyền hiện tại được giữ nguyên.'
                    : 'Thanh toán đã xác nhận. Hệ thống đang ghi nhận và cấp bản quyền; bạn có thể theo dõi từng bước trong tiến trình đơn hàng bên dưới.'}
                </p>
              ) : null
            ) : current.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE' ? (
              <OrderTermsPanel order={current} />
            ) : current.orderStatus === 'CANCELLED' ? (
              <Alert
                showIcon
                type="error"
                title="Đơn hàng đã bị hủy"
                description="Đơn hàng này đã bị hủy và không còn hiệu lực thanh toán."
              />
            ) : current.orderStatus === 'EXPIRED' ? (
              <Alert
                showIcon
                type="warning"
                title="Đơn hàng đã hết hạn"
                description="Thời hạn thanh toán của đơn hàng đã kết thúc. Bạn có thể tạo đơn hàng mới nếu vẫn có nhu cầu."
              />
            ) : reviewClosedNeedsSupport ? (
              <Alert
                showIcon
                type="info"
                title="Đã có kết quả kiểm tra giao dịch"
                description={
                  <>
                    Giao dịch này chưa cấp quyền sử dụng và đơn chưa được mở thanh toán lại.{' '}
                    <Link to={`/buyer/support?orderId=${encodeURIComponent(id)}`}>
                      Liên hệ hỗ trợ theo đơn hàng
                    </Link>{' '}
                    để xem kết quả và bước tiếp theo.
                  </>
                }
              />
            ) : paymentNeedsReview ? null : payment && vietQr ? (
              checkoutAttemptExpired ? (
                <Alert
                  showIcon
                  type="warning"
                  title="Mã QR đã hết hạn"
                  description="Hãy kiểm tra trạng thái giao dịch trước khi tạo yêu cầu mới."
                  action={
                    <Button
                      onClick={() => {
                        checkout.reset();
                        void navigate(location.pathname, { replace: true, state: null });
                        void retryDecision.refetch();
                      }}
                    >
                      Kiểm tra lại
                    </Button>
                  }
                />
              ) : (
                <div className="payment-vietqr">
                  {vietQr.mode === 'sandbox' ? (
                    <Alert
                      showIcon
                      type="info"
                      title="Thanh toán thử nghiệm"
                      description="Dùng nút giả lập để kiểm tra giao dịch."
                    />
                  ) : null}
                  <div className="payment-vietqr__panel">
                    <div className="payment-vietqr__qr-box">
                      <span className="payment-vietqr__qr-label">
                        <QrcodeOutlined aria-hidden="true" /> VietQR · SePay
                      </span>
                      {vietQr.imageUrl ? (
                        <img
                          width={184}
                          height={184}
                          src={vietQr.imageUrl}
                          alt="Mã VietQR chuyển khoản cho đơn hàng"
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        <div role="img" aria-label="Mã QR thử nghiệm">
                          <QRCode
                            type="svg"
                            size={184}
                            value={`EmuKey Sandbox ${payment.checkoutReference}`}
                          />
                        </div>
                      )}
                    </div>
                    <div className="payment-vietqr__info">
                      <KeyValueList
                        items={[
                          {
                            key: 'amount',
                            label: 'Số tiền',
                            value: (
                              <MoneyValue
                                amount={formatMoney(payment.amountVnd)}
                                strong
                                className="payment-vietqr__amount"
                              />
                            ),
                          },
                          ...(vietQr.accountNumber
                            ? [
                                {
                                  key: 'account',
                                  label: 'Tài khoản nhận',
                                  value: (
                                    <span className="payment-vietqr__account">
                                      <span className="payment-vietqr__bank">{vietQr.bank}</span>
                                      <CodeValue
                                        value={vietQr.accountNumber}
                                        truncate={false}
                                        copyLabel="Sao chép số tài khoản"
                                      />
                                    </span>
                                  ),
                                },
                              ]
                            : []),
                          {
                            key: 'reference',
                            label: 'Nội dung chuyển khoản',
                            value: (
                              <CodeValue
                                value={payment.checkoutReference}
                                truncate={false}
                                copyLabel="Sao chép nội dung chuyển khoản"
                              />
                            ),
                          },
                          {
                            key: 'expires',
                            label: 'Hạn thanh toán',
                            value: new Date(payment.expiresAt).toLocaleString('vi-VN'),
                          },
                        ]}
                      />
                    </div>
                  </div>

                  {vietQr.mode === 'sandbox' && vietQr.canSimulate ? (
                    <div className="payment-vietqr__simulate">
                      <Button
                        type="primary"
                        aria-label="Giả lập thanh toán"
                        loading={simulatePayment.isPending}
                        disabled={simulatePayment.isSuccess || order.isError}
                        onClick={() =>
                          simulatePayment.mutate(
                            { orderId: id, attemptId: payment.attemptId },
                            { onSuccess: () => void order.refetch() },
                          )
                        }
                      >
                        Giả lập thanh toán
                      </Button>
                    </div>
                  ) : null}

                  {simulatePayment.isError ? (
                    <Alert
                      showIcon
                      type="error"
                      title="Chưa thể xác nhận đã gửi yêu cầu giả lập."
                      description="Bạn vẫn có thể kiểm tra trạng thái giao dịch trên trang này."
                    />
                  ) : null}

                  <p className="payment-card__intro" role="status">
                    {simulatePayment.isSuccess
                      ? 'Đang chờ xác nhận giao dịch giả lập từ SePay.'
                      : vietQr.mode === 'sandbox'
                        ? 'Trạng thái tự cập nhật khi SePay gửi xác nhận.'
                        : 'Quét mã bằng ứng dụng ngân hàng. Trạng thái tự cập nhật sau khi hệ thống nhận được xác nhận.'}
                  </p>
                </div>
              )
            ) : retryDecision.data?.canResume &&
              !retryDecision.isError &&
              (!providerReturned || unsuccessfulReturn) ? (
              <div className="payment-action-block">
                <Alert
                  showIcon
                  type="info"
                  title="Phiên thanh toán trước vẫn còn hiệu lực"
                  description="Bạn có thể tiếp tục đúng phiên này. Nếu đã chuyển tiền, hãy chờ xác nhận và không thanh toán thêm."
                />
                <div className="payment-action-row">
                  <Button
                    type="primary"
                    disabled={checkout.isPending || retryDecision.isFetching || order.isError}
                    onClick={() => void startCheckout()}
                  >
                    Tiếp tục phiên thanh toán
                  </Button>
                </div>
              </div>
            ) : unsuccessfulReturn ? (
              retryDecision.isPending || retryDecision.isFetching ? (
                <div className="payment-inline-loading">
                  <Spin aria-label="Đang xác minh giao dịch trước khi thanh toán lại" />
                  <span>Đang xác minh giao dịch trước khi thanh toán lại…</span>
                </div>
              ) : retryDecision.isError ? (
                <Alert
                  showIcon
                  type="warning"
                  title="Chưa thể xác minh an toàn trạng thái thanh toán."
                  description="Không thử thanh toán lại lúc này. Kiểm tra trạng thái hoặc liên hệ hỗ trợ nếu đã chuyển tiền."
                  action={
                    <Button onClick={() => void retryDecision.refetch()}>Thử xác minh lại</Button>
                  }
                />
              ) : retryDecision.data?.allowed ? (
                <div className="payment-action-row">
                  <Button
                    type="primary"
                    aria-label="Thanh toán lại"
                    loading={checkout.isPending}
                    disabled={checkout.isPending}
                    onClick={() => void prepareRetry()}
                  >
                    Thanh toán lại
                  </Button>
                </div>
              ) : (
                <Alert
                  showIcon
                  type="warning"
                  title={
                    retryDecision.data?.reason === 'PAYMENT_REVIEW'
                      ? 'Giao dịch cần được kiểm tra trước khi thanh toán tiếp.'
                      : retryDecision.data?.reason === 'ATTEMPT_PENDING'
                        ? 'Yêu cầu thanh toán trước đang chờ xác nhận hoặc đối soát.'
                        : 'Đơn hàng hiện không thể bắt đầu thanh toán mới.'
                  }
                  description="Nếu đã chuyển tiền, không thanh toán lại. Hãy kiểm tra trạng thái hoặc liên hệ hỗ trợ kèm mã đơn hàng."
                />
              )
            ) : providerReturned ? null : retryDecision.isError ||
              (!retryDecision.isPending && !retryDecision.data?.allowed) ? (
              <Alert
                showIcon
                type="warning"
                title="Chưa thể bắt đầu thanh toán mới"
                description="Yêu cầu trước đang chờ xác nhận hoặc cần kiểm tra thêm. Hãy kiểm tra lại trạng thái; nếu đã chuyển tiền, không thanh toán lại."
              />
            ) : !payment ? (
              checkout.isPending ? (
                <LoadingOverlay label="Đang tạo yêu cầu thanh toán" />
              ) : (
                <div className="payment-action-block">
                  <p className="payment-card__intro">
                    Trạng thái đơn hàng tự cập nhật khi hệ thống nhận được xác nhận thanh toán từ
                    SePay.
                  </p>
                  {checkout.error ? (
                    <Alert
                      showIcon
                      type="error"
                      title="Không thể chuẩn bị thanh toán. Đơn hàng vẫn được giữ để bạn thử lại."
                    />
                  ) : null}
                  <div className="payment-action-row">
                    <Button
                      type="primary"
                      size="large"
                      aria-label="Thanh toán qua SePay"
                      icon={<ArrowRightOutlined aria-hidden="true" />}
                      iconPlacement="end"
                      loading={checkout.isPending || retryDecision.isFetching}
                      disabled={
                        checkout.isPending ||
                        retryDecision.isPending ||
                        retryDecision.isFetching ||
                        order.isError
                      }
                      onClick={() => void startCheckout()}
                    >
                      Thanh toán qua SePay
                    </Button>
                  </div>
                </div>
              )
            ) : (
              <div className="payment-action-block">
                <KeyValueList
                  items={[
                    {
                      key: 'checkoutReference',
                      label: 'Mã thanh toán',
                      value: (
                        <CodeValue
                          value={payment.checkoutReference}
                          truncate={false}
                          copyLabel="Sao chép mã thanh toán"
                        />
                      ),
                    },
                    {
                      key: 'amountVnd',
                      label: 'Số tiền',
                      value: <MoneyValue amount={formatMoney(payment.amountVnd)} strong />,
                    },
                    {
                      key: 'expiresAt',
                      label: payment.expiresWithOrder
                        ? 'Hết hạn cùng đơn hàng'
                        : 'Hết hạn yêu cầu',
                      value: new Date(payment.expiresAt).toLocaleString('vi-VN'),
                    },
                  ]}
                />
                {checkoutAttemptExpired ? (
                  <Alert
                    showIcon
                    type="warning"
                    title="Yêu cầu thanh toán đã hết hạn."
                    description="Tạo yêu cầu mới để tiếp tục thanh toán đơn hàng này."
                    action={<Button onClick={() => checkout.reset()}>Tạo yêu cầu mới</Button>}
                  />
                ) : (
                  <form
                    action={payment.checkoutUrl}
                    id="sepay-checkout-form"
                    data-testid="sepay-checkout-form"
                    method="post"
                    className="payment-action-row"
                  >
                    {Object.entries(payment.checkoutFields).map(([name, value]) => (
                      <input key={name} name={name} type="hidden" value={value} />
                    ))}
                    <Button htmlType="submit" type="primary" size="large">
                      {payment.checkoutUrl.includes('sandbox')
                        ? 'Thanh toán trên SePay Sandbox'
                        : 'Thanh toán trên SePay'}
                    </Button>
                  </form>
                )}
                <Alert
                  showIcon
                  type="info"
                  title="Trạng thái sẽ tự cập nhật sau khi hệ thống nhận được xác nhận từ cổng thanh toán."
                />
              </div>
            )}

            {licenseReady ? (
              <div className="payment-license-block">
                <KeyValueList
                  items={[
                    {
                      key: 'product',
                      label: 'Sản phẩm',
                      value: license.data?.productName ?? current.productNameSnapshot,
                    },
                    {
                      key: 'plan',
                      label: 'Gói',
                      value: license.data?.plan.name ?? current.planNameSnapshot,
                    },
                    {
                      key: 'publicLicenseId',
                      label: 'Mã tra cứu bản quyền',
                      value: license.data?.publicLicenseId ? (
                        <CodeValue
                          value={license.data.publicLicenseId}
                          copyLabel="Sao chép mã tra cứu"
                        />
                      ) : (
                        'Đang cập nhật'
                      ),
                    },
                    {
                      key: 'expiresAt',
                      label: 'Hạn dùng',
                      value: license.data
                        ? new Date(license.data.expiresAt).toLocaleDateString('vi-VN')
                        : 'Đang cập nhật',
                    },
                    {
                      key: 'devices',
                      label: handoff ? 'Phạm vi sử dụng' : 'Thiết bị tối đa',
                      value: handoff
                        ? `${license.data?.maxActiveDevices ?? current.maxActiveDevicesSnapshot} thiết bị · nhà cung cấp quản lý`
                        : (license.data?.maxActiveDevices ?? current.maxActiveDevicesSnapshot),
                    },
                  ]}
                />

                {isRenewal ? (
                  <div className="payment-action-row">
                    <Button
                      type="primary"
                      href={`/buyer/licenses?licenseId=${encodeURIComponent(license.data!.id)}`}
                    >
                      Xem bản quyền đã gia hạn
                    </Button>
                    <Button href="/buyer/orders">Xem đơn hàng đã mua</Button>
                  </div>
                ) : !providerPurchase ? (
                  <div className="payment-key-delivery">
                    {activationKey ? null : keyAvailable ? (
                      <>
                        <p className="payment-key-delivery__note">
                          Mã bản quyền chỉ được hiển thị một lần. Hãy lưu lại trước khi rời trang.
                        </p>
                        <div className="payment-action-row">
                          <Button
                            type="primary"
                            disabled={retrieveKey.isPending}
                            onClick={() => {
                              setRetrieveError(null);
                              retrieveKey.mutate(
                                { id: license.data!.id, keyVersion: license.data!.keyVersion },
                                {
                                  onSuccess: (value) => {
                                    setDeliveredKey({
                                      value: value.activationKey,
                                      keyVersion: value.keyVersion,
                                    });
                                    setCopyStatus('');
                                    setKeyDialogOpen(true);
                                    retrieveKey.reset();
                                  },
                                  onError: (error) => {
                                    setRetrieveError(error);
                                    retrieveKey.reset();
                                  },
                                },
                              );
                            }}
                          >
                            Nhận mã bản quyền
                          </Button>
                          <Button href="/buyer/orders">Xem đơn hàng đã mua</Button>
                        </div>
                        <LoadingOverlay
                          active={retrieveKey.isPending}
                          label="Đang xử lý yêu cầu: Nhận mã bản quyền"
                        />
                      </>
                    ) : (
                      <>
                        <Alert
                          showIcon
                          type="info"
                          title="Mã bản quyền đã được nhận"
                          description={
                            <>
                              Nếu bạn đã mất mã, hãy sử dụng quy trình khôi phục mã.{' '}
                              <a
                                href={`/buyer/licenses?licenseId=${encodeURIComponent(license.data!.id)}&recover=1`}
                              >
                                Mở quản lý bản quyền
                              </a>
                            </>
                          }
                        />
                        <div className="payment-action-row">
                          <Button href="/buyer/orders">Xem đơn hàng đã mua</Button>
                        </div>
                      </>
                    )}

                    {activationKey ? (
                      <>
                        <div className="payment-action-row">
                          <Button type="primary" onClick={() => setKeyDialogOpen(true)}>
                            Xem mã bản quyền
                          </Button>
                          <Button href="/buyer/orders">Xem đơn hàng đã mua</Button>
                        </div>
                        <Modal
                          centered
                          className="payment-dialog"
                          width={520}
                          open={keyDialogOpen}
                          title="Mã bản quyền của bạn"
                          mask={{ closable: false }}
                          onCancel={() => setKeyDialogOpen(false)}
                          footer={
                            <div className="payment-dialog__actions">
                              <Button onClick={() => void copyActivationKey()}>Sao chép</Button>
                              <Button
                                type="primary"
                                loading={acknowledgeKey.isPending}
                                onClick={() => {
                                  if (license.data) {
                                    acknowledgeKey.mutate(license.data.id, {
                                      onSuccess: () => {
                                        setKeyDialogOpen(false);
                                        setDeliveredKey(null);
                                        void license.refetch();
                                      },
                                    });
                                  }
                                }}
                              >
                                Tôi đã lưu mã
                              </Button>
                              <Button onClick={() => setKeyDialogOpen(false)}>Đóng</Button>
                            </div>
                          }
                        >
                          <div className="activation-key-dialog-content">
                            <p>
                              Mã bản quyền chỉ được cấp một lần. Hãy sao chép và lưu ở nơi an toàn
                              trước khi rời trang.
                            </p>
                            <Input.Password
                              aria-label="Mã bản quyền"
                              readOnly
                              value={activationKey}
                            />
                            <span role="status" aria-live="polite">
                              {copyStatus ||
                                'Đóng cửa sổ này vẫn có thể xem lại mã trong trang hiện tại. Tải lại hoặc rời trang sẽ mất mã đang hiển thị.'}
                            </span>
                            {acknowledgeKey.isError ? (
                              <Alert
                                showIcon
                                type="error"
                                title="Chưa thể xác nhận đã lưu mã. Hãy thử lại."
                              />
                            ) : null}
                          </div>
                        </Modal>
                      </>
                    ) : null}
                    {retrieveErrorMessage ? (
                      <Alert showIcon type="warning" title={retrieveErrorMessage} />
                    ) : null}
                  </div>
                ) : (
                  <div className="payment-action-row">
                    <Button href="/buyer/orders">Xem đơn hàng đã mua</Button>
                  </div>
                )}
              </div>
            ) : null}
          </Section>

          <Section
            title="Tiến trình đơn hàng"
            ariaLabel="Tiến trình đơn hàng"
            className="payment-timeline-section"
          >
            {awaitingBlockchain ? (
              <div className="payment-timeline__notice" role="status" aria-live="polite">
                {elapsedWaitLabel ? (
                  <strong className="payment-timeline__elapsed">{elapsedWaitLabel}</strong>
                ) : null}
                <span>Ghi blockchain có thể mất vài phút; trang tự cập nhật.</span>
              </div>
            ) : null}
            <ol className="payment-timeline" aria-label="Tiến trình đơn hàng">
              {timelineItems.map((item) => (
                <li
                  key={item.label}
                  className={`payment-timeline__item payment-timeline__item--${item.tone}`}
                >
                  <span className="payment-timeline__dot">{timelineDotIcon(item.tone)}</span>
                  <div className="payment-timeline__content">
                    <span className="payment-timeline__label">{item.label}</span>
                    <StatusChip tone={item.tone}>{item.status}</StatusChip>
                  </div>
                </li>
              ))}
            </ol>
          </Section>

          <Section
            title="Thông tin chi tiết gói"
            ariaLabel="Thông tin chi tiết gói"
            className="payment-package-section"
          >
            <KeyValueList
              compact
              items={[
                { key: 'provider', label: 'Nhà cung cấp', value: current.providerNameSnapshot },
                {
                  key: 'duration',
                  label: 'Thời hạn',
                  value:
                    current.durationMonthsSnapshot != null
                      ? `${current.durationMonthsSnapshot} tháng`
                      : '—',
                },
                {
                  key: 'devices',
                  label: 'Số thiết bị tối đa',
                  value:
                    current.maxActiveDevicesSnapshot != null
                      ? `${current.maxActiveDevicesSnapshot} thiết bị`
                      : '—',
                },
                {
                  key: 'planVersion',
                  label: 'Phiên bản gói',
                  value: current.planVersionSnapshot ?? '—',
                },
                {
                  key: 'orderType',
                  label: 'Loại đơn',
                  value:
                    current.orderType === 'RENEWAL'
                      ? 'Gia hạn bản quyền'
                      : 'Mua bản quyền mới',
                },
              ]}
            />
            <OrderEntitlements entitlements={current.entitlementsSnapshot} />
            <p className="buyer-drawer-card__note">
              Thông tin được lưu tại thời điểm tạo đơn. Đơn chưa thanh toán có thời hạn 30 phút.
            </p>
          </Section>
        </div>

        <aside className="payment-aside-col">
          <OrderSummary
            sticky
            order={{
              orderStatus: current.orderStatus,
              orderType: current.orderType,
              providerName: current.providerNameSnapshot,
              buyerName: current.purchaseSnapshot?.buyerName ?? user?.displayName ?? '—',
              buyerEmail: current.purchaseSnapshot?.buyerEmail ?? user?.email ?? '—',
              pricing: current.purchaseSnapshot ?? null,
              createdAt: current.createdAt,
              paymentDueAt: current.paymentDueAt,
              total: current.priceVndSnapshot,
              ...(current.listPriceVnd !== undefined ? { listPriceVnd: current.listPriceVnd } : {}),
              ...(current.discountVnd !== undefined ? { discountVnd: current.discountVnd } : {}),
              ...(current.promotionCode !== undefined ? { promotionCode: current.promotionCode } : {}),
              productName: current.productNameSnapshot,
              planName: current.planNameSnapshot,
              billingCycle: current.billingCycleSnapshot,
              durationMonths: current.durationMonthsSnapshot,
              maxActiveDevices: current.maxActiveDevicesSnapshot,
              orderNumber: current.orderNumber,
            }}
          />
        </aside>
      </div>
    </div>
  );
}
