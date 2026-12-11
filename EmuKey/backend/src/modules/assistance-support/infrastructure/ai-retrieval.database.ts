// Cấp kết nối PostgreSQL chuyên dùng cho truy vấn đọc của AI.
import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { withTransaction } from '../../../platform/database/with-transaction.js';

/** Cấp kết nối PostgreSQL chuyên dùng cho truy vấn đọc của AI. */
export interface AiReadQueryPort {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>;
}

/** Separate inference connection. Credentials and SQL are never exposed to the model. */
/** Cấp kết nối PostgreSQL chuyên dùng cho truy vấn đọc của AI. */
@Injectable()
export class AiRetrievalDatabase
  implements AiReadQueryPort, OnApplicationShutdown
{
  private readonly pool: Pool;
  constructor(config: ConfigService) {
    this.pool = new Pool({
      connectionString:
        config.get<string>('AI_RETRIEVAL_DATABASE_URL') ??
        config.getOrThrow<string>('DATABASE_URL'),
      max: 4,
      connectionTimeoutMillis: 5000,
    });
    const logger = new Logger(AiRetrievalDatabase.name);
    this.pool.on('error', () =>
      logger.warn({ event: 'ai.retrieval.connection_error' }),
    );
  }
  /** Chạy truy vấn AI qua pool riêng với giới hạn của transaction đọc. */
  async query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>> {
    return withTransaction(this.pool, async (client) => {
      await client.query('SET TRANSACTION READ ONLY');
      // SET LOCAL works with transaction poolers; startup options are often rejected by them.
      await client.query('SET LOCAL ROLE emukey_ai_reader');
      await client.query("SET LOCAL statement_timeout='5s'");
      return client.query<R>(text, values);
    });
  }
  /** Đóng pool truy vấn riêng khi ứng dụng dừng. */
  async onApplicationShutdown() {
    await this.pool.end();
  }
}
