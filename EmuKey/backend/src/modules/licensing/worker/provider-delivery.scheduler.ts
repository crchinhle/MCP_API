// Lập lịch quét hàng đợi bàn giao provider trong tiến trình worker.
import { InjectQueue } from '@nestjs/bullmq';
import {
  Injectable,
  Logger,
  type OnModuleInit,
  type OnModuleDestroy,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { PROVIDER_DELIVERY_QUEUE } from './provider-delivery.processor.js';

/** Đăng ký hoạt động định kỳ giúp worker lấy lại công việc đến hạn. */
@Injectable()
export class ProviderDeliveryScheduler
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(ProviderDeliveryScheduler.name);
  private readonly restore = () => {
    void this.register().catch(() =>
      this.logger.error({ event: 'provider.delivery.scheduler.failed' }),
    );
  };
  constructor(
    @InjectQueue(PROVIDER_DELIVERY_QUEUE) private readonly queue: Queue,
    private readonly redis: Redis,
  ) {}
  /** Khởi tạo lịch quét khi worker sẵn sàng. */
  async onModuleInit() {
    this.redis.on('ready', this.restore);
    await this.register();
  }
  private async register() {
    await this.queue.upsertJobScheduler(
      'provider-postgres-poller',
      { every: 2000 },
      {
        name: 'poll-postgres',
        data: {},
        opts: { removeOnComplete: 20, removeOnFail: 20 },
      },
    );
  }
  /** Dừng hoạt động lập lịch khi module được hủy. */
  onModuleDestroy() {
    this.redis.off('ready', this.restore);
  }
}
