// Định nghĩa dữ liệu gửi email và biên nhận từ adapter.
export const EMAIL_DELIVERY = Symbol('EMAIL_DELIVERY');

export interface EmailDeliveryInput {
  data: Record<string, unknown>;
  eventKey: string;
  template: string;
  to: string;
}

export interface DeliveryReceipt {
  providerMessageId: string;
}

/** Định nghĩa dữ liệu gửi email và biên nhận từ adapter. */
export interface EmailDeliveryPort {
  deliver(input: EmailDeliveryInput): Promise<DeliveryReceipt>;
}
