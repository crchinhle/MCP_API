// Chuẩn hóa khoảng ngày và điều phối cache Redis cho báo cáo thống kê.
import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';

import { StatisticsRepository } from '../infrastructure/statistics.repository.js';

export interface StatisticsRange {
  from: string;
  to: string;
}

const DAY_MS = 86_400_000;
const vietnamDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function invalidRange(): never {
  throw new BadRequestException({
    code: 'INVALID_RANGE',
    message: 'Khoảng ngày phải có định dạng YYYY-MM-DD và bao gồm từ 1 đến 366 ngày.',
  });
}

// UTC midnight is used only for arithmetic on calendar dates. SQL applies the reporting zone.
function calendarDay(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) {
    return invalidRange();
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value) {
    return invalidRange();
  }
  return timestamp;
}

/** Kiểm tra và chuẩn hóa khoảng ngày dùng chung cho truy vấn báo cáo. */
export function parseStatisticsRange(from: unknown, to: unknown, now = new Date()): StatisticsRange {
  const lastDay = calendarDay(to === undefined ? vietnamDate.format(now) : to);
  const firstDay = from === undefined ? lastDay - 29 * DAY_MS : calendarDay(from);
  if (firstDay > lastDay || lastDay - firstDay >= 366 * DAY_MS || firstDay < Date.parse('0001-01-01')) {
    return invalidRange();
  }
  return {
    from: new Date(firstDay).toISOString().slice(0, 10),
    to: new Date(lastDay).toISOString().slice(0, 10),
  };
}

function withAverage<T extends { summary: { revenueVnd: number; paidOrders: number } }>(report: T) {
  const { revenueVnd, paidOrders } = report.summary;
  return {
    ...report,
    summary: { ...report.summary, averageOrderVnd: paidOrders ? Math.round(revenueVnd / paidOrders) : 0 },
  };
}

/** Chuẩn hóa khoảng ngày và điều phối cache Redis cho báo cáo thống kê. */
@Injectable()
export class StatisticsService {
  private readonly logger = new Logger(StatisticsService.name);
  private readonly cacheTtlSeconds: number;

  constructor(
    private readonly repository: StatisticsRepository,
    @Inject(Redis) private readonly redis: Pick<Redis, 'get' | 'set'>,
    config: ConfigService,
  ) {
    this.cacheTtlSeconds = config.getOrThrow<number>('STATISTICS_CACHE_TTL_SECONDS');
  }

  /** Lấy báo cáo bán hàng giới hạn theo nhà cung cấp và khoảng ngày. */
  async provider(providerUserId: string, from: unknown, to: unknown) {
    const range = parseStatisticsRange(from, to);
    // Đưa ID nhà cung cấp vào cache key để các tài khoản không dùng chung báo cáo.
    return this.cached(`stats:v1:provider:${providerUserId}:${range.from}:${range.to}`,
      async () => withAverage(await this.repository.provider(providerUserId, range)));
  }

  /** Lấy báo cáo toàn hệ thống trong khoảng ngày được yêu cầu. */
  async admin(from: unknown, to: unknown) {
    const range = parseStatisticsRange(from, to);
    return this.cached(`stats:v1:admin:${range.from}:${range.to}`,
      async () => withAverage(await this.repository.admin(range)));
  }

  private async cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    if (this.cacheTtlSeconds === 0) return load();

    try {
      // Đọc Redis trước để tránh chạy lại truy vấn tổng hợp cho cùng phạm vi.
      const cached = await this.redis.get(key);
      if (cached !== null) return JSON.parse(cached) as T;
    } catch {
      this.logger.warn({ event: 'statistics.cache.read_failed' });
    }

    // Vẫn truy vấn dữ liệu gốc khi cache miss hoặc Redis gặp lỗi.
    const report = await load();
    try {
      await this.redis.set(key, JSON.stringify(report), 'EX', this.cacheTtlSeconds);
    } catch {
      this.logger.warn({ event: 'statistics.cache.write_failed' });
    }
    return report;
  }
}
