// Kiểm tra PostgreSQL qua pool kết nối của tiến trình.
import { Injectable } from '@nestjs/common';
import { Pool } from 'pg';

import type { ReadinessProbe } from './platform-readiness.service.js';

/** Thực hiện truy vấn kiểm tra bằng pool PostgreSQL. */
@Injectable()
export class PostgresReadinessProbe
  implements ReadinessProbe
{
  readonly name = 'postgres';

  constructor(private readonly pool: Pool) {}

  /** Kiểm tra quyền truy cập hiện tại theo thiết bị đã liên kết. */
  async check(): Promise<void> {
    await this.pool.query('SELECT 1');
  }
}
