import { EventEmitter } from 'node:events';
import { vi } from 'vitest';
import { CommerceRepository } from '../../../../EmuKey/backend/src/modules/commerce-payment/infrastructure/commerce.repository.js';
import { CommerceService } from '../../../../EmuKey/backend/src/modules/commerce-payment/application/commerce.service.js';
import { OrderTimeoutProcessor } from '../../../../EmuKey/backend/src/modules/commerce-payment/worker/order-timeout.processor.js';
import { ProviderHandoffService } from '../../../../EmuKey/backend/src/modules/licensing/application/provider-handoff.service.js';

import { decodeCursor, parsePagination } from '../../../../EmuKey/backend/src/platform/http/cursor-pagination.js';

describe('commerce SQL optimization', () => {
  it('only enriches renewals and uses an explicit, deterministic pending-renewal lookup', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const repository = new CommerceRepository({ query } as never, undefined, {} as never);
    await repository.findPendingRenewal('customer', 'license');
    const [sql, parameters] = query.mock.calls[0]!;
    expect(sql).toMatch(/FROM chain_commands\s+WHERE[^)]+o\.order_type = 'RENEWAL'/);
    expect(sql).toContain("o.order_status IN ('WAITING_SERVICE_TERMS_ACCEPTANCE', 'WAITING_PAYMENT', 'PAYMENT_ACCEPTED')");
    expect(sql).toContain("renewal.status IS DISTINCT FROM 'CONFIRMED'");
    expect(sql).toContain('ORDER BY o.created_at DESC, o.id DESC');
    expect(parameters).toEqual(['customer', 'license']);
  });

  it('returns a single rematched review and uses the order link for history', async () => {
    const review = { id: 'review', reviewStatus: 'RESOLVED' };
    const query = vi.fn().mockResolvedValueOnce({ rows: [{ id: review.id, review_status: review.reviewStatus }] })
      .mockResolvedValueOnce({ rows: [] });
    const repository = new CommerceRepository({ query } as never, undefined, {} as never);
    const getPaymentReview = vi.spyOn(repository, 'getPaymentReview');
    vi.spyOn(repository, 'paymentReviewEvidence').mockResolvedValue({ row: {
      selected_order_id: 'order', order_id: 'order', payment_attempt_id: 'attempt', review_status: 'RESOLVED',
      review_resolution: 'REMATCHED', review_reason: 'Reference checked',
    } } as never);
    const service = new CommerceService(repository, {} as never, {} as never, {} as never, {} as never);
    const actor = { sub: 'admin', role: 'SYSTEM_ADMIN', sessionVersion: 1 } as const;
    await expect(service.reviewPayment(actor, review.id, {
      orderId: 'order', paymentAttemptId: 'attempt', resolution: 'REMATCHED', reason: 'Reference checked',
    })).resolves.toMatchObject(review);
    expect(getPaymentReview).toHaveBeenCalledWith(review.id);
    expect(query.mock.calls[0]).toEqual([expect.stringMatching(/WHERE pt\.id\s*=\s*\$1/), [review.id]]);
    await repository.listPaymentHistory({ ...actor, role: 'CUSTOMER' }, parsePagination({}));
    expect(query.mock.calls[1]).toEqual([expect.stringContaining('pt.order_id IS NOT NULL'), ['admin', 501]]);
    expect(query.mock.calls[1]![0]).not.toContain('fulfillment_order_id');
  });

  it('passes precise cursors and combines the order filter with owner scope', async () => {
    const key = '2026-12-08T09:00:00.123456Z';
    const id = '00000000-0000-4000-8000-000000000021';
    const orderId = '00000000-0000-4000-8000-000000000031';
    const query = vi.fn().mockResolvedValueOnce({ rows: [
      { transaction_id: id, cursor_key: key, order_id: orderId },
      { transaction_id: '00000000-0000-4000-8000-000000000020' },
    ] }).mockResolvedValueOnce({ rows: [] });
    const repository = new CommerceRepository({ query } as never, undefined, {} as never);
    const actor = { role: 'CUSTOMER', sub: 'customer', sessionVersion: 1 } as const;
    const first = await repository.listPaymentHistory(actor, parsePagination({ limit: 1 }), orderId);
    expect(first.items).toEqual([expect.objectContaining({ transactionId: id, orderId })]);
    expect(first.items[0]).not.toHaveProperty('cursor_key');
    expect(decodeCursor(first.nextCursor)).toEqual({ k: key, id });

    await expect(repository.listPaymentHistory(actor, parsePagination({ limit: 1, cursor: first.nextCursor }), orderId))
      .resolves.toEqual({ items: [], nextCursor: null });
    const [sql, parameters] = query.mock.calls[1]!;
    expect(sql).toContain('o.customer_user_id = $1');
    expect(sql).toContain('pt.order_id = $2');
    expect(sql).toContain('(pt.received_at, pt.id) < ($3::timestamptz, $4::uuid)');
    expect(sql).toContain('ORDER BY pt.received_at DESC, pt.id DESC');
    expect(parameters).toEqual(['customer', orderId, key, id, 2]);
  });

  it('sends the review fan-out as one batch through the notification writer', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('FOR UPDATE')) return { rows: [{ review_status: 'OPEN' }] };
      if (sql.includes('CROSS JOIN users')) return { rows: [
        { user_id: 'admin', order_id: 'order', customer: false },
        { user_id: 'customer', order_id: 'order', customer: true },
      ] };
      if (sql.includes('WHERE pt.id = $1')) return { rows: [{ id: 'transaction' }] };
      return { rows: [] };
    });
    const client = { query, release: vi.fn() };
    const pool = { connect: async () => client };
    const notificationWriter = { enqueueInTransaction: vi.fn(), enqueueInboxBatchInTransaction: vi.fn() };
    const repo = new CommerceRepository(pool as never, undefined, notificationWriter as never);
    await repo.reviewPayment({ role: 'SYSTEM_ADMIN', sub: 'admin', sessionVersion: 1 }, 'transaction', {
      resolution: 'NO_ACTION', reason: 'Already reconciled',
    });
    expect(notificationWriter.enqueueInTransaction).not.toHaveBeenCalled();
    expect(notificationWriter.enqueueInboxBatchInTransaction).toHaveBeenCalledExactlyOnceWith(client, [
      expect.objectContaining({
        userId: 'admin', eventKey: 'payment-review:transaction:RESOLVED:admin',
        type: 'PAYMENT_REVIEW_RESOLVED', data: { transactionId: 'transaction', orderId: 'order' },
      }),
      expect.objectContaining({
        userId: 'customer', eventKey: 'payment-review:transaction:RESOLVED:customer',
        type: 'ORDER_PAYMENT_REVIEW_RESOLVED', data: { transactionId: 'transaction', orderId: 'order' },
      }),
    ]);
  });

  it('uses distinct deterministic expiry scans for the worker and customer reads', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ count: 2 }] });
    const repository = new CommerceRepository({ query } as never, undefined, {} as never);
    await expect(repository.cancelOverdueOrders()).resolves.toBe(2);
    await expect(repository.cancelOverdueOrders('customer')).resolves.toBe(2);
    const [[globalSql, globalParameters], [scopedSql, scopedParameters]] = query.mock.calls;
    expect(globalSql).not.toContain('customer_user_id');
    expect(globalParameters).toEqual([]);
    expect(scopedSql).toContain('AND customer_user_id = $1');
    expect(scopedParameters).toEqual(['customer']);
    for (const sql of [globalSql, scopedSql]) expect(sql).toContain('ORDER BY payment_due_at, id');
  });

  it('blocks an expired pending attempt and resumes a live one from the joined row', async () => {
    const row = {
      order_status: 'WAITING_PAYMENT', payment_due_at: new Date('2026-12-07T15:30:00Z'),
      checked_at: new Date('2026-12-07T15:00:00Z'), pending_attempt_id: 'attempt',
      pending_expires_at: new Date('2026-12-07T15:00:00Z'),
    };
    const query = vi.fn().mockResolvedValueOnce({ rows: [row] }).mockResolvedValueOnce({ rows: [{
      ...row, pending_expires_at: new Date('2026-12-07T15:15:00Z'),
    }] }).mockResolvedValueOnce({ rows: [{ ...row, has_blocking_attempt: true, has_open_review: true }] });
    const repository = new CommerceRepository({ query } as never, undefined, {} as never);
    await expect(repository.paymentRetryDecision('customer', 'order')).resolves.toMatchObject({ allowed: false, canResume: false, reason: 'ATTEMPT_PENDING' });
    await expect(repository.paymentRetryDecision('customer', 'order')).resolves.toMatchObject({ allowed: false, canResume: true });
    await expect(repository.paymentRetryDecision('customer', 'order')).resolves.toMatchObject({ allowed: false, reason: 'PAYMENT_REVIEW', customerNextAction: 'WAIT' });
    expect(query.mock.calls[0]![0]).toMatch(/status NOT IN \('PENDING', 'FAILED', 'EXPIRED'\)/);
    expect(query.mock.calls[0]![0]).toMatch(/LEFT JOIN payment_attempts .*status = 'PENDING'/);
    expect(query.mock.calls[0]![0]).not.toContain('json_agg');
  });

  it('re-registers the same scheduler on ready and removes the listener on shutdown', async () => {
    const redis = new EventEmitter();
    const upsertJobScheduler = vi.fn().mockResolvedValue(undefined);
    const processor = new OrderTimeoutProcessor({ upsertJobScheduler } as never, {} as never, redis as never);
    await processor.onModuleInit();
    redis.emit('ready');
    expect(upsertJobScheduler).toHaveBeenCalledTimes(2);
    expect(upsertJobScheduler.mock.calls[0]).toEqual(upsertJobScheduler.mock.calls[1]);
    processor.onModuleDestroy();
    redis.emit('ready');
    expect(upsertJobScheduler).toHaveBeenCalledTimes(2);
  });

  it('locks the order before the attempt and classifies against the insert statement clock', async () => {
    const query = vi.fn(async (sql: string, _parameters?: unknown[]) => {
      if (sql.includes('SELECT pa.id AS attempt_id')) {
        return { rows: [{ order_id: 'order', attempt_id: 'attempt' }] };
      }
      if (sql.startsWith('SELECT id FROM orders')) return { rows: [{ id: 'order' }], rowCount: 1 };
      if (sql.includes('WITH locked_attempt')) return { rows: [{
        matched_order_id: 'order', payment_attempt_id: 'attempt', payment_attempt_amount_vnd: 100,
        order_status: 'WAITING_PAYMENT', auto_cancelled: false, payment_attempt_status: 'PENDING',
      }] };
      if (sql.includes('INSERT INTO payment_transactions')) return { rows: [{ classification: 'UNMATCHED' }] };
      return { rows: [] };
    });
    const client = { query, release: vi.fn() };
    const repository = new CommerceRepository({ connect: async () => client } as never, undefined, {} as never);
    await expect(repository.ingestPayment({ eventId: 'incoming', amountVnd: 100, providerReference: 'reference',
      occurredAt: new Date(), protocolVersion: 1, timingBasis: 'SANDBOX_RECEIPT' }, {}, {} as never, {} as never))
      .resolves.toMatchObject({ classification: 'UNMATCHED' });
    const sql = query.mock.calls.map(([statement]) => statement);
    expect(sql[3]).toContain('SELECT pa.id AS attempt_id');
    expect(sql[4]).toBe('SELECT id FROM orders WHERE id = $1 FOR UPDATE');
    expect(sql[5]).toMatch(/WITH locked_attempt AS MATERIALIZED \([\s\S]*FOR UPDATE/);
    expect(sql.slice(0, 6).join('\n')).not.toContain('statement_timestamp()');
    expect(sql[6]).toContain('statement_timestamp()');
    expect(sql[6]).toContain('INSERT INTO payment_transactions');
    expect(sql[6]).toContain('RETURNING classification');
  });

  it.each([false, true])('reprobes changed integration versions outside a checkout transaction (expired=%s)', async (expired) => {
    const due = new Date('2026-12-07T15:30:00Z');
    const order = { provider_user_id: 'provider', provider_chain_address: 'address', fulfillment_mode: 'PROVIDER_HANDOFF',
      order_status: 'WAITING_PAYMENT', payment_due_at: due, price_vnd_snapshot: '100' };
    const retryRow = { ...order, checked_at: new Date('2026-12-07T15:00:00Z') };
    const integration = (version: number) => ({ provider_user_id: 'provider', status: 'ENABLED', config_version: version, verified_config_version: version });
    const find = vi.fn().mockResolvedValueOnce(integration(1)).mockResolvedValueOnce(integration(2));
    let inTransaction = false;
    const probe = vi.fn(async () => { expect(inTransaction).toBe(false); });
    const handoff = new ProviderHandoffService({} as never, { find } as never, {} as never,
      {} as never, { probe } as never, {} as never);
    const query = vi.fn(async (sql: string, _parameters?: unknown[]) => {
      if (sql === 'BEGIN') inTransaction = true;
      if (sql === 'COMMIT' || sql === 'ROLLBACK') inTransaction = false;
      if (sql.includes('FOR UPDATE OF o')) return { rows: [order] };
      if (sql.includes('FOR SHARE')) return { rows: [integration(2)] };
      if (sql.includes('has_blocking_attempt')) return { rows: [{ ...retryRow, checked_at: expired ? due : retryRow.checked_at,
        pending_attempt_id: 'attempt', pending_reference: 'original', pending_amount_vnd: '100', pending_expires_at: due }] };
      return { rows: [] };
    });
    const repository = new CommerceRepository({
      query: vi.fn(async (sql: string) => ({ rows: [sql.includes('has_blocking_attempt') ? retryRow : order] })),
      connect: async () => ({ query, release: vi.fn() }),
    } as never, undefined, {} as never, handoff);
    const checkout = repository.prepareCheckout('customer', 'order');
    if (expired) await expect(checkout).rejects.toThrow('ORDER_PAYMENT_EXPIRED');
    else await expect(checkout).resolves.toMatchObject({ attemptId: 'attempt', checkoutReference: 'original', existing: true });
    expect(probe.mock.calls).toEqual([[integration(1)], [integration(2)]]);
    const sql = query.mock.calls.map(([statement]) => statement);
    expect(sql.filter(statement => statement.includes('FOR SHARE'))).toHaveLength(2);
    expect(sql.filter(statement => statement.includes('has_blocking_attempt'))).toHaveLength(1);
    expect(sql.some(statement => statement.includes('INSERT INTO payment_attempts'))).toBe(false);
  });
});
