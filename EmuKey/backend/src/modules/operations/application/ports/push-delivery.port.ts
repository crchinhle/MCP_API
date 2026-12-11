// Định nghĩa hợp đồng gửi thông báo push giữa worker và adapter.
import type { DeliveryReceipt } from './email-delivery.port.js';

export const PUSH_DELIVERY = Symbol('PUSH_DELIVERY');

export interface PushDeliveryInput {
  body: string;
  data: Record<string, unknown>;
  eventKey: string;
  title: string;
  token: string;
}

/** Định nghĩa hợp đồng gửi thông báo push giữa worker và adapter. */
export interface PushDeliveryPort {
  deliver(input: PushDeliveryInput): Promise<DeliveryReceipt>;
}
