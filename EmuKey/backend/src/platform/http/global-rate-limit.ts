// Áp dụng hạn mức HTTP toàn cục dựa trên Redis.
import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Logger,
  SetMetadata,
} from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { Redis } from 'ioredis';
import { createHash } from 'node:crypto';

import { consumeFixedWindowWithTtl } from '../redis/fixed-window-rate-limit.js';

const SKIP_GLOBAL_RATE_LIMIT = Symbol('skipGlobalRateLimit');
const WINDOW_SECONDS = 60;
const WARNING_INTERVAL_MS = 60_000;

/** Đánh dấu route được miễn hạn mức toàn cục. */
export const SkipGlobalRateLimit = () => SetMetadata(SKIP_GLOBAL_RATE_LIMIT, true);

/** Áp dụng giới hạn theo request và principal khi có thông tin xác thực. */
export class GlobalRateLimit implements CanActivate {
  private readonly logger = new Logger(GlobalRateLimit.name);
  private nextWarningAt = 0;

  constructor(
    private readonly redis: Pick<Redis, 'eval'>,
    private readonly reflector: Reflector,
    private readonly ipLimit: number,
    private readonly userLimit: number,
    private readonly verifyAccessToken: (token: string) => Promise<{ sub: string } | null>,
  ) {}

  /** Kiểm tra hạn mức ở giai đoạn guard trước khi vào handler. */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.ipLimit <= 0 && this.userLimit <= 0) return true;
    const request = this.requestToLimit(context);
    if (!request) return true;

    const authorization = request.headers.authorization;
    if (this.userLimit > 0 && authorization?.startsWith('Bearer ')) {
      // Đếm theo JWT trước khi guard xác thực kiểm tra trạng thái phiên.
      const claims = await this.verifyAccessToken(authorization.slice(7)).catch(() => null);
      if (claims) {
        await this.check(`rate:global:user:${claims.sub}`, this.userLimit);
        return true;
      }
    }

    if (this.ipLimit > 0) {
      const ip = request.ip ?? request.socket.remoteAddress ?? 'unknown';
      // Băm IP để khóa Redis không chứa địa chỉ IP thô.
      const digest = createHash('sha256').update(ip).digest('hex');
      await this.check(`rate:global:ip:${digest}`, this.ipLimit);
    }
    return true;
  }

  private requestToLimit(context: ExecutionContext): Request | undefined {
    if (context.getType() !== 'http') return;
    const request = context.switchToHttp().getRequest<Request>();
    if (request.method === 'OPTIONS' || this.reflector.getAllAndOverride<boolean>(
      SKIP_GLOBAL_RATE_LIMIT, [context.getHandler(), context.getClass()],
    )) return;
    return request;
  }

  private async check(key: string, limit: number): Promise<void> {
    let result: Awaited<ReturnType<typeof consumeFixedWindowWithTtl>>;
    try {
      result = await consumeFixedWindowWithTtl(this.redis, key, WINDOW_SECONDS);
    } catch {
      // Giới hạn tần suất ghi cảnh báo để sự cố Redis không tạo log theo từng request.
      const now = Date.now();
      if (now >= this.nextWarningAt) {
        this.nextWarningAt = now + WARNING_INTERVAL_MS;
        this.logger.warn({ event: 'http.global_rate_limit.redis_unavailable' });
      }
      return;
    }

    if (result.count > limit) {
      throw new HttpException(
        { code: 'RATE_LIMITED', message: 'Too many requests.', retryAfterSeconds: result.ttl },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }
}
