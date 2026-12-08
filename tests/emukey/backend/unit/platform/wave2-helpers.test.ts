import type { Pool } from 'pg';

import { withTransaction } from '../../../../../EmuKey/backend/src/platform/database/with-transaction.js';
import {
  decodeCursor,
  encodeCursor,
  paginate,
  parsePagination,
  setNextCursorHeader,
} from '../../../../../EmuKey/backend/src/platform/http/cursor-pagination.js';
import {
  consumeFixedWindow,
  enforceFixedWindowRateLimit,
} from '../../../../../EmuKey/backend/src/platform/redis/fixed-window-rate-limit.js';
import { Argon2Admission } from '../../../../../EmuKey/backend/src/platform/security/argon2-admission.js';

describe('withTransaction', () => {
  function setup() {
    const client = { query: vi.fn<(sql: string) => Promise<void>>().mockResolvedValue(undefined), release: vi.fn() };
    const pool = { connect: vi.fn().mockResolvedValue(client) } as unknown as Pool;
    return { client, pool };
  }

  it('commits on the checked-out client and releases it once', async () => {
    const { client, pool } = setup();
    const task = vi.fn().mockResolvedValue('result');

    await expect(withTransaction(pool, task)).resolves.toBe('result');
    expect(task).toHaveBeenCalledExactlyOnceWith(client);
    expect(client.query.mock.calls).toEqual([['BEGIN'], ['COMMIT']]);
    expect(client.release).toHaveBeenCalledExactlyOnceWith();
  });

  it.each(['task', 'commit'] as const)('rolls back on %s failure and preserves the original error', async (failure) => {
    const { client, pool } = setup();
    const original = new Error('original');
    const task = vi.fn().mockResolvedValue(undefined);
    if (failure === 'task') task.mockRejectedValue(original);
    else client.query.mockResolvedValueOnce(undefined).mockRejectedValueOnce(original);

    await expect(withTransaction(pool, task)).rejects.toBe(original);
    expect(client.query.mock.calls.flat()).toEqual(failure === 'task'
      ? ['BEGIN', 'ROLLBACK']
      : ['BEGIN', 'COMMIT', 'ROLLBACK']);
    expect(client.release).toHaveBeenCalledExactlyOnceWith();
  });

  it('discards the client after rollback fails and preserves the original error', async () => {
    const { client, pool } = setup();
    const original = new Error('original');
    const rollbackError = new Error('rollback unavailable');
    client.query.mockResolvedValueOnce(undefined).mockRejectedValueOnce(rollbackError);

    await expect(withTransaction(pool, vi.fn().mockRejectedValue(original))).rejects.toBe(original);
    expect(client.query.mock.calls).toEqual([['BEGIN'], ['ROLLBACK']]);
    expect(client.release).toHaveBeenCalledExactlyOnceWith(rollbackError);
  });
});

describe('fixed-window rate limiting', () => {
  it('uses one EVAL with a single key and a window argument', async () => {
    const redis = { eval: vi.fn().mockResolvedValue(3) };

    await expect(consumeFixedWindow(redis, 'rate:login', 60)).resolves.toBe(3);
    expect(redis.eval).toHaveBeenCalledExactlyOnceWith(expect.any(String), 1, 'rate:login', 60);
    const [script] = redis.eval.mock.calls[0]!;
    expect(script).toMatch(/INCR[\s\S]*TTL[\s\S]*<\s*0[\s\S]*EXPIRE/);
  });

  it('allows the limit and uses the existing 429 body above it', async () => {
    const redis = { eval: vi.fn().mockResolvedValueOnce(2).mockResolvedValueOnce(3) };

    await expect(enforceFixedWindowRateLimit(redis, 'rate:login', 2, 60)).resolves.toBeUndefined();
    await expect(enforceFixedWindowRateLimit(redis, 'rate:login', 2, 60)).rejects.toMatchObject({
      status: 429,
      response: { code: 'RATE_LIMITED', message: 'Too many requests.' },
    });
  });

  it('propagates Redis errors unchanged', async () => {
    const error = new Error('Redis unavailable');
    const redis = { eval: vi.fn().mockRejectedValue(error) };

    await expect(enforceFixedWindowRateLimit(redis, 'rate:login', 2, 60)).rejects.toBe(error);
  });
});

describe('Argon2Admission', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('starts queued tasks in FIFO order and rejects when the queue is full', async () => {
    vi.stubEnv('ARGON2_MAX_CONCURRENCY', '2');
    vi.stubEnv('ARGON2_MAX_QUEUE', '2');
    const admission = new Argon2Admission();
    const started: number[] = [];
    const gates = Array.from({ length: 4 }, () => Promise.withResolvers<void>());
    let active = 0;
    let peak = 0;
    const work = gates.map((gate, index) => admission.run(async () => {
      started.push(index);
      peak = Math.max(peak, ++active);
      await gate.promise;
      active -= 1;
      return index;
    }));
    const overflow = vi.fn();

    await expect(admission.run(overflow)).rejects.toMatchObject({
      status: 503,
      response: { code: 'AUTHENTICATION_BUSY' },
    });
    expect(overflow).not.toHaveBeenCalled();
    expect(started).toEqual([0, 1]);
    gates[1]!.resolve();
    await expect(work[1]).resolves.toBe(1);
    expect(started).toEqual([0, 1, 2]);
    gates[0]!.resolve();
    await expect(work[0]).resolves.toBe(0);
    expect(started).toEqual([0, 1, 2, 3]);
    gates[2]!.resolve();
    gates[3]!.resolve();
    await expect(Promise.all(work)).resolves.toEqual([0, 1, 2, 3]);
    expect(peak).toBe(2);
  });

  it('hands off a slot after a task throws', async () => {
    vi.stubEnv('ARGON2_MAX_CONCURRENCY', '1');
    const admission = new Argon2Admission();
    const gate = Promise.withResolvers<void>();
    const error = new Error('hash failed');
    const first = admission.run(async () => { await gate.promise; throw error; });
    const next = vi.fn().mockResolvedValue('next');
    const second = admission.run(next);

    expect(next).not.toHaveBeenCalled();
    gate.resolve();
    await expect(first).rejects.toBe(error);
    await expect(second).resolves.toBe('next');
    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe('cursor pagination', () => {
  const id = '1531dfd3-8a13-411e-b59b-c53dd6b34101';
  const key = { k: '2026-12-08T12:34:56.123456Z', id };
  const invalid = { status: 400, response: { code: 'INVALID_PAGINATION' } };

  it('supports legacy mode, cursor-only defaults, and explicit limits', () => {
    expect(parsePagination({})).toEqual({ mode: 'legacy', limit: 500, cursor: null });
    expect(parsePagination({ cursor: encodeCursor(key) })).toEqual({ mode: 'page', limit: 20, cursor: key });
    expect(parsePagination({ limit: '1' })).toEqual({ mode: 'page', limit: 1, cursor: null });
    expect(parsePagination({ limit: 100 })).toEqual({ mode: 'page', limit: 100, cursor: null });
  });

  it.each([0, 101, 'abc', '', '1.5', '1e1', true, null, ['20']])('rejects invalid limit %j', (limit) => {
    expect(() => parsePagination({ limit })).toThrow(expect.objectContaining(invalid));
  });

  it('round-trips string and numeric sort keys as base64url', () => {
    expect(encodeCursor(key)).toMatch(/^[\w-]+$/);
    expect(decodeCursor(encodeCursor(key))).toEqual(key);
    const numericKey = { k: 0, id };
    expect(decodeCursor(encodeCursor(numericKey))).toEqual(numericKey);
  });

  it.each(['garbage cursor', '', ['cursor'], Buffer.from('{').toString('base64url')])('rejects invalid cursor %j', (cursor) => {
    expect(() => parsePagination({ cursor })).toThrow(expect.objectContaining(invalid));
  });

  it('rejects invalid decoded keys and UUIDs', () => {
    const invalidId = { ...key, id: 'not-uuid' };
    for (const value of [invalidId, { k: null, id }, { k: {}, id }, null]) {
      const cursor = Buffer.from(JSON.stringify(value)).toString('base64url');
      expect(() => decodeCursor(cursor)).toThrow(expect.objectContaining(invalid));
    }
    expect(() => encodeCursor(invalidId)).toThrow(expect.objectContaining(invalid));
    expect(() => encodeCursor({ k: Infinity, id })).toThrow(expect.objectContaining(invalid));
  });

  it('uses the last returned row for the next cursor and sets the header only when present', () => {
    const rows = [key, { k: 'lookahead', id: 'a71f8978-1ec1-480d-8da7-cc2b248e75da' }];
    const keyOf = (row: typeof key) => row;
    const reply = { setHeader: vi.fn() };

    expect(paginate([], 1, keyOf)).toEqual({ items: [], nextCursor: null });
    expect(paginate(rows, 2, keyOf)).toEqual({ items: rows, nextCursor: null });
    const page = paginate(rows, 1, keyOf);
    expect(page).toEqual({ items: [key], nextCursor: encodeCursor(key) });
    setNextCursorHeader(reply, null);
    setNextCursorHeader(reply, page.nextCursor);
    expect(reply.setHeader).toHaveBeenCalledExactlyOnceWith('X-Next-Cursor', page.nextCursor);
  });
});
