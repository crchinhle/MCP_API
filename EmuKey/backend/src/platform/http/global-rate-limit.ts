// Áp dụng hạn mức HTTP toàn cục dựa trên Redis.
import {
  type CallHandler,
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Logger,
  type NestInterceptor,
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

type PrincipalRequest = Request & { user?: { sub: string } };

/** Áp dụng giới hạn theo request và principal khi có thông tin xác thực. */
export class GlobalRateLimit implements CanActivate, NestInterceptor {
  private readonly logger = new Logger(GlobalRateLimit.name);
  private nextWarningAt = 0;

  constructor(
    private readonly redis: Pick<Redis, 'eval'>,
    private readonly reflector: Reflector,
    private readonly ipLimit: number,
    private readonly userLimit: number,
  ) {}

  /** Kiểm tra hạn mức ở giai đoạn guard trước khi vào handler. */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.ipLimit > 0) {
      const request = this.requestToLimit(context);
      if (request) {
        const ip = request.ip ?? request.socket.remoteAddress ?? 'unknown';
        // Băm IP để khóa Redis không chứa địa chỉ IP thô.
        const digest = createHash('sha256').update(ip).digest('hex');
        await this.check(`rate:global:ip:${digest}`, this.ipLimit);
      }
    }
    return true;
  }

  /** Áp dụng phần hạn mức cần principal đã được xác định. */
  async intercept(context: ExecutionContext, next: CallHandler) {
    if (this.userLimit > 0) {
      // Route authentication guards have populated the verified principal by now.
      const sub = this.requestToLimit(context)?.user?.sub;
      if (sub) await this.check(`rate:global:user:${sub}`, this.userLimit);
    }
    return next.handle();
  }

  private requestToLimit(context: ExecutionContext): PrincipalRequest | undefined {
    if (context.getType() !== 'http') return;
    const request = context.switchToHttp().getRequest<PrincipalRequest>();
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
