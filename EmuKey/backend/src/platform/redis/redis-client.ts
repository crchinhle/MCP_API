// Cấu hình client Redis và gắn kết nối với vòng đời NestJS.
import { Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { once } from 'node:events';

import { withDeadline } from '../lifecycle/with-deadline.js';

/** Quản lý kết nối Redis dùng chung và giới hạn thời gian chờ. */
@Injectable()
export class RedisClient extends Redis implements OnModuleInit, OnApplicationShutdown {
  constructor(private readonly configuration: ConfigService) {
    super(configuration.getOrThrow<string>('REDIS_URL'), {
      autoResendUnfulfilledCommands: false,
      commandTimeout: 2_000,
      connectTimeout: 2_000,
      // Reject commands issued while disconnected so they cannot run after reconnect.
      enableOfflineQueue: false,
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      // Recover the shared connection in the background.
      // Giãn cách các lần nối lại và đặt mức trần để Redis có thời gian hồi phục.
      retryStrategy: (attempt) => Math.min(attempt * 200, 2_000),
    });
  }

  /** Kiểm tra tài nguyên khi module khởi tạo. */
  async onModuleInit(): Promise<void> {
    if (this.configuration.get<string>('NODE_ENV') === 'test' || this.status === 'ready') return;

    try {
      await withDeadline(async (signal) => {
        if (this.status === 'wait' || this.status === 'end') {
          // ioredis resolves connect() after its ready check completes.
          await this.connect();
        } else {
          await once(this, 'ready', { signal });
        }
      }, 5_000, 'REDIS_STARTUP_TIMEOUT');
    } catch (error) {
      this.disconnect(false);
      throw error;
    }
  }

  /** Giải phóng kết nối khi NestJS đóng ứng dụng. */
  onApplicationShutdown(): void {
    this.disconnect(false);
  }
}
