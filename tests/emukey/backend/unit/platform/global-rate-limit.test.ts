import { createHash } from 'node:crypto';
import { type ArgumentsHost, type ExecutionContext, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SignJWT } from 'jose';

import { IdentityService } from '../../../../../EmuKey/backend/src/modules/identity-access/identity.service.js';
import { ApiExceptionFilter } from '../../../../../EmuKey/backend/src/platform/http/api-exception.filter.js';
import {
  GlobalRateLimit,
  SkipGlobalRateLimit,
} from '../../../../../EmuKey/backend/src/platform/http/global-rate-limit.js';

const ip = '198.51.100.7';
const ipKey = `rate:global:ip:${createHash('sha256').update(ip).digest('hex')}`;
const userA = '00000000-0000-0000-0000-000000000001';
const userB = '00000000-0000-0000-0000-000000000002';
const secret = new Uint8Array(32);

function signToken(sub: string, expires = '5m', key = secret) {
  return new SignJWT({ sessionVersion: 1 })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setExpirationTime(expires)
    .sign(key);
}

class TestController {
  route() {}
  exempt() {}
}

const exemptDescriptor = Object.getOwnPropertyDescriptor(TestController.prototype, 'exempt')!;
SkipGlobalRateLimit()(TestController.prototype, 'exempt', exemptDescriptor);

function contextFor(incoming: { method: string; ip: string; authorization?: string }, handler = TestController.prototype.route) {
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
      getRequest: () => ({ header: () => 'trace-test', headers: { authorization: incoming.authorization }, ...incoming }),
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
  const findPrincipal = vi.fn(async (id: string) => ({ id, status: 'ACTIVE', sessionVersion: 2 }));
  const identity = new IdentityService({ findPrincipal } as never, {} as never, secret, {} as never);
  const verifyAccessToken = vi.fn((token: string) => identity.verifyAccessToken(token));
  const limiter = new GlobalRateLimit(redis, new Reflector(), ipLimit, userLimit, verifyAccessToken);
  return { redis, limiter, identity, findPrincipal, verifyAccessToken };
}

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
    ipKey, 60);
  expect(headers.get('Retry-After')).toBe('17');
  expect(response.status).toHaveBeenCalledWith(429);
  expect(response.json).toHaveBeenCalledWith({
    error: { code: 'RATE_LIMITED', message: 'Too many requests.', traceId: 'trace-test' },
  });
});

it('uses separate user buckets for valid tokens from the same IP and counts each request once', async () => {
  const { limiter, redis, findPrincipal } = setup();
  const a = contextFor({ ip, method: 'GET', authorization: `Bearer ${await signToken(userA)}` }).context;
  const b = contextFor({ ip, method: 'GET', authorization: `Bearer ${await signToken(userB)}` }).context;

  await expect(limiter.canActivate(a)).resolves.toBe(true);
  await expect(limiter.canActivate(a)).rejects.toMatchObject({ status: 429 });
  await expect(limiter.canActivate(b)).resolves.toBe(true);
  expect(redis.eval.mock.calls.map((call) => call[2])).toEqual([
    `rate:global:user:${userA}`,
    `rate:global:user:${userA}`,
    `rate:global:user:${userB}`,
  ]);
  expect(findPrincipal).not.toHaveBeenCalled();
});

it('uses the shared IP bucket for missing, forged, expired and malformed tokens', async () => {
  const { limiter, redis } = setup();
  await expect(limiter.canActivate(contextFor({ ip, method: 'GET' }).context)).resolves.toBe(true);
  const forged = await signToken(userA, '5m', new Uint8Array(32).fill(1));
  const expired = await signToken(userB, '1 second ago');
  for (const token of [forged, expired, 'malformed']) {
    const { context } = contextFor({ ip, method: 'GET', authorization: `Bearer ${token}` });
    await expect(limiter.canActivate(context)).rejects.toMatchObject({ status: 429 });
  }
  expect(redis.eval.mock.calls.map((call) => call[2])).toEqual(Array(4).fill(ipKey));
});

it('uses the IP bucket for a valid token when the user limit is disabled', async () => {
  const { limiter, redis, verifyAccessToken } = setup(1, 0);
  const { context } = contextFor({ ip, method: 'GET', authorization: `Bearer ${await signToken(userA)}` });
  await expect(limiter.canActivate(context)).resolves.toBe(true);
  await expect(limiter.canActivate(context)).rejects.toMatchObject({ status: 429 });
  expect(redis.eval.mock.calls.map((call) => call[2])).toEqual([ipKey, ipKey]);
  expect(verifyAccessToken).not.toHaveBeenCalled();
});

it('counts a signed token before authentication rejects its revoked session', async () => {
  const { limiter, redis, identity, findPrincipal } = setup();
  const token = await signToken(userA);
  const { context } = contextFor({ ip, method: 'GET', authorization: `Bearer ${token}` });
  await expect(limiter.canActivate(context)).resolves.toBe(true);
  expect(findPrincipal).not.toHaveBeenCalled();
  await expect(identity.authenticate(token)).rejects.toMatchObject({ status: 401 });
  expect(redis.eval.mock.calls.map((call) => call[2])).toEqual([`rate:global:user:${userA}`]);
});

it('does not count disabled tiers, exempt handlers or OPTIONS', async () => {
  const incoming = { ip, method: 'GET', authorization: `Bearer ${await signToken(userA)}` };
  const disabled = setup(0, 0);
  const enabled = setup();
  for (const [instance, context] of [
    [disabled, contextFor(incoming).context],
    [enabled, contextFor(incoming, TestController.prototype.exempt).context],
    [enabled, contextFor({ ...incoming, method: 'OPTIONS' }).context],
  ] as const) {
    await expect(instance.limiter.canActivate(context)).resolves.toBe(true);
    expect(instance.redis.eval).not.toHaveBeenCalled();
    expect(instance.verifyAccessToken).not.toHaveBeenCalled();
  }
});

it('fails open on Redis errors and timeouts and throttles warnings across both buckets', async () => {
  const token = await signToken(userA);
  vi.useFakeTimers();
  const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  const { limiter, redis } = setup();
  redis.eval.mockRejectedValueOnce(new Error('Redis unavailable'))
    .mockRejectedValue(new Error('Command timed out'));
  const { context } = contextFor({ ip, method: 'GET' });
  const authenticated = contextFor({ ip, method: 'GET', authorization: `Bearer ${token}` }).context;
  await expect(limiter.canActivate(context)).resolves.toBe(true);
  await expect(limiter.canActivate(authenticated)).resolves.toBe(true);
  expect(warn).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(60_000);
  await expect(limiter.canActivate(context)).resolves.toBe(true);
  expect(warn).toHaveBeenCalledTimes(2);
});
