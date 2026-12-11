// Module NestJS cho tiến trình worker của operations: đăng ký hàng đợi BullMQ gửi thông báo
// cùng các scheduler chạy nền (gửi thông báo, thu hồi lease phiên hỗ trợ).
import { AssistanceSupportModule } from '../assistance-support/assistance-support.module.js';
import { SupportLeaseScheduler } from '../assistance-support/worker/support-lease.scheduler.js';
import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { OperationsModule } from './operations.module.js';
import { NotificationProcessor, NOTIFICATION_QUEUE } from './worker/notification.processor.js';
import { NotificationScheduler } from './worker/notification.scheduler.js';

/** Chỉ nạp trong worker (không nạp ở API) để processor/scheduler không chạy trùng trên tiến trình HTTP. */
@Module({
  imports: [OperationsModule, AssistanceSupportModule, BullModule.registerQueue({ name: NOTIFICATION_QUEUE })],
  providers: [NotificationProcessor, NotificationScheduler, SupportLeaseScheduler],
})
export class OperationsWorkerModule {}
