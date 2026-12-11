// Định nghĩa ranh giới giữa nghiệp vụ checkout và các adapter thanh toán.
export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');
export const PAYMENT_IPN_PROTOCOL_VERSION = 1 as const;

export interface CreateCheckoutInput {
  amountVnd: number;
  attemptId: string;
  checkoutReference: string;
  orderId: string;
}

export interface CheckoutSession {
  checkoutFields: Record<string, string>;
  checkoutMethod: 'POST';
  checkoutReference: string;
  checkoutUrl: string;
}

/** Yêu cầu adapter tạo phiên và xác thực sự kiện theo định dạng riêng của nhà cung cấp. */
export interface PaymentGatewayPort {
  readonly sandboxReceiptTiming?: boolean;
  /** Tạo phiên bên nhà cung cấp cho lượt thanh toán đã chuẩn bị. */
  createCheckout(input: CreateCheckoutInput): Promise<CheckoutSession>;
  /** Xác thực và chuẩn hóa thông báo thanh toán thành sự kiện nghiệp vụ. */
  verifyIpn(input: PaymentIpnInput): Promise<VerifiedPaymentEvent>;
}

export interface PaymentIpnInput {
  payload: unknown;
  signature?: string;
}

export interface VerifiedPaymentEvent {
  timingBasis?: 'SANDBOX_RECEIPT';
  amountVnd: number;
  eventId: string;
  occurredAt: Date;
  protocolVersion: typeof PAYMENT_IPN_PROTOCOL_VERSION;
  providerReference: string;
  transactionReference?: string;
}
