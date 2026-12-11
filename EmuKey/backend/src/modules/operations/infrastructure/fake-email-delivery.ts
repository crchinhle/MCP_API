// Mô phỏng adapter gửi email mà không gọi nhà cung cấp.
import type {
  DeliveryReceipt,
  EmailDeliveryInput,
  EmailDeliveryPort,
} from '../application/ports/email-delivery.port.js';

/** Mô phỏng adapter gửi email mà không gọi nhà cung cấp. */
export class FakeEmailDelivery implements EmailDeliveryPort {
  /** Trả biên nhận email giả lập mà không gọi dịch vụ ngoài. */
  deliver(input: EmailDeliveryInput): Promise<DeliveryReceipt> {
    return Promise.resolve({
      providerMessageId: `fake-email-${input.eventKey}`,
    });
  }
}
