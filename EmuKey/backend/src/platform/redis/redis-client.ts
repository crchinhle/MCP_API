import { Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { once } from 'node:events';

import { withDeadline } from '../lifecycle/with-deadline.js';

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
      retryStrategy: (attempt) => Math.min(attempt * 200, 2_000),
    });
  }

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

  onApplicationShutdown(): void {
    this.disconnect(false);
  }
}
