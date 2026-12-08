import { describe, expect, it, vi } from 'vitest';
import { BrevoClient } from '@getbrevo/brevo';
import { BrevoEmailDelivery } from '../../../../EmuKey/backend/src/modules/operations/infrastructure/brevo-email-delivery.js';
import { NotificationRepository } from '../../../../EmuKey/backend/src/modules/operations/infrastructure/notification.repository.js';
import { NotificationProcessor } from '../../../../EmuKey/backend/src/modules/operations/worker/notification.processor.js';

describe('notification optimization regressions', () => {
  it('claims in FIFO order and acknowledges with one fenced current-state write', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const repository = new NotificationRepository({ query } as never);
    await repository.claimNext('worker');
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toMatch(/delivery_status IN \('PENDING', 'RETRYABLE_FAILED'\)[\s\S]*next_attempt_at[\s\S]*lease_expires_at[\s\S]*ORDER BY d.created_at, d.id/);
    query.mockClear();
    await repository.markSent('delivery', 'lease');
    expect(query).toHaveBeenCalledTimes(1);
    const sql = query.mock.calls[0][0];
    expect(sql).toMatch(/ce.id\s*=\s*CASE/);
    expect(sql).toMatch(/l.id\s*=\s*CASE/);
    expect(sql).toContain('t.generation=d.token_generation');
    expect(sql).toContain('d.lease_owner=$2');
    expect(sql).toContain("'CANCELLED'");
  });

  it('scopes token invalidation to the changed token and bounds the worker sweep', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const repository = new NotificationRepository({ query } as never);
    await repository.invalidatePushToken('token', 9);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toMatch(/d.push_token_id\s*=\s*t.id/);
    expect(query.mock.calls[0][1]).toEqual(['token', 9]);
    await repository.sweepStaleDeliveries();
    expect(query.mock.calls[1][0]).toMatch(/LIMIT \d+[\s\S]*SKIP LOCKED/);
  });

  it('can cancel an expired pre-send claim while fencing that cancellation by claim token', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const repository = new NotificationRepository({ query } as never);
    await repository.cancelDelivery('delivery', 'original-claim');
    const [sql, values] = query.mock.calls[0];
    expect(sql).toContain("SET delivery_status='CANCELLED'");
    expect(sql).toContain("WHERE id=$1 AND lease_owner=$2 AND delivery_status='RETRYABLE_FAILED'");
    expect(sql).not.toMatch(/lease_expires_at\s*>/);
    expect(values).toEqual(['delivery', 'original-claim']);
  });

  it('takes one abortable Brevo attempt and keeps retry guidance and the stable key', async () => {
    const fetcher = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(
      JSON.stringify({ message: 'retry later' }), { status: 429, headers: { 'Retry-After': '95', 'Content-Type': 'application/json' } },
    ));
    const client = new BrevoClient({ apiKey: 'fake', maxRetries: 0, baseUrl: 'https://brevo.example.test', fetch: fetcher });
    const delivery = new BrevoEmailDelivery({
      publicWebUrl: 'https://example.test', sender: { name: 'Test', email: 'test@example.test' }, timeoutMs: 5_000,
    }, client);
    const input = { data: { token: 'fake' }, eventKey: 'intent', template: 'identity-email-verification-v1', to: 'recipient@example.test' };
    await expect(delivery.deliver(input)).rejects.toMatchObject({ retryAfterSeconds: 95 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    const key = (index: number) => JSON.parse(String(fetcher.mock.calls[index][1]?.body)).headers.idempotencyKey;
    expect(key(0)).toMatch(/^[a-f0-9-]{36}$/);
    await expect(delivery.deliver(input)).rejects.toMatchObject({ retryAfterSeconds: 95 });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(key(1)).toBe(key(0));
  });

  it('passes provider retry guidance into the durable retry', async () => {
    const repository = {
      claimNext: vi.fn().mockResolvedValue({ channel: 'EMAIL', id: 'delivery', leaseOwner: 'lease', attemptCount: 1 }),
      deliveryIsCurrent: vi.fn().mockResolvedValue(true),
      markDeliveryFailure: vi.fn(),
    };
    const deliver = vi.fn().mockRejectedValue(Object.assign(new Error('retry'), { retryAfterSeconds: 95 }));
    const worker = new NotificationProcessor(repository as never, { deliver }, {} as never, { get: vi.fn() } as never, { set: vi.fn().mockResolvedValue('OK') } as never);
    await worker.process({ id: 'job' } as never);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(repository.markDeliveryFailure).toHaveBeenCalledWith('delivery', 'PROVIDER_DELIVERY_FAILED', false, 'lease', 30, 95);
  });

  it('backs off a timeout and dead-letters the delivery at the durable attempt limit', async () => {
    const claim = { channel: 'EMAIL', id: 'delivery', leaseOwner: 'first-claim', attemptCount: 1 };
    const repository = {
      claimNext: vi.fn().mockResolvedValueOnce(claim).mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ ...claim, leaseOwner: 'second-claim', attemptCount: 2 }),
      deliveryIsCurrent: vi.fn().mockResolvedValue(true),
      markDeliveryFailure: vi.fn(),
    };
    const deliver = vi.fn().mockRejectedValue(new DOMException('Vendor timeout', 'TimeoutError'));
    const config = { get: (key: string) => key === 'NOTIFICATION_MAX_ATTEMPTS' ? 2 : undefined };
    const worker = new NotificationProcessor(repository as never, { deliver }, {} as never, config as never, { set: vi.fn().mockResolvedValue('OK') } as never);
    await worker.process({ id: 'first' } as never);
    await worker.process({ id: 'too-soon' } as never);
    await worker.process({ id: 'second' } as never);
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(repository.markDeliveryFailure.mock.calls).toEqual([
      ['delivery', 'PROVIDER_TIMEOUT', false, 'first-claim', 30],
      ['delivery', 'PROVIDER_TIMEOUT', true, 'second-claim', 30],
    ]);
  });

  it('persists the greater of provider guidance and the local retry backoff', async () => {
    const query = vi.fn();
    const repository = new NotificationRepository({ query } as never);
    await repository.markDeliveryFailure('delivery', 'PROVIDER_DELIVERY_FAILED', false, 'lease', 30, 95);
    expect(query.mock.calls[0][0]).toMatch(/next_attempt_at[\s\S]*GREATEST\(\$7, LEAST/);
    expect(query.mock.calls[0][1]).toEqual(['delivery', 'RETRYABLE_FAILED', false, 'PROVIDER_DELIVERY_FAILED', 30, 'lease', 95]);
  });

  it('uses the partial-index predicates for targeted invalidation', async () => {
    const query = vi.fn();
    const repository = new NotificationRepository({} as never);
    await repository.invalidateChainEventInTransaction({ query } as never, 'event');
    await repository.invalidateLicenseRemindersInTransaction({ query } as never, 'license');
    for (const [sql] of query.mock.calls.slice(0, 2)) {
      expect(sql).toMatch(/data->>'chainEventId'\s*=\s*\$1/);
      expect(sql).toMatch(/type\s*<>\s*'LICENSE_STATUS_RECHECK'/);
    }
    for (const [sql] of query.mock.calls.slice(2)) {
      expect(sql).toMatch(/data->>'licenseId'\s*=\s*\$1/);
      expect(sql).toMatch(/type\s*=\s*'LICENSE_EXPIRING'/);
    }
  });
});
