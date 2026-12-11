// Giới hạn số tác vụ Argon2 được nhận để kiểm soát tải xác thực.
import { Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { readArgon2Settings, type PlatformEnvironment } from '../config/environment.js';

/** Giới hạn mức đồng thời và hàng đợi trước khi chạy tác vụ Argon2. */
@Injectable()
export class Argon2Admission {
  private readonly maxConcurrency: number;
  private readonly maxQueue: number;
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(@Optional() config?: ConfigService<PlatformEnvironment>) {
    const settings = config ? {
      ARGON2_MAX_CONCURRENCY: config.getOrThrow('ARGON2_MAX_CONCURRENCY', { infer: true }),
      ARGON2_MAX_QUEUE: config.getOrThrow('ARGON2_MAX_QUEUE', { infer: true }),
    } : readArgon2Settings(process.env);
    this.maxConcurrency = settings.ARGON2_MAX_CONCURRENCY;
    this.maxQueue = settings.ARGON2_MAX_QUEUE;
  }

  /** Nhận tác vụ khi còn chỗ và giải phóng suất chạy sau khi hoàn tất. */
  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active < this.maxConcurrency) {
      this.active += 1;
    } else {
      if (this.waiting.length >= this.maxQueue) {
        throw new ServiceUnavailableException({ code: 'AUTHENTICATION_BUSY' });
      }
      await new Promise<void>((resolve) => { this.waiting.push(resolve); });
    }

    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      // Transfer the occupied slot directly to the oldest waiter.
      if (next) next();
      else this.active -= 1;
    }
  }
}
