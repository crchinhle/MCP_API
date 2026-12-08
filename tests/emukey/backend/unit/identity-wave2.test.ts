import { createHash } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import { hash } from 'argon2';
import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { IdentityController } from '../../../../EmuKey/backend/src/modules/identity-access/identity.controller.js';
import { IdentityRepository } from '../../../../EmuKey/backend/src/modules/identity-access/identity.repository.js';
import { IdentityService } from '../../../../EmuKey/backend/src/modules/identity-access/identity.service.js';
import { decodeCursor, encodeCursor } from '../../../../EmuKey/backend/src/platform/http/cursor-pagination.js';
import { Argon2Admission } from '../../../../EmuKey/backend/src/platform/security/argon2-admission.js';

const id = '00000000-0000-4000-8000-000000000002';
const k = '2026-12-08T00:00:00.123456Z';
const admin = { sub: id, role: 'SYSTEM_ADMIN', sessionVersion: 1 } as const;
const delivery = { sendEmailVerification: vi.fn(), sendPasswordReset: vi.fn() };

function service(repo: unknown, redis: unknown = {}, admission?: Argon2Admission) {
  return new IdentityService(repo as never, redis as never, new Uint8Array(32), delivery, undefined, admission);
}

describe('IAM cursor pagination', () => {
  it.each(['users', 'provider-invitations'])('pages %s with exact timestamp and UUID', async (endpoint) => {
    const later = { id, cursor_key: k, created_at: k, expires_at: '2099-01-01' };
    const earlier = { ...later, id: '00000000-0000-4000-8000-000000000001', cursor_key: '2026-12-08T00:00:00.123455Z' };
    const query = vi.fn().mockResolvedValueOnce({ rows: [later, earlier] }).mockResolvedValueOnce({ rows: [earlier] });
    const controller = new IdentityController(service(new IdentityRepository({ query } as never)));
    const setHeader = vi.fn();
    const response = { setHeader } as unknown as Response;
    const list = (params: Record<string, unknown>) => endpoint === 'users'
      ? controller.listUsers({ q: ' Alice ', ...params }, response)
      : controller.listProviderInvitations(admin, params, response);

    expect(await list({ limit: '1' })).toMatchObject([{ id }]);
    const cursor = String(setHeader.mock.calls[0]![1]);
    expect(setHeader).toHaveBeenCalledWith('X-Next-Cursor', cursor);
    expect(decodeCursor(cursor)).toEqual({ k, id });
    expect(await list({ cursor })).toMatchObject([{ id: earlier.id }]);
    expect(setHeader).toHaveBeenCalledTimes(1);
    const [sql, parameters] = query.mock.calls[1]!;
    const sortKey = endpoint === 'users' ? 'created_at' : 'updated_at';
    expect(sql).toContain('WHERE');
    expect(sql).toContain('(' + sortKey + ', id) < ');
    expect(sql).toContain('ORDER BY ' + sortKey + ' DESC, id DESC LIMIT $1');
    expect(sql).not.toMatch(/SELECT \*|password_hash|token_hash/);
    expect(parameters).toEqual(endpoint === 'users' ? [21, '%Alice%', k, id] : [21, k, id]);
    await expect(list({ cursor: encodeCursor({ k: '2026-02-30T00:00:00.000001Z', id }) }))
      .rejects.toMatchObject({ status: 400, response: { code: 'INVALID_PAGINATION' } });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('caps the legacy array at 500 while issuing a cursor for the lookahead row', async () => {
    const query = vi.fn().mockResolvedValue({ rows: Array.from({ length: 501 }, () => ({ id, cursor_key: k })) });
    const controller = new IdentityController(service(new IdentityRepository({ query } as never)));
    const response = { setHeader: vi.fn() } as unknown as Response;
    expect(await controller.listUsers({}, response)).toHaveLength(500);
    expect(query.mock.calls[0]![1]).toEqual([501]);
    expect(response.setHeader).toHaveBeenCalledWith('X-Next-Cursor', encodeCursor({ k, id }));
  });
});

describe('IAM admission', () => {
  it('preserves login verification, failure accounting, and the early rejection paths', async () => {
    const admission = new Argon2Admission();
    const run = vi.spyOn(admission, 'run');
    const password = 'Password-123';
    const user = { id, status: 'ACTIVE', role: 'CUSTOMER', sessionVersion: 1, passwordHash: await hash(password) };
    const repo = {
      findByEmailForLogin: vi.fn().mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ ...user, status: 'PENDING_EMAIL_VERIFICATION' }).mockResolvedValue(user),
      recordFailedLogin: vi.fn(), touchLogin: vi.fn(),
    };
    const identity = service(repo, { eval: vi.fn().mockResolvedValue(1), set: vi.fn() }, admission);
    const invalid = { status: 401, response: { code: 'INVALID_CREDENTIALS' } };
    await expect(identity.login('missing@example.test', password)).rejects.toMatchObject(invalid);
    await expect(identity.login('pending@example.test', password)).rejects.toMatchObject(invalid);
    expect(run).not.toHaveBeenCalled();
    await expect(identity.login(' alice@example.test ', 'wrong')).rejects.toMatchObject(invalid);
    expect(repo.recordFailedLogin).toHaveBeenCalledExactlyOnceWith('alice@example.test', 5, expect.any(Date));
    await expect(identity.login('alice@example.test', password)).resolves.toMatchObject({ user: { id } });
    expect(repo.touchLogin).toHaveBeenCalledExactlyOnceWith(id);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('returns 503 for login and hashing when the queue is full, with no credential failure recorded', async () => {
    const admission = new Argon2Admission(new ConfigService({ ARGON2_MAX_CONCURRENCY: 1, ARGON2_MAX_QUEUE: 1 }));
    let release!: () => void;
    const running = admission.run(() => new Promise<void>((resolve) => { release = resolve; }));
    const queued = admission.run(async () => undefined);
    const repo = {
      findByEmailForLogin: vi.fn().mockResolvedValueOnce({ id, status: 'ACTIVE', passwordHash: '' }).mockResolvedValue(null),
      findById: vi.fn().mockResolvedValue({ id, role: 'CUSTOMER', status: 'ACTIVE' }),
      recordFailedLogin: vi.fn(), touchLogin: vi.fn(), createCustomer: vi.fn(), updatePassword: vi.fn(),
    };
    const redis = { eval: vi.fn().mockResolvedValue(1), get: vi.fn().mockResolvedValue(id) };
    const identity = service(repo, redis, admission);
    const busy = { status: 503, response: { code: 'AUTHENTICATION_BUSY' } };
    try {
      await expect(identity.login(' ALICE@example.test ', 'wrong')).rejects.toMatchObject(busy);
      await expect(identity.login('unknown@example.test', 'wrong')).rejects.toMatchObject({
        status: 401, response: { code: 'INVALID_CREDENTIALS' },
      });
      await expect(identity.register({ email: 'new@example.test', displayName: 'New', customerType: 'STUDENT', password: 'Password-123' }))
        .rejects.toMatchObject(busy);
      await expect(identity.resetPassword('valid-token', 'Password-123')).rejects.toMatchObject(busy);
      expect(redis.eval).toHaveBeenCalledTimes(4);
      const digest = createHash('sha256').update('alice@example.test').digest('hex');
      expect(redis.eval.mock.calls[0]).toEqual([expect.stringContaining("redis.call('INCR'"), 1, 'rate:login:' + digest, 60]);
      for (const write of [repo.recordFailedLogin, repo.touchLogin, repo.createCustomer, repo.updatePassword]) {
        expect(write).not.toHaveBeenCalled();
      }
    } finally {
      release();
      await Promise.all([running, queued]);
    }
  });
});
