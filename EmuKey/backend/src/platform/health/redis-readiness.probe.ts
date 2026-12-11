// Kiểm tra khả năng phản hồi của Redis cho phép đo readiness.
import { Injectable } from '@nestjs/common';
import { Redis } from 'ioredis';

import type { ReadinessProbe } from './platform-readiness.service.js';

/** Dùng lệnh ping để xác nhận Redis đáp ứng. */
@Injectable()
export class RedisReadinessProbe
  implements ReadinessProbe
{
  readonly name = 'redis';

  constructor(private readonly client: Redis) {}

  /** Kiểm tra quyền truy cập hiện tại theo thiết bị đã liên kết. */
  async check(): Promise<void> {
    if (this.client.status === 'wait') {
      await this.client.connect();
    }
    await this.client.ping();
  }
}
