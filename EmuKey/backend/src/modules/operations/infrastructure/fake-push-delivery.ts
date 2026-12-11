// Mô phỏng adapter gửi push mà không gọi nhà cung cấp.
import type { DeliveryReceipt } from '../application/ports/email-delivery.port.js';
import type {
  PushDeliveryInput,
  PushDeliveryPort,
} from '../application/ports/push-delivery.port.js';

/** Mô phỏng adapter gửi push mà không gọi nhà cung cấp. */
export class FakePushDelivery implements PushDeliveryPort {
  /** Trả biên nhận push giả lập mà không gọi dịch vụ ngoài. */
  deliver(input: PushDeliveryInput): Promise<DeliveryReceipt> {
    return Promise.resolve({
      providerMessageId: `fake-push-${input.eventKey}`,
    });
  }
}
