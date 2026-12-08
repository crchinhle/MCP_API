import { WorkerHost } from '@nestjs/bullmq';
import type { INestApplicationContext } from '@nestjs/common';
import { Pool } from 'pg';

import { createWorkerShutdown } from '../../../../../EmuKey/backend/src/entrypoints/worker/create-worker-shutdown.js';

class TestProcessor extends WorkerHost {
  readonly pause = vi.fn<() => Promise<void>>();
  readonly close = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

  get worker(): WorkerHost['worker'] {
    return { pause: this.pause, close: this.close } as unknown as WorkerHost['worker'];
  }

  async process(): Promise<void> {}
}

function setup() {
  const processor = new TestProcessor();
  const flush = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const close = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const context = {
    get: () => ({ getProviders: () => [{ instance: processor }, { instance: {} }] }),
    close,
  } as unknown as INestApplicationContext;
  return { processor, flush, close, shutdown: createWorkerShutdown(context, { shutdown: flush }) };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('selects the worker pool through Nest without adding signal handlers', async () => {
  const environment = {
    NODE_ENV: 'test',
    PORT: '3100',
    DATABASE_URL: 'postgresql://127.0.0.1:1/test',
    DATABASE_WORKER_POOL_MAX: '3',
    REDIS_URL: 'redis://127.0.0.1:1',
    CORS_ORIGINS: 'http://localhost:5173',
    LOG_LEVEL: 'fatal',
    OTEL_ENABLED: 'false',
    PAYMENT_ADAPTER: 'fake',
    PAYMENT_WEBHOOK_SECRET: 'test-payment-secret',
    AI_ADAPTER: 'fake',
    EMAIL_ADAPTER: 'fake',
    PUSH_ADAPTER: 'fake',
    EVM_ADAPTER: 'viem',
    EVM_NETWORK: 'sepolia',
    EVM_CHAIN_ID: '11155111',
    EVM_CONFIRMATIONS: '2',
    EVM_CONTRACT_ADDRESS: `0x${'12'.repeat(20)}`,
    EVM_DEPLOYMENT_BLOCK: '1',
    EVM_INDEXER_BATCH_SIZE: '500',
    EVM_RPC_HTTP_URL: 'http://127.0.0.1:1',
    EVM_RELAYER_PRIVATE_KEY: `0x${'11'.repeat(32)}`,
    STORAGE_ADAPTER: 'local',
    ACTIVATION_ENVELOPE_ADAPTER: 'redis',
    ACTIVATION_ENVELOPE_KEY: '00'.repeat(32),
    JWT_SECRET: 'test-jwt-secret-32-characters-minimum',
  };
  for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
  vi.spyOn(Pool.prototype, 'query').mockResolvedValue({ rows: [] });
  const signalsBefore = process.listenerCount('SIGTERM');
  const { createWorkerContext } = await import('../../../../../EmuKey/backend/src/entrypoints/worker/create-worker-context.js');
  const context = await createWorkerContext({ logger: false });
  try {
    expect(context.get(Pool)).toHaveProperty('options', expect.objectContaining({
      max: 3, statement_timeout: 15_000, idle_in_transaction_session_timeout: 30_000,
    }));
    expect(process.listenerCount('SIGTERM')).toBe(signalsBefore);
  } finally {
    await context.close();
  }
});

it('drains BullMQ before closing the Nest context and memoizes shutdown through the flush', async () => {
  const { processor, flush, close, shutdown } = setup();
  const pending = Promise.withResolvers<void>();
  processor.pause.mockReturnValue(pending.promise);

  const first = shutdown();
  expect(shutdown()).toBe(first);
  expect(processor.pause).toHaveBeenCalledOnce();
  expect(close).not.toHaveBeenCalled();
  pending.resolve();
  await expect(first).resolves.toEqual([]);
  expect(close).toHaveBeenCalledOnce();
  expect(flush).toHaveBeenCalledOnce();
  expect(close.mock.invocationCallOrder[0]).toBeLessThan(flush.mock.invocationCallOrder[0]!);
  expect(processor.close).not.toHaveBeenCalled();
});

it('forces a stuck worker closed and bounds both dependency closure and telemetry', async () => {
  vi.useFakeTimers();
  const { processor, flush, close, shutdown } = setup();
  processor.pause.mockReturnValue(new Promise(() => {}));
  close.mockReturnValue(new Promise(() => {}));
  flush.mockReturnValue(new Promise(() => {}));

  const finished = shutdown();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(processor.close).toHaveBeenCalledWith(true);
  expect(close).toHaveBeenCalledOnce();
  expect(flush).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(2_000);
  expect(flush).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1_500);
  await expect(finished).resolves.toEqual(['drain', 'close', 'telemetry']);
});
