// Đăng ký thành phần worker phục vụ luồng chuyển khóa cho nhà cung cấp.
import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ProviderHandoffModule } from './provider-handoff.module.js';
import {
  ProviderDeliveryProcessor,
  PROVIDER_DELIVERY_QUEUE,
} from './worker/provider-delivery.processor.js';
import { ProviderDeliveryScheduler } from './worker/provider-delivery.scheduler.js';

/** Kết nối worker giao khóa với module cung cấp dịch vụ handoff. */
@Module({
  imports: [
    ProviderHandoffModule,
    BullModule.registerQueue({ name: PROVIDER_DELIVERY_QUEUE }),
  ],
  providers: [ProviderDeliveryProcessor, ProviderDeliveryScheduler],
})
export class LicensingWorkerModule {}
