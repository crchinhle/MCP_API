import type { ConfigService } from '@nestjs/config';
import { Duplex } from 'node:stream';

import { DatabasePool } from '../../../../../EmuKey/backend/src/platform/database/database-pool.js';
import { PlatformReadinessService } from '../../../../../EmuKey/backend/src/platform/health/platform-readiness.service.js';
import { startTelemetry } from '../../../../../EmuKey/backend/src/platform/observability/instrumentation.js';
import { RedisClient } from '../../../../../EmuKey/backend/src/platform/redis/redis-client.js';
import { CloudinaryPrivateStorage } from '../../../../../EmuKey/backend/src/platform/storage/cloudinary-private-storage.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('applies separate app pool sizes and connection budgets', async () => {
  const values = {
    DATABASE_URL: 'postgresql://localhost:1/test',
    DATABASE_API_POOL_MAX: 12,
    DATABASE_WORKER_POOL_MAX: 4,
    DATABASE_STATEMENT_TIMEOUT_MS: 17_000,
    DATABASE_IDLE_TRANSACTION_TIMEOUT_MS: 31_000,
    DATABASE_POOL_IDLE_TIMEOUT_MS: 8_000,
  };
  const config = { getOrThrow: (key: keyof typeof values) => values[key] } as ConfigService;
  const api = new DatabasePool(config);
  const worker = new DatabasePool(config, true);
  try {
    expect(api).toHaveProperty('options', expect.objectContaining({
      max: 12,
      statement_timeout: 17_000,
      idle_in_transaction_session_timeout: 31_000,
      idleTimeoutMillis: 8_000,
    }));
    expect(worker).toHaveProperty('options.max', 4);
  } finally {
    await Promise.all([api.end(), worker.end()]);
  }
});

const appRedis = () => new RedisClient({
  getOrThrow: () => 'redis://localhost:1',
  get: () => 'production',
} as unknown as ConfigService);

it('rejects disconnected application Redis commands without queuing them', async () => {
  const client = appRedis();
  vi.spyOn(client['connector'], 'connect').mockImplementation(() => new Promise<never>(() => {}));
  try {
    await expect(client.eval('return 1', 0)).rejects.toThrow('enableOfflineQueue options is false');
    expect(client.options).toMatchObject({
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      autoResendUnfulfilledCommands: false,
    });
    expect(client['offlineQueue']).toHaveLength(0);
  } finally {
    client.disconnect();
  }
}, 3_000);

it('awaits the Redis ready check at startup and times out commands sent after readiness', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const client = appRedis();
  const readyCheckSent = Promise.withResolvers<void>();
  const socket = Object.assign(new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, callback) {
      if (chunk.toString().includes('info')) readyCheckSent.resolve();
      callback();
    },
  }), { setNoDelay: vi.fn(), setKeepAlive: vi.fn() });
  client.options.disableClientInfo = true;
  vi.spyOn(client['connector'], 'connect').mockResolvedValue(socket as never);
  vi.spyOn(client['connector'], 'disconnect').mockImplementation(() => { socket.destroy(); });
  try {
    const started = vi.fn();
    const startup = client.onModuleInit().then(started);
    await readyCheckSent.promise;
    expect(client.status).toBe('connect');
    expect(started).not.toHaveBeenCalled();

    const info = 'loading:0\r\n';
    socket.push(`$${Buffer.byteLength(info)}\r\n${info}\r\n`);
    await startup;
    expect(client.status).toBe('ready');

    const ping = expect(client.ping()).rejects.toThrow('Command timed out');
    await vi.advanceTimersByTimeAsync(1_999);
    expect(client.options.commandTimeout).toBe(2_000);
    await vi.advanceTimersByTimeAsync(1);
    await ping;
  } finally {
    client.disconnect();
  }
}, 1_000);

it('fails startup if Redis never becomes ready', async () => {
  vi.useFakeTimers();
  const client = appRedis();
  vi.spyOn(client['connector'], 'connect').mockImplementation(() => new Promise<never>(() => {}));
  const disconnect = vi.spyOn(client, 'disconnect');
  try {
    await Promise.all([
      expect(client.onModuleInit()).rejects.toThrow('REDIS_STARTUP_TIMEOUT'),
      vi.advanceTimersByTimeAsync(5_000),
    ]);
    expect(disconnect).toHaveBeenCalledOnce();
  } finally {
    client.disconnect();
  }
}, 1_000);

it('coalesces readiness, times out a stuck probe, and caches the degraded result', async () => {
  vi.useFakeTimers();
  const stuck = vi.fn(() => new Promise<void>(() => {}));
  const healthy = vi.fn(async () => {});
  const readiness = new PlatformReadinessService([
    { name: 'blockchain', check: stuck },
    { name: 'postgres', check: healthy },
  ]);

  const first = readiness.check();
  const second = readiness.check();
  await vi.advanceTimersByTimeAsync(3_000);
  await expect(first).resolves.toEqual({
    status: 'degraded', dependencies: { blockchain: 'down', postgres: 'up' },
  });
  expect(await second).toBe(await first);
  expect(await readiness.check()).toBe(await first);
  expect(healthy).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(3_001);
  const refreshed = readiness.check();
  await vi.advanceTimersByTimeAsync(3_000);
  await refreshed;
  expect(stuck).toHaveBeenCalledOnce();
  expect(healthy).toHaveBeenCalledTimes(2);
}, 1_000);

it('shares the pending telemetry flush across callers', async () => {
  const pending = Promise.withResolvers<void>();
  const shutdown = vi.fn(() => pending.promise);
  const telemetry = await startTelemetry({ OTEL_ENABLED: 'true' }, () => ({ start: vi.fn(), shutdown }));
  const first = telemetry.shutdown();
  expect(telemetry.shutdown()).toBe(first);
  pending.resolve();
  await first;
  expect(shutdown).toHaveBeenCalledOnce();
});

const cloudinary = (options: { timeoutMs?: number; maxDownloadBytes?: number } = {}) =>
  new CloudinaryPrivateStorage({
    cloudName: 'test', apiKey: 'test', apiSecret: 'test', folder: 'test', ...options,
  });

it('aborts a stalled Cloudinary download after it has received headers', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn((_url: string, init: RequestInit) => Promise.resolve(new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        init.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
      },
    }),
  )));
  vi.stubGlobal('fetch', fetcher);
  const check = expect(cloudinary({ timeoutMs: 100 }).get('document')).rejects.toThrow('CLOUDINARY_TIMEOUT');
  await vi.advanceTimersByTimeAsync(100);
  await check;
  expect(fetcher.mock.calls[0]?.[1].signal?.aborted).toBe(true);
}, 1_000);

it('caps Cloudinary downloads even when the reported length is too small', async () => {
  const cancel = vi.fn();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(3));
      controller.enqueue(new Uint8Array(3));
    },
    cancel,
  }), { headers: { 'content-length': '1' } })));
  await expect(cloudinary({ maxDownloadBytes: 5 }).get('document')).rejects.toThrow('CLOUDINARY_DOWNLOAD_TOO_LARGE');
  expect(cancel).toHaveBeenCalledOnce();
}, 1_000);

it('cancels Cloudinary write and delete responses', async () => {
  const cancel = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({ cancel }))));
  const storage = cloudinary();
  await storage.put('document', Buffer.from('text'));
  await storage.delete('document');
  expect(cancel).toHaveBeenCalledTimes(2);
});
