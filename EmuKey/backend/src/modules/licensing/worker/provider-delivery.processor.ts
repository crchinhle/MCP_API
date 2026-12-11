// Kết nối job BullMQ với dịch vụ xử lý giao khóa.
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { ProviderHandoffService } from '../application/provider-handoff.service.js';

export const PROVIDER_DELIVERY_QUEUE = 'provider-license-delivery';

/** Nhận job hàng đợi để xử lý lần giao đang chờ nhà cung cấp. */
@Processor(PROVIDER_DELIVERY_QUEUE)
export class ProviderDeliveryProcessor extends WorkerHost {
  private readonly logger = new Logger(ProviderDeliveryProcessor.name);
  constructor(private readonly service: ProviderHandoffService) {
    super();
  }
  /** Chuyển job sang dịch vụ lấy và xử lý lần giao. */
  async process() {
    await this.service.deliveries.reconcileQueue();
    let count = 0;
    while (count < 20 && (await this.service.runOne())) count++;
    if (count) this.logger.log({ event: 'provider.delivery.batch', count });
  }
}
