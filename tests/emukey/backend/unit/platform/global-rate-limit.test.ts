import { createHash } from 'node:crypto';
import { type ArgumentsHost, type ExecutionContext, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { firstValueFrom, of } from 'rxjs';

import { ApiExceptionFilter } from '../../../../../EmuKey/backend/src/platform/http/api-exception.filter.js';
import {
  GlobalRateLimit,
  SkipGlobalRateLimit,
} from '../../../../../EmuKey/backend/src/platform/http/global-rate-limit.js';

const ip = '198.51.100.7';

class TestController {
  route() {}
  exempt() {}
}

const exemptDescriptor = Object.getOwnPropertyDescriptor(TestController.prototype, 'exempt')!;
SkipGlobalRateLimit()(TestController.prototype, 'exempt', exemptDescriptor);

function contextFor(incoming: { method: string; ip: string; user?: { sub: string } }, handler = TestController.prototype.route) {
  const headers = new Map<string, string>();
  const response = {
    setHeader: (name: string, value: string) => headers.set(name, value),
    getHeader: (name: string) => headers.get(name),
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
  };
  const context = {
    getType: () => 'http',
    getHandler: () => handler,
    getClass: () => TestController,
    switchToHttp: () => ({
      getRequest: () => ({ header: () => 'trace-test', ...incoming }),
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;
  return { context, headers, response };
}

function setup(ipLimit = 1, userLimit = 1) {
  const counts = new Map<string, number>();
  const redis = {
    eval: vi.fn(async (_script: string, _keys: number, key: string) => {
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return [count, 17];
    }),
  };
  return { redis, limiter: new GlobalRateLimit(redis, new Reflector(), ipLimit, userLimit) };
}

const next = { handle: () => of('ok') };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('uses a hashed IP and sends the Redis TTL through the 429 exception filter', async () => {
  const { limiter, redis } = setup();
  const { context, headers, response } = contextFor({ ip, method: 'GET' });
  await expect(limiter.canActivate(context)).resolves.toBe(true);
  const denial = limiter.canActivate(context);
  await expect(denial).rejects.toMatchObject({ status: 429 });
  await denial.catch((error: unknown) => new ApiExceptionFilter().catch(error, context as ArgumentsHost));

  expect(redis.eval).toHaveBeenLastCalledWith(expect.any(String), 1,
    `rate:global:ip:${createHash('sha256').update(ip).digest('hex')}`, 60);
  expect(headers.get('Retry-After')).toBe('17');
  expect(response.status).toHaveBeenCalledWith(429);
  expect(response.json).toHaveBeenCalledWith({
    error: { code: 'RATE_LIMITED', message: 'Too many requests.', traceId: 'trace-test' },
  });
});

it('shares the IP bucket and checks independent buckets for authenticated users', async () => {
  const { limiter, redis } = setup(10);
  const a = contextFor({ ip, method: 'GET', user: { sub: 'user-a' } }).context;
  const b = contextFor({ ip, method: 'GET', user: { sub: 'user-b' } }).context;
  for (const context of [a, a, b]) await limiter.canActivate(context);
  expect(redis.eval.mock.calls.map((call) => call[2])).toEqual(
    Array.from({ length: 3 }, () => expect.stringMatching(/^rate:global:ip:/)),
  );

  await expect(firstValueFrom(await limiter.intercept(a, next))).resolves.toBe('ok');
  await expect(limiter.intercept(a, next)).rejects.toMatchObject({ status: 429 });
  await expect(firstValueFrom(await limiter.intercept(b, next))).resolves.toBe('ok');
});

it('does not count disabled tiers, exempt handlers or OPTIONS', async () => {
  const incoming = { ip, method: 'GET', user: { sub: 'user-a' } };
  const disabled = setup(0, 0);
  const enabled = setup();
  for (const [instance, context] of [
    [disabled, contextFor(incoming).context],
    [enabled, contextFor(incoming, TestController.prototype.exempt).context],
    [enabled, contextFor({ ...incoming, method: 'OPTIONS' }).context],
  ] as const) {
    await expect(instance.limiter.canActivate(context)).resolves.toBe(true);
    await expect(firstValueFrom(await instance.limiter.intercept(context, next))).resolves.toBe('ok');
    expect(instance.redis.eval).not.toHaveBeenCalled();
  }
});

it('fails open on Redis errors and timeouts and throttles warnings across both tiers', async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  const { limiter, redis } = setup();
  redis.eval.mockRejectedValueOnce(new Error('Redis unavailable'))
    .mockRejectedValue(new Error('Command timed out'));
  const { context } = contextFor({ ip, method: 'GET', user: { sub: 'user-a' } });
  await expect(limiter.canActivate(context)).resolves.toBe(true);
  await expect(firstValueFrom(await limiter.intercept(context, next))).resolves.toBe('ok');
  expect(warn).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(60_000);
  await expect(limiter.canActivate(context)).resolves.toBe(true);
  expect(warn).toHaveBeenCalledTimes(2);
});
