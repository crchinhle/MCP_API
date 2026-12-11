// Điều phối đơn mua, gia hạn, checkout và tiếp nhận kết quả từ gateway thanh toán.
import { randomBytes, randomUUID } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { keccak256, stringToHex, type Hex } from 'viem';

import type { ActivationEnvelopePort } from '../../blockchain/application/ports/activation-envelope.port.js';
import type { ActivationEnvelopeRecoveryService } from '../../blockchain/application/activation-envelope-recovery.service.js';
import { postgresErrorCode } from '../../../platform/observability/error-diagnostics.js';
import {
  activationCommitment,
  canonicalizeEntitlements,
} from '../../../platform/crypto/license-crypto.js';
import { PromotionError } from '../../promotions/domain/promotion-pricing.js';
import type { QuotePromotionDto } from '../../promotions/presentation/promotions.dto.js';
import type { AuthPrincipal } from '../../identity-access/identity.types.js';
import type { AcceptServiceTermsDto, CreateOrderDto, ReviewPaymentDto } from '../presentation/commerce.dto.js';
import type { PaymentGatewayPort, VerifiedPaymentEvent } from './ports/payment-gateway.port.js';
import { isVietQrReference, type SePayVietQrGateway } from '../infrastructure/sepay-viet-qr.gateway.js';
import { ServiceTermsContent } from '../../../platform/terms/service-terms-content.js';
import type { Pagination } from '../../../platform/http/cursor-pagination.js';
import { renewalExpiry } from '../domain/renewal-policy.js';
import {
  CommerceRepository,
  type ChainConfiguration,
  type IssuanceMaterial,
} from '../infrastructure/commerce.repository.js';

const ACTIVATION_ENVELOPE_TTL = 86_400;

/** Áp dụng quyền nghiệp vụ và kết nối các luồng mua hàng với kho dữ liệu và gateway. */
@Injectable()
export class CommerceService {
  constructor(
    private readonly repository: CommerceRepository,
    private readonly payment: PaymentGatewayPort,
    private readonly envelopes: ActivationEnvelopePort,
    private readonly envelopeRecovery: ActivationEnvelopeRecoveryService,
    private readonly chain: ChainConfiguration,
    private readonly serviceTerms = new ServiceTermsContent(),
    private readonly vietQr?: SePayVietQrGateway,
  ) {}

  /** Kiểm tra quyền mua và idempotency key trước khi lưu đơn. */
  async createOrder(
    actor: AuthPrincipal,
    idempotencyKey: string | undefined,
    _licenseKey: string | undefined,
    dto: CreateOrderDto,
  ) {
    this.requireCustomer(actor);
    this.validateRenewalSelection(dto);
    if (
      !idempotencyKey ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)
    ) {
      throw new BadRequestException({
        code: 'INVALID_IDEMPOTENCY_KEY',
        message: 'Idempotency-Key must be a UUIDv4.',
      });
    }
    try {
      return await this.repository.createOrder(
        actor.sub,
        idempotencyKey,
        dto.planId,
        dto.targetLicenseId,
        await this.serviceTerms.loadServiceTermsArtifact(),
        this.chain,
        { deviceQuantity: dto.deviceQuantity, durationMonths: dto.durationMonths },
        dto.promotionCode,
      );
    } catch (error) {
      this.translate(error);
      throw error;
    }
  }

  /** Tính báo giá khuyến mãi từ lựa chọn mua của khách hàng. */
  async quotePromotion(actor: AuthPrincipal, dto: QuotePromotionDto) {
    this.requireCustomer(actor);
    this.validateRenewalSelection(dto);
    try {
      return await this.repository.quotePromotion(actor.sub, dto.planId, dto.code, dto.targetLicenseId, {
        deviceQuantity: dto.deviceQuantity, durationMonths: dto.durationMonths,
      });
    } catch (error) {
      this.translate(error);
      throw error;
    }
  }

  private validateRenewalSelection(dto: Pick<CreateOrderDto, 'targetLicenseId' | 'deviceQuantity' | 'durationMonths'>) {
    if (dto.targetLicenseId && (dto.deviceQuantity !== undefined || dto.durationMonths !== undefined)) {
      throw new BadRequestException({ code: 'RENEWAL_CONFIGURATION_FIXED', message: 'Gia hạn giữ nguyên cấu hình bản quyền đã mua.' });
    }
  }

  /** Đọc danh sách đơn thuộc khách hàng đang xác thực. */
  async listOrders(actor: AuthPrincipal, pagination: Pagination) {
    this.requireCustomer(actor);
    await this.repository.cancelOverdueOrders(actor.sub);
    return this.repository.listCustomerOrders(actor.sub, pagination);
  }

  /** Trả phương án gia hạn dựa trên license và gói còn áp dụng. */
  async renewalPreview(actor: AuthPrincipal, licenseId: string) {
    this.requireCustomer(actor);
    const offer = await this.repository.findRenewalOffer(actor.sub, licenseId);
    if (!offer) this.notFound();
    const pendingOrder = await this.repository.findPendingRenewal(actor.sub, licenseId);
    const canRenew = ['ACTIVE', 'EXPIRED', 'SUSPENDED'].includes(offer.status)
      && offer.planPublished && offer.productPublished;
    const months = pendingOrder?.durationMonthsSnapshot ?? offer.durationMonths;
    return {
      licenseId, planId: offer.planId, planName: pendingOrder?.planNameSnapshot ?? offer.planName,
      productName: offer.productName, currentExpiresAt: offer.expiresAt,
      durationMonths: months, priceVnd: pendingOrder?.priceVndSnapshot ?? offer.priceVnd,
      estimatedExpiresAt: pendingOrder?.renewalExpiresAt ?? renewalExpiry(offer.expiresAt, new Date(), months),
      canRenew, pendingOrder: pendingOrder ?? null,
    };
  }

  /** Đọc chi tiết đơn trong phạm vi người sở hữu. */
  async findOrder(actor: AuthPrincipal, id: string) {
    this.requireCustomer(actor);
    await this.repository.cancelOverdueOrders(actor.sub);
    const order = await this.repository.findOrder(actor.sub, id);
    if (!order) this.notFound();
    return order;
  }

  /** Yêu cầu kho dữ liệu hủy các đơn đã quá thời hạn. */
  cancelOverdueOrders() {
    return this.repository.cancelOverdueOrders();
  }

  /** Trả điều khoản dịch vụ áp dụng cho đơn. */
  async getServiceTerms(actor: AuthPrincipal, id: string) {
    this.requireCustomer(actor);
    const order = await this.repository.findOrder(actor.sub, id);
    if (!order) this.notFound();
    // Serve the immutable snapshot taken when the Order was created, never the
    // currently published platform document, so acceptance stays well-defined.
    if (
      order.serviceTermsContentSnapshot === null ||
      order.serviceTermsHashSnapshot === null ||
      order.serviceTermsVersionSnapshot === null
    ) {
      throw new ConflictException({
        code: 'ORDER_TERMS_SNAPSHOT_MISSING',
        message: 'The Service Terms snapshot for this order is unavailable.',
      });
    }
    return {
      content: order.serviceTermsContentSnapshot,
      hash: order.serviceTermsHashSnapshot,
      version: order.serviceTermsVersionSnapshot,
    };
  }

  /** Ghi việc chấp nhận phiên bản điều khoản dùng cho checkout. */
  async acceptServiceTerms(actor: AuthPrincipal, id: string, dto: AcceptServiceTermsDto) {
    this.requireCustomer(actor);
    if (dto.accepted !== true) throw new BadRequestException('Service Terms must be accepted explicitly.');
    try {
      // Compare against the Order's own snapshot rather than the newest platform
      // content, so a concurrent content update cannot silently re-consent a buyer.
      return await this.repository.acceptServiceTerms(actor.sub, id, dto);
    } catch (error) {
      this.translate(error);
      throw error;
    }
  }

  /** Đánh giá khả năng mở lại hoặc tạo lượt thanh toán của đơn. */
  async paymentRetryDecision(actor: AuthPrincipal, id: string) {
    this.requireCustomer(actor);
    try {
      return await this.repository.paymentRetryDecision(actor.sub, id);
    } catch (error) {
      this.translate(error);
      throw error;
    }
  }

  /** Hủy đơn nếu quyền sở hữu và trạng thái cho phép. */
  async cancelOrder(actor: AuthPrincipal, id: string) {
    this.requireCustomer(actor);
    try {
      return await this.repository.cancelOrder(actor.sub, id);
    } catch (error) {
      if (postgresErrorCode(error) === '55P03') {
        throw new ServiceUnavailableException({ code: 'ORDER_CANCELLATION_BUSY' }, { cause: error });
      }
      this.translate(error);
      throw error;
    }
  }

  /** Chuẩn bị lượt thanh toán rồi gọi gateway để tạo phiên tương ứng. */
  async checkout(actor: AuthPrincipal, id: string, webCheckout = false) {
    this.requireCustomer(actor);
    let preparation;
    try {
      preparation = await this.repository.prepareCheckout(actor.sub, id, this.chain,
        webCheckout ? this.vietQr?.reference() : undefined);
    } catch (error) {
      this.translate(error);
      throw error;
    }
    try {
      const input = {
        amountVnd: preparation.amountVnd,
        attemptId: preparation.attemptId,
        checkoutReference: preparation.checkoutReference,
        orderId: preparation.orderId,
      };
      const qrAttempt = isVietQrReference(preparation.checkoutReference);
      if (qrAttempt && (!webCheckout || !this.vietQr?.supports(preparation.checkoutReference))) {
        throw new ConflictException({ code: 'VIETQR_CHECKOUT_REQUIRES_WEB' });
      }
      const checkout = qrAttempt ? this.vietQr!.createCheckout(input, actor.sub) : await this.payment.createCheckout(input);
      if (checkout.checkoutReference !== preparation.checkoutReference) {
        throw new Error('PAYMENT_CHECKOUT_REFERENCE_MISMATCH');
      }
      return {
        ...checkout,
        amountVnd: preparation.amountVnd,
        attemptId: preparation.attemptId,
        expiresAt: preparation.expiresAt.toISOString(),
        expiresWithOrder: preparation.expiresAt.getTime() === preparation.paymentDueAt.getTime(),
      };
    } catch (error) {
      if (!preparation.existing) {
        await this.repository.failCheckout(preparation.attemptId);
      }
      throw error;
    }
  }

  /** Kích hoạt mô phỏng khi lượt thanh toán đủ điều kiện sandbox. */
  async simulatePayment(actor: AuthPrincipal, orderId: string, attemptId: string) {
    this.requireCustomer(actor);
    if (!this.vietQr?.canSimulate(actor.sub)) this.notFound();
    const attempt = await this.repository.findActivePaymentAttempt(actor.sub, orderId, attemptId);
    if (!attempt || !this.vietQr.supports(attempt.checkoutReference) ||
      !this.vietQr.canSimulate(actor.sub, attempt.amountVnd)) this.notFound();
    try {
      await this.vietQr.simulate(attempt, attempt.expiresAt);
    } catch {
      throw new ServiceUnavailableException({ code: 'PAYMENT_SIMULATION_UNAVAILABLE' });
    }
  }

  /** Chuyển thông báo ngân hàng vào luồng xác thực và ghi nhận thanh toán. */
  async ingestBankWebhook(payload: unknown, signature?: string) {
    if (!this.vietQr) this.notFound();
    await this.ingestIpn(payload, signature, true);
    return { success: true };
  }

  /** Xác thực sự kiện qua gateway trước khi chuyển cho repository. */
  async ingestIpn(payload: unknown, signature?: string, bankWebhook = false) {
    let event;
    try {
      const input = {
        payload,
        ...(signature === undefined ? {} : { signature }),
      };
      event = bankWebhook ? this.vietQr!.verifyIpn(input) : await this.payment.verifyIpn(input);
      if (!bankWebhook && isVietQrReference(event.providerReference)) throw new Error('INVALID_PAYMENT_PAYLOAD');
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === 'INVALID_PAYMENT_SIGNATURE'
      ) {
        throw new UnauthorizedException({
          code: 'INVALID_PAYMENT_SIGNATURE',
          message: 'Payment signature is invalid.',
        });
      }
      throw new BadRequestException({
        code: 'INVALID_PAYMENT_PAYLOAD',
        message: 'Payment payload is invalid.',
      });
    }

    return this.fulfillPayment(event, payload);
  }

  // Operator-only recovery of already-authenticated, durable sandbox evidence.
  // This is deliberately not exposed through the unauthenticated IPN endpoint.
  /** Đối soát giao dịch sandbox dựa trên bằng chứng gắn với lượt thanh toán. */
  async reconcileSandboxPayment(actor: AuthPrincipal, id: string, reason: string) {
    if (actor.role !== 'SYSTEM_ADMIN') this.forbidden();
    if (this.payment.sandboxReceiptTiming !== true) {
      throw new ConflictException('SANDBOX_RECEIPT_TIMING_NOT_ENABLED');
    }
    if (!reason.trim() || reason.length > 1000) throw new BadRequestException('A reconciliation reason is required.');
    const evidence = await this.repository.findSandboxPaymentEvidence(id);
    if (!evidence) throw new NotFoundException('SANDBOX_PAYMENT_EVIDENCE_NOT_FOUND');
    return this.fulfillPayment({ ...evidence.event, timingBasis: 'SANDBOX_RECEIPT' }, evidence.payload, { transactionId: id, actor, reason: reason.trim() });
  }

  private async fulfillPayment(event: VerifiedPaymentEvent, payload: unknown,
    reconciliation?: { transactionId: string; actor: AuthPrincipal; reason: string; manual?: ReviewPaymentDto }) {
    const activation = this.newActivation(1);
    const result = await this.repository.ingestPayment(
      event,
      payload,
      activation.material,
      this.chain,
      reconciliation,
      activation.secret,
    );
    if (
      result.classification === 'MATCHED' &&
      result.activationRequired &&
      result.commandId &&
      result.licenseId
    ) {
      try {
        await this.envelopes.prepare(
          {
            commandId: result.commandId,
            commitment: activation.material.activationCommitment,
            keyVersion: 1,
            licenseId: result.licenseId,
            secret: activation.secret,
          },
          ACTIVATION_ENVELOPE_TTL,
        );
      } catch {
        await this.envelopeRecovery.recoverById(
          result.commandId,
          result.licenseId,
        );
      }
    }
    return result;
  }

  /** Phân trang lịch sử thanh toán của khách hàng. */
  listPaymentHistory(actor: AuthPrincipal, pagination: Pagination, orderId?: string) {
    this.requirePaymentEvidenceRole(actor);
    return this.repository.listPaymentHistory(actor, pagination, orderId);
  }

  /** Đọc biên nhận thuộc quyền truy cập của khách hàng. */
  async getPaymentReceipt(actor: AuthPrincipal, id: string) {
    this.requirePaymentEvidenceRole(actor);
    const receipt = await this.repository.getPaymentReceipt(actor, id);
    if (!receipt) {
      throw new NotFoundException({
        code: 'PAYMENT_RECEIPT_NOT_FOUND',
        message: 'Payment receipt was not found.',
      });
    }
    return receipt;
  }

  /** Đọc danh sách giao dịch cần xử lý theo quyền vận hành. */
  async listPaymentReview(actor: AuthPrincipal, pagination: Pagination) {
    this.requireReviewRole(actor);
    // Resolved/closed outcomes are evidence too; they stay visible so the queue
    // does not keep showing already-decided anomalies as open work.
    return this.repository.listPaymentReview(pagination);
  }

  /** Ghi kết quả xử lý và lý do cho giao dịch cần rà soát. */
  async reviewPayment(actor: AuthPrincipal, id: string, input: ReviewPaymentDto) {
    this.requireReviewRole(actor);
    if (!input || !['NO_ACTION','REFUND_CONFIRMED','REMATCHED','ACCEPT_AND_FULFILL'].includes(input.resolution) ||
      !input.reason?.trim() || input.reason.trim().length<3 || input.reason.length>1000 ||
      (input.resolution==='REFUND_CONFIRMED' && (!input.refundReference?.trim() || input.refundReference.length>200))) {
      throw new BadRequestException({ code:'PAYMENT_REVIEW_INVALID_RESOLUTION' });
    }
    try {
      if (['REMATCHED','ACCEPT_AND_FULFILL'].includes(input.resolution)) {
        if (!input.orderId || !input.paymentAttemptId) throw new BadRequestException({ code:'PAYMENT_REVIEW_TARGET_REQUIRED' });
        const evidence=await this.repository.paymentReviewEvidence(id,input.paymentAttemptId);
        if (evidence.row.selected_order_id!==input.orderId || (evidence.row.classification==='AMOUNT_MISMATCH' && input.resolution!=='REMATCHED')) {
          throw new ConflictException({ code:'PAYMENT_REVIEW_INVALID_RESOLUTION' });
        }
        if (evidence.row.review_status==='OPEN') {
          await this.fulfillPayment(evidence.event,evidence.payload,{ transactionId:id,actor,reason:input.reason.trim(),manual:input });
        } else if (evidence.row.review_resolution!==input.resolution || evidence.row.order_id!==input.orderId || evidence.row.payment_attempt_id!==input.paymentAttemptId || evidence.row.review_reason!==input.reason.trim()) {
          throw new ConflictException({ code:'PAYMENT_REVIEW_ALREADY_CLOSED' });
        }
        return await this.repository.getPaymentReview(id);
      }
      return await this.repository.reviewPayment(actor,id,{...input,reason:input.reason.trim()});
    } catch (error) {
      if (error instanceof Error && /^(PAYMENT_REVIEW_|SANDBOX_PAYMENT_)/.test(error.message)) throw new ConflictException({code:error.message});
      this.translate(error); throw error;
    }
  }

  private newActivation(
    keyVersion: number,
    commandId: string = randomUUID(),
    licenseId: string = randomUUID(),
  ): { material: IssuanceMaterial; secret: Hex } {
    const secret: Hex = `0x${randomBytes(32).toString('hex')}`;
    const commitment = activationCommitment(secret);
    const payload = {
      activationCommitment: commitment,
      commandId,
      keyVersion,
      licenseId,
      protocolVersion: 1,
    };
    const payloadHash = keccak256(
      stringToHex(canonicalizeEntitlements(payload)),
    );
    return {
      material: {
        activationCommitment: commitment,
        commandId,
        licenseId,
        payload,
        payloadHash,
      },
      secret,
    };
  }

  private notFound(): never {
    throw new NotFoundException({
      code: 'ORDER_NOT_FOUND',
      message: 'Order was not found.',
    });
  }

  private requirePaymentEvidenceRole(actor: AuthPrincipal): void {
    if (!['CUSTOMER', 'PROVIDER_ADMIN', 'SYSTEM_ADMIN', 'SUPPORT_STAFF'].includes(actor.role)) {
      this.forbidden();
    }
  }

  private requireReviewRole(actor: AuthPrincipal): void {
    if (actor.role !== 'SYSTEM_ADMIN') {
      this.forbidden();
    }
  }

  private requireCustomer(actor: AuthPrincipal): void {
    if (actor.role !== 'CUSTOMER') this.forbidden();
  }

  private forbidden(): never {
    throw new ForbiddenException({
      code: 'FORBIDDEN',
      message: 'Payment evidence access is not allowed for this role.',
    });
  }

  private translate(error: unknown): void {
    if (error instanceof PromotionError) {
      throw new UnprocessableEntityException({ code: error.code, message: error.message });
    }
    const code = error instanceof Error ? error.message : '';
    if (code === 'INVALID_PURCHASE_CONFIGURATION' || code === 'PURCHASE_PRICE_OUT_OF_RANGE') throw new BadRequestException({ code, message: 'Số thiết bị, thời hạn hoặc tổng tiền không hợp lệ.' });
    if (code==='PROVIDER_INTEGRATION_NOT_READY') throw new ConflictException({code,message:'Nhà cung cấp chưa sẵn sàng tiếp nhận bản quyền. Vui lòng thử lại sau.'});
    if (code === 'PROVIDER_NAMESPACE_CAPABILITY_NOT_CONFIGURED') throw new ServiceUnavailableException({ code, message: 'Nhà cung cấp chưa được bật tính năng phát hành giấy phép. Vui lòng thử lại sau hoặc liên hệ quản trị hệ thống.' });
    if (
      code === 'PLAN_NOT_FOUND' ||
      code === 'RENEWAL_LICENSE_NOT_FOUND' ||
      code === 'ORDER_NOT_FOUND' ||
      code === 'PAYMENT_REVIEW_NOT_FOUND'
    ) {
      this.notFound();
    }
    if (code === 'IDEMPOTENCY_CONFLICT') {
      throw new ConflictException({
        code,
        message: 'Idempotency key was already used with another request.',
      });
    }
    if (code === 'PROMOTION_RENEWAL_PENDING') {
      throw new ConflictException({ code, message: 'Đơn gia hạn đang chờ xử lý dùng mã khuyến mãi khác.' });
    }
    if (
      code === 'ORDER_TERMS_MISMATCH' ||
      code === 'ORDER_TERMS_SNAPSHOT_CHANGED' ||
      code === 'ORDER_NOT_CANCELLABLE' ||
      code === 'ORDER_NOT_WAITING_PAYMENT' ||
      code === 'ORDER_PAYMENT_EXPIRED' ||
      code === 'PAYMENT_REQUIRES_REVIEW' ||
      code === 'PAYMENT_ATTEMPT_NOT_RETRYABLE'
    ) {
      throw new ConflictException({
        code,
        message: 'Order state does not allow this operation.',
      });
    }
  }
}
