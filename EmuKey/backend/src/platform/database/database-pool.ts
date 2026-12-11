// Quản lý pool PostgreSQL theo vai trò tiến trình và vòng đời NestJS.
import { Inject, Injectable, Logger, Optional, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';

export const USE_WORKER_POOL = Symbol('USE_WORKER_POOL');

/** Cấp kết nối PostgreSQL theo cấu hình pool của API hoặc worker. */
@Injectable()
export class DatabasePool extends Pool implements OnApplicationShutdown {
  private readonly logger = new Logger(DatabasePool.name);

  constructor(
    config: ConfigService,
    @Optional() @Inject(USE_WORKER_POOL) worker = false,
  ) {
    super({
      connectionString: config.getOrThrow<string>('DATABASE_URL'),
      connectionTimeoutMillis: 10_000,
      // Đặt ngân sách kết nối riêng cho tải HTTP và các tác vụ nền.
      max: config.getOrThrow<number>(worker ? 'DATABASE_WORKER_POOL_MAX' : 'DATABASE_API_POOL_MAX'),
      statement_timeout: config.getOrThrow<number>('DATABASE_STATEMENT_TIMEOUT_MS'),
      idle_in_transaction_session_timeout: config.getOrThrow<number>('DATABASE_IDLE_TRANSACTION_TIMEOUT_MS'),
      idleTimeoutMillis: config.getOrThrow<number>('DATABASE_POOL_IDLE_TIMEOUT_MS'),
    });
    // Ghi lỗi kết nối nhàn rỗi do pool phát ra ngoài luồng xử lý truy vấn.
    this.on('error', (error: Error & { code?: string }) => {
      this.logger.error({
        code: error.code ?? 'POSTGRES_CONNECTION_ERROR',
        event: 'postgres.idle_connection.error',
        waitingCount: this.waitingCount,
      });
    });
  }

  /** Giải phóng kết nối khi NestJS đóng ứng dụng. */
  async onApplicationShutdown(): Promise<void> {
    await this.end();
  }
}
