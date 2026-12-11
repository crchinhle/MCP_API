// Lập lịch và xử lý công việc hủy đơn quá hạn trên worker.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { Redis } from 'ioredis';

import { CommerceService } from '../application/commerce.service.js';

export const ORDER_TIMEOUT_QUEUE = 'order-timeout';

/** Đăng ký lịch kiểm tra và chuyển job tới dịch vụ thương mại. */
@Processor(ORDER_TIMEOUT_QUEUE, { concurrency: 1 })
export class OrderTimeoutProcessor extends WorkerHost implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OrderTimeoutProcessor.name);
  private readonly recoverScheduler = () => {
    void this.registerScheduler().catch(() => this.logger.error({ event: 'order.timeout.scheduler.restore.failed' }));
  };

  constructor(
    @InjectQueue(ORDER_TIMEOUT_QUEUE) private readonly queue: Queue,
    private readonly commerce: CommerceService,
    private readonly redis: Redis,
  ) { super(); }

  /** Đăng ký công việc định kỳ khi worker khởi động. */
  async onModuleInit(): Promise<void> {
    this.redis.on('ready', this.recoverScheduler);
    await this.registerScheduler();
  }

  /** Thu dọn tài nguyên lập lịch khi worker dừng. */
  onModuleDestroy(): void {
    this.redis.off('ready', this.recoverScheduler);
  }

  private async registerScheduler(): Promise<void> {
    // https://docs.bullmq.io/guide/job-schedulers
    await this.queue.upsertJobScheduler('overdue-orders', { every: 15_000 }, {
      name: 'cancel-overdue-orders', data: {},
      opts: { attempts: 3, backoff: { type: 'exponential', delay: 1000 }, removeOnComplete: 100, removeOnFail: 100 },
    });
  }

  /** Yêu cầu cập nhật các đơn đã hết cửa sổ thanh toán. */
  async process(): Promise<void> {
    await this.commerce.cancelOverdueOrders();
  }
}
