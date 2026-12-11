// Định nghĩa dữ liệu HTTP cho đơn hàng, checkout và kết quả thanh toán.
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, Min, MaxLength, MinLength, ValidateIf } from 'class-validator';

/** Ràng buộc lựa chọn mua hoặc gia hạn gửi lúc tạo đơn. */
export class CreateOrderDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 2147483647, type: Number })
  @ValidateIf((value: CreateOrderDto) => value.deviceQuantity !== undefined)
  @IsInt() @Min(1) @Max(2147483647)
  deviceQuantity?: number;

  @ApiPropertyOptional({ enum: [1, 2, 3, 6, 12], type: Number })
  @ValidateIf((value: CreateOrderDto) => value.durationMonths !== undefined)
  @IsIn([1, 2, 3, 6, 12])
  durationMonths?: number;

  // Catalog IDs already persisted by the demo seed are PostgreSQL UUIDs,
  // but may not carry RFC version/variant bits. Validate their full syntax;
  // the repository still requires an existing published plan/product.
  @ApiProperty({ pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' })
  @IsString()
  @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, { message: 'planId must be a canonical PostgreSQL UUID' })
  planId!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  targetLicenseId?: string;

  @ApiPropertyOptional({ maxLength: 32 })
  @ValidateIf((value: CreateOrderDto) => value.promotionCode !== undefined)
  @IsString()
  promotionCode?: string;
}

/** Nhận thông tin chấp thuận điều khoản gắn với đơn. */
export class AcceptServiceTermsDto {
  @ApiProperty({ enum: [true] })
  @IsIn([true])
  accepted!: true;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  version!: string;

  @ApiProperty({ pattern: '^[0-9a-f]{64}$' })
  @IsString()
  @Matches(/^[0-9a-f]{64}$/i)
  hash!: string;
}

/** Ràng buộc quyết định và lý do rà soát giao dịch. */
export class ReviewPaymentDto {
  @ApiProperty({ enum: ['NO_ACTION', 'REFUND_CONFIRMED', 'REMATCHED', 'ACCEPT_AND_FULFILL'] })
  @IsIn(['NO_ACTION', 'REFUND_CONFIRMED', 'REMATCHED', 'ACCEPT_AND_FULFILL'])
  resolution!: 'NO_ACTION' | 'REFUND_CONFIRMED' | 'REMATCHED' | 'ACCEPT_AND_FULFILL';
  @ApiPropertyOptional({ maxLength: 200 })
  @ValidateIf((value: ReviewPaymentDto) => value.resolution === 'REFUND_CONFIRMED' || value.refundReference !== undefined)
  @IsString() @MinLength(3) @MaxLength(200) refundReference?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @ValidateIf((value: ReviewPaymentDto) => ['REMATCHED','ACCEPT_AND_FULFILL'].includes(value.resolution) || value.orderId !== undefined)
  @IsUUID() orderId?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @ValidateIf((value: ReviewPaymentDto) => ['REMATCHED','ACCEPT_AND_FULFILL'].includes(value.resolution) || value.paymentAttemptId !== undefined)
  @IsUUID() paymentAttemptId?: string;

  @ApiProperty()
  @IsString()
  @MinLength(3)
  @MaxLength(1_000)
  reason!: string;
}

const ORDER_STATUSES = [
  'WAITING_SERVICE_TERMS_ACCEPTANCE',
  'WAITING_PAYMENT',
  'PAYMENT_ACCEPTED',
  'CANCELLED',
  'EXPIRED',
] as const;
const PAYMENT_CLASSIFICATIONS = [
  'MATCHED',
  'DUPLICATE',
  'UNMATCHED',
  'AMOUNT_MISMATCH',
  'INVALID',
] as const;

/** Mô tả dữ liệu giá mua đã chốt cho đơn. */
export class PurchaseSnapshotDto {
  @ApiProperty() buyerName!: string;
  @ApiProperty() buyerEmail!: string;
  @ApiProperty() basePriceVnd!: number;
  @ApiProperty() baseDeviceQuantity!: number;
  @ApiProperty() baseDurationMonths!: number;
  @ApiProperty({ type: Number, nullable: true }) requestedDeviceQuantity!: number | null;
  @ApiProperty({ type: Number, nullable: true }) requestedDurationMonths!: number | null;
}

/** Biểu diễn chi tiết đơn cùng trạng thái và thông tin mua. */
export class OrderDto {
  @ApiPropertyOptional({ type: PurchaseSnapshotDto, nullable: true })
  purchaseSnapshot?: PurchaseSnapshotDto | null;
  @ApiPropertyOptional({ nullable: true, type: String, description: 'Latest RENEW_LICENSE command status for this exact order, not the original issuance.' })
  renewalStatus?: string | null;
  @ApiPropertyOptional({ format: 'date-time', nullable: true, type: String, description: 'Target expiry of this renewal; effective only after canonical chain confirmation.' })
  renewalExpiresAt?: string | null;
  @ApiProperty() billingCycleSnapshot!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ format: 'uuid' }) customerUserId!: string;
  @ApiProperty() durationMonthsSnapshot!: number;
  @ApiProperty({ type: Object }) entitlementsSnapshot!: Record<string, unknown>;
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiPropertyOptional({ format: 'uuid', nullable: true, type: String })
  licenseId!: string | null;
  @ApiProperty() maxActiveDevicesSnapshot!: number;
  @ApiProperty() orderNumber!: string;
  @ApiProperty({ enum: ORDER_STATUSES }) orderStatus!: (typeof ORDER_STATUSES)[number];
  @ApiProperty({ enum: ['NEW_PURCHASE', 'RENEWAL'] })
  orderType!: 'NEW_PURCHASE' | 'RENEWAL';
  @ApiProperty({ format: 'date-time' }) paymentDueAt!: string;
  @ApiProperty({ pattern: '^0x[0-9a-fA-F]{64}$' }) planCommitmentSnapshot!: string;
  @ApiProperty({ format: 'uuid' }) planId!: string;
  @ApiProperty() planNameSnapshot!: string;
  @ApiProperty() planVersionSnapshot!: number;
  @ApiProperty() priceVndSnapshot!: number;
  @ApiProperty() listPriceVnd!: number;
  @ApiProperty() discountVnd!: number;
  @ApiProperty({ type: String, nullable: true }) promotionCode!: string | null;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() productNameSnapshot!: string;
  @ApiProperty() providerNameSnapshot!: string;
  @ApiProperty({ format: 'uuid' }) providerUserId!: string;
  @ApiPropertyOptional({ nullable: true, type: String })
  publicLicenseId!: string | null;
  @ApiPropertyOptional({ format: 'uuid', nullable: true, type: String })
  targetLicenseId!: string | null;
  @ApiPropertyOptional({ format: 'date-time', nullable: true, type: String })
  serviceTermsAcceptedAt!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  serviceTermsVersionSnapshot!: string | null;
  @ApiPropertyOptional({ pattern: '^[0-9a-f]{64}$', nullable: true, type: String })
  serviceTermsHashSnapshot!: string | null;
}

/** Biểu diễn điều khoản dịch vụ cần hiển thị cho khách. */
export class OrderTermsDto {
  @ApiProperty() content!: string;
  @ApiProperty() version!: string;
  @ApiProperty({ pattern: '^[0-9a-f]{64}$' }) hash!: string;
}

/** Biểu diễn đề xuất gia hạn trước khi tạo đơn. */
export class RenewalPreviewDto {
  @ApiProperty({ format: 'uuid' }) licenseId!: string;
  @ApiProperty({ format: 'uuid' }) planId!: string;
  @ApiProperty() planName!: string;
  @ApiProperty() productName!: string;
  @ApiProperty() durationMonths!: number;
  @ApiProperty() priceVnd!: number;
  @ApiProperty({ format: 'date-time' }) currentExpiresAt!: string;
  @ApiProperty({ format: 'date-time', description: 'Estimate only; final expiry uses verified payment time.' }) estimatedExpiresAt!: string;
  @ApiProperty() canRenew!: boolean;
  @ApiProperty({ type: OrderDto, nullable: true }) pendingOrder!: OrderDto | null;
}

/** Biểu diễn quyết định tiếp tục hoặc tạo lượt thanh toán mới. */
export class PaymentRetryDecisionDto {
  @ApiProperty({ enum: ['WAIT', 'VIEW_LICENSE', 'CONTACT_SUPPORT', 'CREATE_NEW_ORDER'] })
  customerNextAction!: 'WAIT' | 'VIEW_LICENSE' | 'CONTACT_SUPPORT' | 'CREATE_NEW_ORDER';
  @ApiProperty() allowed!: boolean;
  @ApiProperty({ description: 'The existing live checkout can be resumed without creating another attempt.' }) canResume!: boolean;
  @ApiProperty({ enum: ['READY', 'ATTEMPT_PENDING', 'PAYMENT_REVIEW', 'ORDER_NOT_PAYABLE'] })
  reason!: 'READY' | 'ATTEMPT_PENDING' | 'PAYMENT_REVIEW' | 'ORDER_NOT_PAYABLE';
}

/** Mô tả dữ liệu QR và nội dung chuyển khoản để khách thanh toán. */
export class VietQrCheckoutDto {
  @ApiProperty({ enum: ['sandbox', 'production'] }) mode!: 'sandbox' | 'production';
  @ApiProperty() canSimulate!: boolean;
  @ApiPropertyOptional({ format: 'uri' }) imageUrl?: string;
  @ApiPropertyOptional() bank?: string;
  @ApiPropertyOptional() accountNumber?: string;
}

/** Mô tả phiên checkout và dữ liệu cần cho từng hình thức thanh toán. */
export class CheckoutSessionDto {
  @ApiProperty() amountVnd!: number;
  @ApiProperty({ format: 'uuid' }) attemptId!: string;
  @ApiProperty({ additionalProperties: { type: 'string' }, type: 'object' })
  checkoutFields!: Record<string, string>;
  @ApiProperty({ enum: ['POST', 'VIETQR'] }) checkoutMethod!: 'POST' | 'VIETQR';
  @ApiProperty() checkoutReference!: string;
  @ApiProperty({ format: 'uri' }) checkoutUrl!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @ApiProperty() expiresWithOrder!: boolean;
  @ApiPropertyOptional({ type: VietQrCheckoutDto }) vietQr?: VietQrCheckoutDto;
}

/** Mô tả kết quả xử lý thông báo thanh toán. */
export class PaymentIngestResultDto {
  @ApiPropertyOptional() activationRequired?: boolean;
  @ApiProperty({ enum: PAYMENT_CLASSIFICATIONS })
  classification!: (typeof PAYMENT_CLASSIFICATIONS)[number];
  @ApiPropertyOptional({ format: 'uuid' }) commandId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) licenseId?: string;
  @ApiProperty({ format: 'uuid' }) transactionId!: string;
}

/** Mô tả mục lịch sử thanh toán hiển thị cho khách hàng. */
export class PaymentHistoryDto {
  @ApiProperty() amountVnd!: number;
  @ApiProperty({ enum: PAYMENT_CLASSIFICATIONS }) classification!: string;
  @ApiPropertyOptional({ format: 'uuid', nullable: true, type: String }) orderId!: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) orderNumber!: string | null;
  @ApiPropertyOptional({ enum: ['NEW_PURCHASE', 'RENEWAL'], nullable: true, type: String })
  orderType!: 'NEW_PURCHASE' | 'RENEWAL' | null;
  @ApiPropertyOptional({ nullable: true, type: String }) planNameSnapshot!: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) productNameSnapshot!: string | null;
  @ApiProperty() providerEventId!: string;
  @ApiPropertyOptional({ nullable: true, type: String })
  providerTransactionReference!: string | null;
  @ApiProperty({ format: 'date-time' }) providerOccurredAt!: string;
  @ApiProperty({ format: 'date-time' }) receivedAt!: string;
  @ApiPropertyOptional({ nullable: true, type: String }) reviewStatus!: string | null;
  @ApiProperty({ format: 'uuid' }) transactionId!: string;
}

/** Mô tả dữ liệu chi tiết dùng để hiển thị biên nhận. */
export class PaymentReceiptDto {
  @ApiProperty() amountVnd!: number;
  @ApiProperty() currency!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty() orderNumber!: string;
  @ApiProperty({ enum: ['NEW_PURCHASE', 'RENEWAL'] })
  orderType!: 'NEW_PURCHASE' | 'RENEWAL';
  @ApiProperty({ format: 'date-time' }) paidAt!: string;
  @ApiProperty({ format: 'date-time', description: 'Timestamp reported by the payment provider.' })
  providerOccurredAt!: string;
  @ApiProperty({ format: 'date-time' }) receivedAt!: string;
  @ApiProperty({ enum: ['PROVIDER', 'SANDBOX_RECEIPT'] }) timingBasis!: string;
  @ApiProperty() planNameSnapshot!: string;
  @ApiProperty() productNameSnapshot!: string;
  @ApiProperty() providerNameSnapshot!: string;
  @ApiPropertyOptional({ nullable: true, type: String })
  providerTransactionReference!: string | null;
  @ApiProperty({ format: 'uuid' }) transactionId!: string;
}

/** Mô tả dữ liệu giao dịch và kết quả rà soát. */
export class PaymentReviewDto {
  @ApiPropertyOptional({ nullable: true, type: String }) reviewResolution!: string | null;
  @ApiProperty({ type: Object }) reviewEvidence!: Record<string, unknown>;
  @ApiProperty() amountVnd!: number;
  @ApiProperty({ enum: PAYMENT_CLASSIFICATIONS }) classification!: string;
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiPropertyOptional({ format: 'uuid', nullable: true, type: String }) orderId!: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) orderNumber!: string | null;
  @ApiProperty() providerEventId!: string;
  @ApiPropertyOptional({ nullable: true, type: String })
  providerTransactionReference!: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) reviewReason!: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) reviewStatus!: string | null;
  @ApiProperty({ format: 'date-time' }) receivedAt!: string;
  @ApiProperty({ format: 'date-time' }) providerOccurredAt!: string;
  @ApiPropertyOptional({ format: 'date-time', nullable: true, type: String })
  reviewedAt?: string | null;
}
