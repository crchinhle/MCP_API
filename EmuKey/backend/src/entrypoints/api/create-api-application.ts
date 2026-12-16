// Lắp ráp ứng dụng HTTP và chính sách dùng chung trước khi API nhận request.
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory, Reflector } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { Redis } from 'ioredis';
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';

import { AppModule } from '../../app.module.js';
import { IdentityService } from '../../modules/identity-access/identity.service.js';
import { ApiExceptionFilter } from '../../platform/http/api-exception.filter.js';
import { GlobalRateLimit } from '../../platform/http/global-rate-limit.js';
import { configureOpenApi } from '../../platform/http/openapi.js';

export interface CreateApiApplicationOptions {
  logger?: false;
}

/** Tạo ứng dụng NestJS với middleware và cấu hình HTTP dùng chung. */
export async function createApiApplication(
  options: CreateApiApplicationOptions = {},
): Promise<NestExpressApplication> {
  const loggingOptions =
    options.logger === false
      ? ({ logger: false } as const)
      : ({ bufferLogs: true } as const);
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    abortOnError: false,
    ...loggingOptions,
    routeConflictPolicy: { duplicate: 'error', shadow: 'warn' },
    routeResolutionStrategy: 'specificity',
  });
  if (options.logger !== false) {
    app.useLogger(app.get(Logger));
  }

  const config = app.get(ConfigService);
  app.useBodyParser('json', { limit: '1mb', strict: true });
  app.useBodyParser('urlencoded', { extended: false, limit: '128kb' });
  app.use((request: Request, response: Response, next: NextFunction) => {
    const requestId = request.header('x-request-id')?.trim() || randomUUID();
    response.setHeader('x-request-id', requestId);
    response.removeHeader('x-powered-by');
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('x-frame-options', 'DENY');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    if (config.get<string>('NODE_ENV') === 'production') {
      response.setHeader('strict-transport-security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });
  const expressApp = app.getHttpAdapter().getInstance() as { set: (name: string, value: unknown) => void };
  expressApp.set('x-powered-by', false);
  const trustedProxies = config.get<string[]>('TRUST_PROXY_CIDRS') ?? [];
  expressApp.set('trust proxy', trustedProxies.length ? trustedProxies : false);
  app.setGlobalPrefix('api/v1');
  app.enableCors({
    credentials: true,
    origin: config.getOrThrow<string[]>('CORS_ORIGINS'),
    exposedHeaders: ['X-Next-Cursor', 'Retry-After'],
  });
  const identity = app.get(IdentityService);
  const rateLimit = new GlobalRateLimit(
    app.get(Redis),
    app.get(Reflector),
    config.getOrThrow<number>('GLOBAL_RATE_LIMIT_PER_IP_PER_MINUTE'),
    config.getOrThrow<number>('GLOBAL_RATE_LIMIT_PER_USER_PER_MINUTE'),
    (token) => identity.verifyAccessToken(token),
  );
  app.useGlobalGuards(rateLimit);
  app.useGlobalPipes(
    new ValidationPipe({
      forbidNonWhitelisted: true,
      transform: true,
      whitelist: true,
    }),
  );
  app.useGlobalFilters(new ApiExceptionFilter());

  configureOpenApi(app);

  return app;
}
