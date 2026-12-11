/**
 * Modal điều phối toàn bộ quy trình mua bản quyền nhiều bước trong tầng presentation:
 * chọn cấu hình gói -> đọc & chấp thuận điều khoản -> khởi tạo thanh toán SePay/VietQR hoặc khôi phục đơn cũ.
 */
import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  LockOutlined,
} from '@ant-design/icons';
import { Alert, Button, Modal, Radio, Spin, Steps } from 'antd';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { ApiRequestError, describeApiError, useAuth } from '../../application/auth/authContext';
import { formatVnd } from '../formatters';
import {
  clearCheckoutIntent,
  readCheckoutIntent,
  writeCheckoutIntent,
  type CheckoutIntent,
} from '../../application/orders/checkoutIntent';
import {
  type OrderDetail,
  useOrder,
  useOrderMutations,
  useOrderTerms,
  usePaymentRetryDecision,
} from '../../application/orders/orderQueries';
import type { PromotionQuoteResult } from '../../application/promotions/promotionQueries';
import { resolvePurchasableOffer, type DevicePlan, type Product } from '../../domain/product';
import type { CheckoutSessionDto } from '../../infrastructure/api/generated';
import { OrderEntitlements, OrderSummary } from './OrderSummary';
import { PromotionCodeBox } from './PromotionCodeBox';
import { ServiceTermsAcceptance } from './ServiceTermsAcceptance';
import {
  EmptyState,
  KeyValueList,
  ModalFocusBoundary,
  MoneyValue,
} from './WorkspacePrimitives';

export interface PurchaseFlowModalProps {
  readonly open: boolean;
  readonly product: Product;
  /** Exact offer chosen before opening the modal (Catalog / Compare). */
  readonly initialPlanId?: string;
  /** Order id to resume, e.g. from the `?orderId=` deep link. */
  readonly resumeOrderId?: string;
  readonly onClose: () => void;
  /** Lets the caller (Buyer Checkout fallback route) reflect the created order in its URL. */
  readonly onOrderPrepared?: (order: OrderDetail) => void;
}

type Stage = 'configuration' | 'terms' | 'status';

/**
 * PAY-12: a signed SePay handoff must be a real browser form POST. Building the
 * form here keeps the existing gateway contract (signed hidden fields, POST,
 * same-document navigation) while letting the purchase modal own the UX.
 * https://docs.sepay.vn/
 */
export function submitSignedCheckout(session: CheckoutSessionDto): HTMLFormElement {
  const form = document.createElement('form');
  form.method = 'post';
  form.action = session.checkoutUrl;
  form.target = '_self';
  form.style.display = 'none';
  for (const [name, value] of Object.entries(session.checkoutFields)) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    form.appendChild(input);
  }
  document.body.appendChild(form);
  try {
    form.requestSubmit();
  } catch {
    // sandboxed browsers may not implement requestSubmit.
    form.submit();
  }
  return form;
}

/** Tạo chuỗi tóm tắt nhanh số thiết bị, thời hạn và đơn giá của một gói. */
function offerDetails(offer: DevicePlan): string {
  const parts = [`${offer.devices} thiết bị`];
  if (offer.durationMonths) parts.push(`${offer.durationMonths} tháng`);
  parts.push(formatVnd(offer.priceVnd));
  return parts.join(' · ');
}

/**
 * The order snapshot is the only authority for what the buyer pays. If the
 * Provider changed the catalog after the offer list was loaded, the exact plan
 * lookup fails or the snapshotted price no longer matches, and the buyer must
 * decide again instead of paying a stale configuration.
 */
function snapshotConflict(order: OrderDetail | undefined, offer: DevicePlan | undefined): string | null {
  if (!order) return null;
  if (!offer) return 'Gói đã chọn không còn được công bố. Hãy chọn lại cấu hình.';
  if (order.planId !== offer.id)
    return 'Gói đã chọn đã thay đổi so với lúc bắt đầu. Hãy xác nhận lại cấu hình.';
  if ((order.purchaseSnapshot?.basePriceVnd ?? order.priceVndSnapshot) !== offer.priceVnd)
    return 'Giá của gói đã thay đổi so với lựa chọn trước đó. Hãy xác nhận lại cấu hình.';
  return null;
}

/**
 * Modal mua bản quyền theo 3 bước: `configuration`, `terms`, và `status`.
 * Tác dụng phụ: tạo đơn hàng, lưu/xóa checkout intent, chấp thuận điều khoản và điều hướng sang VietQR hoặc POST sang SePay.
 */
export function PurchaseFlowModal({
  open,
  product,
  initialPlanId,
  resumeOrderId,
  onClose,
  onOrderPrepared,
}: PurchaseFlowModalProps) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const mutations = useOrderMutations();
  const [stage, setStage] = useState<Stage>('configuration');
  const stageTitleRef = useRef<HTMLHeadingElement>(null);
  const consentRef = useRef<HTMLDivElement>(null);
  const actionInFlight = useRef(false);
  useEffect(() => {
    if (open) stageTitleRef.current?.focus();
  }, [open, stage]);
  const [selectedPlanId, setSelectedPlanId] = useState('');
  const [deviceQuantity, setDeviceQuantity] = useState<number>();
  const [durationMonths, setDurationMonths] = useState<number>();
  const [appliedQuote, setAppliedQuote] = useState<PromotionQuoteResult | null>(null);
  const [order, setOrder] = useState<OrderDetail>();
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [intentVersion, setIntentVersion] = useState(0);
  // Refresh the persisted intent only on an explicit open, not on render. The
  // version makes the order query follow a newly loaded intent without making
  // a successful create mutate its own effect dependencies.
  const intentRef = useRef<CheckoutIntent | null>(null);
  const [intentOrderId, setIntentOrderId] = useState('');
  const [ignoredResumeOrderId, setIgnoredResumeOrderId] = useState<string>();
  // Ưu tiên đơn hàng truyền qua deep link (?orderId=) trước checkout intent lưu cục bộ.
  const requestedResumeId = resumeOrderId !== ignoredResumeOrderId ? resumeOrderId : undefined;
  const resumableOrderId = requestedResumeId ?? intentOrderId;
  const effectiveIntent = requestedResumeId
    ? null
    : intentRef.current?.productSlug === product.slug
      ? intentRef.current
      : null;
  const resumedOrder = useOrder(open ? resumableOrderId : '');
  const terms = useOrderTerms(open ? (order?.id ?? '') : '');
  const [preparingPayment, setPreparingPayment] = useState(false);
  const pending =
    preparingPayment ||
    mutations.create.isPending ||
    mutations.acceptServiceTerms.isPending ||
    mutations.checkout.isPending;

  const selectedOffer = useMemo(
    () => resolvePurchasableOffer(product.plans, selectedPlanId),
    [product.plans, selectedPlanId],
  );
  const conflict = snapshotConflict(order, selectedOffer);
  const chosenDevices = deviceQuantity ?? selectedOffer?.devices ?? 1;
  const chosenMonths = durationMonths ?? selectedOffer?.durationMonths ?? 1;
  const validConfiguration =
    Number.isInteger(chosenDevices) &&
    chosenDevices >= 1 &&
    chosenDevices <= 2147483647 &&
    [1, 2, 3, 6, 12].includes(chosenMonths);
  const orderStatus = order?.orderStatus;
  const needsConsent = orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE';
  const waitingPayment = orderStatus === 'WAITING_PAYMENT';
  const retryDecision = usePaymentRetryDecision(order?.id ?? '', open && waitingPayment);
  // Chỉ cho phép thanh toán khi retryDecision xác nhận an toàn, tránh tạo phiên trả tiền trùng.
  const paymentBlocked =
    waitingPayment &&
    (retryDecision.isError ||
      !retryDecision.data ||
      (!retryDecision.data.allowed && !retryDecision.data.canResume));
  const paymentAccepted = orderStatus === 'PAYMENT_ACCEPTED';
  const terminalOrder = orderStatus === 'CANCELLED' || orderStatus === 'EXPIRED';
  const termsReady = Boolean(terms.data) && !terms.isFetching && !terms.isError;

  useEffect(() => {
    if (!open) return;
    const intent = readCheckoutIntent(user?.id);
    intentRef.current = intent && intent.productSlug === product.slug ? intent : null;
    setIntentOrderId(intentRef.current?.orderId ?? '');
    setIntentVersion((version) => version + 1);
    setStage('configuration');
    setDeviceQuantity(undefined);
    setDurationMonths(undefined);
    setAppliedQuote(null);
    setSelectedPlanId(
      resolvePurchasableOffer(product.plans, initialPlanId ?? intentRef.current?.planId)?.id ?? '',
    );
    setOrder(undefined);
    setAccepted(false);
    setError(null);
  }, [open, initialPlanId, product.plans, product.slug, user?.id]);

  // Resuming an order that the buyer already created must land on the step that
  // still needs their decision, without creating a second order.
  useEffect(() => {
    const intentOrderId = effectiveIntent?.orderId;
    const shouldResume = Boolean(requestedResumeId || intentOrderId);
    if (!open || !shouldResume || !resumedOrder.data || pending) return;
    if (resumedOrder.data.id !== resumableOrderId) return;
    if (intentOrderId && resumedOrder.data.id !== intentOrderId) return;
    if (order === resumedOrder.data) return;
    setOrder(resumedOrder.data);
    if (!order) {
      setSelectedPlanId(resumedOrder.data.planId);
      setDeviceQuantity(resumedOrder.data.maxActiveDevicesSnapshot);
      setDurationMonths(resumedOrder.data.durationMonthsSnapshot);
      setStage(
        resumedOrder.data.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE' ||
          resumedOrder.data.orderStatus === 'WAITING_PAYMENT'
          ? 'terms'
          : 'status',
      );
    } else if (
      !['WAITING_SERVICE_TERMS_ACCEPTANCE', 'WAITING_PAYMENT'].includes(
        resumedOrder.data.orderStatus,
      )
    ) {
      setStage('status');
    }
  }, [
    open,
    requestedResumeId,
    resumableOrderId,
    effectiveIntent?.orderId,
    order,
    resumedOrder.data,
    intentVersion,
    pending,
  ]);

  useEffect(() => {
    if (!order) return;
    setAccepted(
      order.orderStatus !== 'WAITING_SERVICE_TERMS_ACCEPTANCE' &&
        Boolean(order.serviceTermsAcceptedAt),
    );
  }, [order?.id, order?.orderStatus, order?.serviceTermsAcceptedAt]);

  /** Hủy liên kết đơn cũ khỏi phiên hiện tại để người mua chọn cấu hình và tạo đơn mới. */
  function startNewOrder() {
    clearCheckoutIntent(user?.id, order?.id);
    setIgnoredResumeOrderId(resumeOrderId);
    intentRef.current = null;
    setIntentOrderId('');
    setOrder(undefined);
    setAppliedQuote(null);
    setStage('configuration');
    setAccepted(false);
    setError(null);
  }

  function close() {
    // A created order is never destroyed by closing; the intent keeps it
    // resumable from Orders / the checkout fallback route.
    intentRef.current = null;
    onClose();
  }

  function selectOffer(planId: string) {
    setSelectedPlanId(planId);
    setDeviceQuantity(undefined);
    setDurationMonths(undefined);
    setAppliedQuote(null);
    setError(null);
  }

  /** Tái sử dụng đơn đã tạo nếu cấu hình không đổi, ngược lại gọi mutation tạo đơn mới và lưu checkout intent. */
  async function continueToTerms() {
    if (!selectedOffer || pending || actionInFlight.current || !validConfiguration) return;
    const sameConfiguration =
      (!order?.maxActiveDevicesSnapshot || order.maxActiveDevicesSnapshot === chosenDevices) &&
      (!order?.durationMonthsSnapshot || order.durationMonthsSnapshot === chosenMonths) &&
      (order?.promotionCode ?? null) === (appliedQuote?.code ?? null);
    if (order?.planId === selectedOffer.id && !conflict && sameConfiguration) {
      setStage(
        order.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE' ||
          order.orderStatus === 'WAITING_PAYMENT'
          ? 'terms'
          : 'status',
      );
      return;
    }
    setError(null);
    actionInFlight.current = true;
    try {
      // PAY-04 / PAY-12: the order is created only from this explicit action,
      // with an idempotency key owned by the mutation layer.
      const customized =
        chosenDevices !== selectedOffer.devices ||
        chosenMonths !== (selectedOffer.durationMonths ?? 1);
      const created = await mutations.create.mutateAsync({
        planId: selectedOffer.id,
        ...(customized
          ? { deviceQuantity: chosenDevices, durationMonths: chosenMonths as 1 | 2 | 3 | 6 | 12 }
          : {}),
        ...(appliedQuote ? { promotionCode: appliedQuote.code } : {}),
      });
      setIgnoredResumeOrderId(resumeOrderId);
      setOrder(created);
      setStage(
        created.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE' ||
          created.orderStatus === 'WAITING_PAYMENT'
          ? 'terms'
          : 'status',
      );
      intentRef.current = { orderId: created.id, planId: created.planId, productSlug: product.slug };
      setIntentOrderId(created.id);
      writeCheckoutIntent(user?.id, {
        orderId: created.id,
        planId: created.planId,
        productSlug: product.slug,
      });
      onOrderPrepared?.(created);
    } catch (cause) {
      setError(describeApiError(cause, 'Không thể chuẩn bị đơn hàng. Vui lòng thử lại.'));
    } finally {
      actionInFlight.current = false;
    }
  }

  /**
   * Chấp thuận điều khoản (nếu chưa), kiểm tra lại điều kiện retry thanh toán và chuyển sang bước trả tiền.
   * Phân nhánh giữa trang VietQR nội bộ hoặc submit form POST có chữ ký sang cổng SePay.
   */
  async function payThroughSePay() {
    if (
      !order ||
      !terms.data ||
      !termsReady ||
      pending ||
      actionInFlight.current ||
      (!needsConsent && !waitingPayment) ||
      paymentBlocked ||
      (needsConsent && conflict)
    )
      return;
    if (needsConsent && !accepted) {
      setError('Bạn cần đồng ý đúng phiên bản điều khoản của đơn hàng trước khi thanh toán.');
      consentRef.current?.scrollIntoView({
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
        block: 'center',
      });
      consentRef.current
        ?.querySelector<HTMLInputElement>('input[type="checkbox"]')
        ?.focus({ preventScroll: true });
      return;
    }
    setError(null);
    actionInFlight.current = true;
    setPreparingPayment(true);
    try {
      let payable = order;
      if (needsConsent) {
        payable = await mutations.acceptServiceTerms.mutateAsync({ order, terms: terms.data });
        setOrder(payable);
      }
      // Luôn kiểm tra lại retryDecision sát lúc thanh toán để đảm bảo không có phiên đang chờ đối soát.
      const decision = await retryDecision.refetch();
      if (decision.isError || (!decision.data?.allowed && !decision.data?.canResume)) {
        setError(
          'Phiên thanh toán cần được xác nhận hoặc đối soát. Nếu đã chuyển tiền, không thanh toán lại.',
        );
        return;
      }
      const session = await mutations.checkout.mutateAsync(payable.id);
      if (session.checkoutMethod === 'VIETQR' && session.vietQr) {
        void navigate(`/buyer/orders/${encodeURIComponent(payable.id)}/payment`, {
          state: { orderId: payable.id, payment: session },
        });
      } else {
        submitSignedCheckout(session);
      }
    } catch (cause) {
      setError(
        cause instanceof ApiRequestError && cause.status === 409
          ? 'Trạng thái đơn hoặc phiên thanh toán đã thay đổi. Hãy kiểm tra trạng thái đơn hàng trước khi tiếp tục.'
          : describeApiError(
              cause,
              'Không thể chuẩn bị thanh toán. Đơn hàng vẫn được giữ để bạn thử lại.',
            ),
      );
      void resumedOrder.refetch();
      void retryDecision.refetch();
    } finally {
      actionInFlight.current = false;
      setPreparingPayment(false);
    }
  }

  const singleOffer = product.plans.length === 1;
  const summary = orderSummaryOf(order, user);
  const currentStepIndex = stage === 'configuration' ? 0 : stage === 'terms' ? 1 : 2;

  const configurationFooter = (
    <div className="purchase-flow-modal__footer">
      <Button disabled={pending} onClick={close}>
        Đóng
      </Button>
      <Button
        disabled={
          !selectedOffer ||
          !validConfiguration ||
          pending ||
          Boolean(resumableOrderId && (resumedOrder.isPending || resumedOrder.isError))
        }
        loading={mutations.create.isPending}
        onClick={() => void continueToTerms()}
        type="primary"
      >
        Tiếp tục
      </Button>
    </div>
  );

  const termsFooter = (
    <div className="purchase-flow-modal__footer purchase-flow-modal__footer--terms">
      {summary ? (
        <div className="purchase-flow-modal__mobile-total">
          <span>Tổng thanh toán</span>
          <MoneyValue amount={formatVnd(summary.total)} strong />
        </div>
      ) : null}
      <Button
        type="text"
        icon={<ArrowLeftOutlined aria-hidden="true" />}
        disabled={pending}
        onClick={() => setStage('configuration')}
      >
        Chỉnh gói
      </Button>
      <div className="purchase-flow-modal__footer-end">
        {waitingPayment && order ? (
          <Button href={`/buyer/orders/${encodeURIComponent(order.id)}/payment`}>
            Mở trạng thái đơn hàng
          </Button>
        ) : null}
        <Button
          disabled={
            !order ||
            (!needsConsent && !waitingPayment) ||
            !termsReady ||
            pending ||
            paymentBlocked ||
            (waitingPayment && retryDecision.isFetching) ||
            (needsConsent && Boolean(conflict))
          }
          aria-label="Tiếp tục thanh toán"
          icon={<ArrowRightOutlined aria-hidden="true" />}
          iconPlacement="end"
          loading={preparingPayment}
          onClick={() => void payThroughSePay()}
          type="primary"
        >
          Tiếp tục thanh toán
        </Button>
      </div>
    </div>
  );

  const statusFooter = (
    <div className="purchase-flow-modal__footer">
      {terminalOrder ? (
        <Button disabled={pending} onClick={startNewOrder}>
          Chọn gói khác
        </Button>
      ) : null}
      <Button disabled={pending} onClick={close}>
        Đóng
      </Button>
      {order ? (
        <Button href={`/buyer/orders/${encodeURIComponent(order.id)}/payment`} type="primary">
          {paymentAccepted ? 'Theo dõi cấp bản quyền' : 'Mở trạng thái đơn hàng'}
        </Button>
      ) : null}
    </div>
  );

  return (
    <Modal
      centered
      className={`purchase-flow-modal purchase-flow-modal--${stage}`}
      closable={!pending}
      footer={
        stage === 'configuration'
          ? configurationFooter
          : stage === 'terms'
            ? termsFooter
            : statusFooter
      }
      mask={{ closable: !pending }}
      onCancel={() => {
        if (!pending) close();
      }}
      afterOpenChange={(visible) => {
        if (visible) stageTitleRef.current?.focus();
      }}
      modalRender={(node) => <ModalFocusBoundary>{node}</ModalFocusBoundary>}
      open={open}
      title={
        <div className="purchase-flow-modal__header">
          <h2 className="purchase-flow-modal__title heading-display" ref={stageTitleRef} tabIndex={-1}>
            {stage === 'configuration'
              ? `Mua ${product.name}`
              : stage === 'terms'
                ? `Xác nhận ${summary?.productName ?? product.name}`
                : 'Trạng thái đơn hàng'}
          </h2>
          <Steps
            size="small"
            responsive={false}
            current={currentStepIndex}
            className="purchase-flow-modal__steps"
            items={[
              { title: 'Chọn cấu hình' },
              { title: 'Điều khoản & Xác nhận' },
              { title: 'Thanh toán' },
            ]}
          />
        </div>
      }
      width={stage === 'terms' ? 1040 : 760}
      zIndex={1200}
    >
      <div aria-live="polite" className="purchase-flow-modal__content">
        {stage === 'configuration' ? (
          <div className="purchase-flow-modal__stack">
            {product.plans.length === 0 ? (
              <div className="purchase-flow-modal__block">
                <EmptyState
                  compact
                  title="Sản phẩm chưa có cấu hình được công bố"
                  description="Provider chưa công bố gói nào cho sản phẩm này. Vui lòng chọn sản phẩm khác."
                />
              </div>
            ) : null}

            {singleOffer ? (
              <section
                aria-label="Cấu hình gói"
                className="purchase-flow-modal__block purchase-flow-modal__offer-summary"
              >
                <h3>{product.plans[0]!.label}</h3>
                <KeyValueList
                  compact
                  items={[
                    { label: 'Số thiết bị', value: `${product.plans[0]!.devices} thiết bị` },
                    ...(product.plans[0]!.durationMonths
                      ? [{ label: 'Thời hạn', value: `${product.plans[0]!.durationMonths} tháng` }]
                      : []),
                    {
                      label: 'Giá',
                      value: <MoneyValue amount={formatVnd(product.plans[0]!.priceVnd)} strong />,
                    },
                  ]}
                />
              </section>
            ) : product.plans.length > 1 ? (
              <fieldset className="purchase-flow-modal__block purchase-flow-modal__offers">
                <legend>Chọn cấu hình</legend>
                <Radio.Group
                  aria-label="Cấu hình gói"
                  className="purchase-flow-modal__offer-group"
                  onChange={(event) => selectOffer(event.target.value as string)}
                  value={selectedPlanId || undefined}
                >
                  {product.plans.map((offer) => (
                    <Radio className="purchase-flow-modal__offer" key={offer.id} value={offer.id}>
                      <span className="purchase-flow-modal__offer-row">
                        <span className="purchase-flow-modal__offer-name">{offer.label}</span>
                        <span className="purchase-flow-modal__offer-details">
                          {offerDetails(offer)}
                        </span>
                      </span>
                    </Radio>
                  ))}
                </Radio.Group>
              </fieldset>
            ) : null}

            {selectedOffer?.entitlements ? (
              <div className="purchase-flow-modal__block purchase-flow-modal__entitlements-block">
                <OfferEntitlements offer={selectedOffer} />
              </div>
            ) : null}

            {selectedOffer ? (
              <section
                className="purchase-flow-modal__block purchase-flow-modal__customization"
                aria-label="Tùy chỉnh gói"
              >
                <h3>Tùy chỉnh gói của bạn</h3>
                <div className="purchase-flow-modal__custom-fields">
                  <label className="purchase-flow-modal__field">
                    <span>Số lượng thiết bị</span>
                    <input
                      type="number"
                      min={1}
                      max={2147483647}
                      step={1}
                      value={Number.isNaN(chosenDevices) ? '' : chosenDevices}
                      disabled={pending}
                      aria-invalid={!validConfiguration}
                      aria-describedby="purchase-pricing-help"
                      onChange={(event) => {
                        setDeviceQuantity(
                          event.target.value === '' ? NaN : Number(event.target.value),
                        );
                        setAppliedQuote(null);
                        setError(null);
                      }}
                    />
                  </label>
                  <label className="purchase-flow-modal__field">
                    <span>Thời hạn sử dụng</span>
                    <select
                      value={chosenMonths}
                      disabled={pending}
                      onChange={(event) => {
                        setDurationMonths(Number(event.target.value));
                        setAppliedQuote(null);
                        setError(null);
                      }}
                    >
                      {[1, 2, 3, 6, 12].map((months) => (
                        <option key={months} value={months}>
                          {months} tháng
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <p id="purchase-pricing-help" className="purchase-flow-modal__help">
                  Giá được quy đổi từ {formatVnd(selectedOffer.priceVnd)} / {selectedOffer.devices}{' '}
                  thiết bị / {selectedOffer.durationMonths ?? 1} tháng. Tổng tiền được làm tròn lên
                  đến đồng và xác nhận ở bước tiếp theo.
                </p>
                {!validConfiguration ? (
                  <p className="purchase-flow-modal__field-error" role="alert">
                    Nhập số thiết bị nguyên dương hợp lệ.
                  </p>
                ) : null}
              </section>
            ) : null}

            {selectedOffer ? (
              <div className="purchase-flow-modal__block">
                <PromotionCodeBox
                  planId={selectedOffer.id}
                  {...(chosenDevices !== selectedOffer.devices ||
                  chosenMonths !== (selectedOffer.durationMonths ?? 1)
                    ? { deviceQuantity: chosenDevices, durationMonths: chosenMonths }
                    : {})}
                  disabled={pending || !validConfiguration}
                  appliedQuote={appliedQuote}
                  onQuoteChange={setAppliedQuote}
                />
              </div>
            ) : null}

            {resumedOrder.isPending && resumableOrderId ? (
              <div className="purchase-flow-modal__loading">
                <Spin aria-label="Đang khôi phục đơn hàng" />
                <span>Đang khôi phục đơn hàng…</span>
              </div>
            ) : null}
            {resumedOrder.isError && resumableOrderId ? (
              <Alert
                showIcon
                action={<Button onClick={() => void resumedOrder.refetch()}>Thử lại</Button>}
                message="Không thể khôi phục đơn hàng trước đó"
                description="Đơn cũ của bạn vẫn được giữ. Hãy thử tải lại đơn trước khi tiếp tục để tránh tạo đơn trùng."
                type="warning"
              />
            ) : null}
            {!selectedOffer && product.plans.length > 1 ? (
              <p className="purchase-flow-modal__note">
                Chọn một cấu hình để xem giá cuối cùng từ Provider.
              </p>
            ) : null}
            <p className="purchase-flow-modal__note">
              Bạn sẽ đọc và đồng ý điều khoản của đúng đơn hàng này ở bước tiếp theo.
            </p>
          </div>
        ) : stage === 'terms' ? (
          <div className="purchase-flow-modal__stack">
            {paymentBlocked && !retryDecision.isPending ? (
              <Alert
                showIcon
                type="warning"
                title="Chưa thể tiếp tục thanh toán"
                description="Phiên trước đang chờ xác nhận hoặc cần đối soát. Nếu đã chuyển tiền, không thanh toán lại."
                action={
                  <Button
                    disabled={retryDecision.isFetching}
                    onClick={() => void retryDecision.refetch()}
                  >
                    Kiểm tra lại
                  </Button>
                }
              />
            ) : null}
            {conflict ? (
              <Alert
                showIcon
                action={<Button onClick={() => setStage('configuration')}>Chọn lại cấu hình</Button>}
                message="Cấu hình của đơn không còn khớp với gói đã công bố"
                description={conflict}
                type="warning"
              />
            ) : null}
            <div className="purchase-flow-modal__review">
              <div className="purchase-flow-modal__agreement">
                <ServiceTermsAcceptance
                  terms={terms}
                  accepted={accepted}
                  onAcceptedChange={(checked) => {
                    setAccepted(checked);
                    setError(null);
                  }}
                  alreadyAccepted={!needsConsent}
                  errorDescription="Đơn hàng đã được tạo và vẫn được giữ. Thử lại sẽ tải điều khoản của chính đơn này, không tạo đơn mới."
                  consentRef={consentRef}
                />
                {error ? <Alert showIcon title={error} role="alert" type="error" /> : null}
                {terms.data ? (
                  <p className="purchase-flow-modal__handoff">
                    <LockOutlined aria-hidden="true" /> Thanh toán được thực hiện trên SePay.
                  </p>
                ) : null}
              </div>
              {summary ? <OrderSummary order={summary} sticky /> : null}
            </div>
          </div>
        ) : order ? (
          <div className="purchase-flow-modal__stack">
            {paymentAccepted ? (
              <Alert
                showIcon
                type="info"
                title="Đơn hàng này đã được thanh toán"
                description="Hệ thống đang cập nhật trạng thái cấp bản quyền. Việc quay lại từ cổng thanh toán không thay thế xác nhận từ backend và blockchain."
              />
            ) : terminalOrder ? (
              <Alert
                showIcon
                type="warning"
                title={orderStatus === 'CANCELLED' ? 'Đơn hàng đã hủy' : 'Đơn hàng đã hết hạn'}
                description="Đơn này không thể thanh toán. Bạn có thể chọn lại gói để bắt đầu đơn hàng mới."
              />
            ) : (
              <Alert
                showIcon
                type="info"
                title="Trạng thái đơn hàng chưa hỗ trợ tiếp tục trong quy trình mua."
                description="Mở trang trạng thái để xem hướng xử lý an toàn."
              />
            )}
            {summary ? <OrderSummary order={summary} /> : null}
          </div>
        ) : null}

        {error && stage !== 'terms' ? (
          <Alert showIcon title={error} role="alert" type="error" />
        ) : null}
      </div>
    </Modal>
  );
}

function OfferEntitlements({ offer }: { readonly offer: DevicePlan }) {
  return <OrderEntitlements entitlements={offer.entitlements} />;
}

/** Chuyển đổi dữ liệu `OrderDetail` (snapshot lúc tạo đơn) sang cấu trúc hiển thị cho `OrderSummary`. */
function orderSummaryOf(
  order: OrderDetail | undefined,
  buyer: { displayName: string; email: string } | null,
) {
  if (!order) return null;
  return {
    total: order.priceVndSnapshot,
    ...(order.listPriceVnd !== undefined ? { listPriceVnd: order.listPriceVnd } : {}),
    ...(order.discountVnd !== undefined ? { discountVnd: order.discountVnd } : {}),
    ...(order.promotionCode !== undefined ? { promotionCode: order.promotionCode } : {}),
    orderStatus: order.orderStatus,
    orderType: order.orderType,
    providerName: order.providerNameSnapshot,
    buyerName: order.purchaseSnapshot?.buyerName ?? buyer?.displayName ?? '—',
    buyerEmail: order.purchaseSnapshot?.buyerEmail ?? buyer?.email ?? '—',
    createdAt: order.createdAt,
    paymentDueAt: order.paymentDueAt,
    pricing: order.purchaseSnapshot ?? null,
    productName: order.productNameSnapshot,
    planName: order.planNameSnapshot,
    billingCycle: order.billingCycleSnapshot,
    durationMonths: order.durationMonthsSnapshot,
    maxActiveDevices: order.maxActiveDevicesSnapshot,
    entitlements: order.entitlementsSnapshot,
    orderNumber: order.orderNumber,
  };
}
