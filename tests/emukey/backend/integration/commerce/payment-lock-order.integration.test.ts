import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Pool, type PoolClient } from 'pg';
import { vi } from 'vitest';
import { CommerceRepository } from '../../../../../EmuKey/backend/src/modules/commerce-payment/infrastructure/commerce.repository.js';
import { CommerceService } from '../../../../../EmuKey/backend/src/modules/commerce-payment/application/commerce.service.js';
import { FakePaymentGateway } from '../../../../../EmuKey/backend/src/modules/commerce-payment/infrastructure/fake-payment.gateway.js';
import { NotificationRepository } from '../../../../../EmuKey/backend/src/modules/operations/infrastructure/notification.repository.js';
import { seedBaseline } from '../../../../../EmuKey/backend/src/platform/database/seed-baseline.js';

const customer = { sub: '00000000-0000-4000-8000-000000000004', role: 'CUSTOMER', sessionVersion: 1 } as const;
const admin = { sub: '00000000-0000-4000-8000-000000000001', role: 'SYSTEM_ADMIN', sessionVersion: 1 } as const;
const planId = '00000000-0000-4000-8000-000000000301';
const chain = { chainId: 11_155_111, contractAddress: '0x5FbDB2315678afecb367f032d93F642f64180aa3', network: 'sepolia' } as const;
const webhookSecret = 'isolated-webhook-key';
const webhookApplication = 'payment_lock_order_webhook';

describe('payment webhook lock order', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let pool: Pool;
  let webhookPool: Pool;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('pgvector/pgvector:pg15').start();
    pool = new Pool({ connectionString: postgres.getConnectionUri() });
    webhookPool = new Pool({ connectionString: postgres.getConnectionUri(), application_name: webhookApplication });
    await pool.query(await readFile(resolve(process.cwd(), 'database/schema.sql'), 'utf8'));
    await seedBaseline(pool, 'Commerce-test@123');
  });

  afterAll(async () => {
    await Promise.all([pool?.end(), webhookPool?.end()]);
    await postgres?.stop();
  });

  it('waits on the locked order without holding the attempt, then preserves the cancelled order and receipt', async () => {
    const repository = new CommerceRepository(pool, 86_400, new NotificationRepository(pool));
    const service = new CommerceService(repository, new FakePaymentGateway(webhookSecret), {} as never, {} as never, chain);
    const order = await service.createOrder(customer, randomUUID(), undefined, { planId });
    const terms = await service.getServiceTerms(customer, order.id);
    await service.acceptServiceTerms(customer, order.id, { accepted: true, hash: terms.hash, version: terms.version });
    const checkout = await service.checkout(customer, order.id);

    const cancellationLocked = Promise.withResolvers<void>();
    const resumeCancellation = Promise.withResolvers<void>();
    const cancellationPool = {
      connect: async () => {
        const connection = await pool.connect();
        return {
          query: async (sql: string, parameters?: unknown[]) => {
            const result = await connection.query(sql, parameters);
            if (sql.includes('FOR NO KEY UPDATE')) {
              cancellationLocked.resolve();
              await resumeCancellation.promise;
            }
            return result;
          },
          release: () => connection.release(),
        } as PoolClient;
      },
    } as Pool;
    const canceller = new CommerceRepository(cancellationPool, 86_400, new NotificationRepository(pool));
    const webhook = new CommerceRepository(webhookPool, 86_400, new NotificationRepository(webhookPool));
    const cancellation = canceller.cancelOrder(customer.sub, order.id);
    let ingestion: ReturnType<CommerceRepository['ingestPayment']> | undefined;
    try {
      await Promise.race([cancellationLocked.promise, cancellation]);
      const event = {
        eventId: randomUUID(), amountVnd: order.priceVndSnapshot, protocolVersion: 1,
        providerReference: checkout.checkoutReference, occurredAt: new Date(), timingBasis: 'SANDBOX_RECEIPT',
      } as const;
      ingestion = webhook.ingestPayment(event, {}, {} as never, chain);
      void ingestion.catch(() => undefined);
      await vi.waitFor(async () => {
        const { rows: [blocked] } = await pool.query<{ query: string }>(
          `SELECT query FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock'`, [webhookApplication],
        );
        expect(blocked?.query).toBe('SELECT id FROM orders WHERE id = $1 FOR UPDATE');
      }, { timeout: 5_000, interval: 25 });
      // The attempt remains lockable while cancellation owns the order lock.
      await pool.query('SELECT id FROM payment_attempts WHERE id = $1 FOR UPDATE NOWAIT', [checkout.attemptId]);
      resumeCancellation.resolve();
      await expect(cancellation).resolves.toMatchObject({ orderStatus: 'CANCELLED' });
      const result = await ingestion;
      expect(result.classification).toBe('UNMATCHED');
      const { rows: [stored] } = await pool.query(
        `SELECT pt.review_status, pt.review_reason, pt.received_at < pa.superseded_at AS receipt_precedes_cancellation,
                pa.status AS attempt_status, o.order_status
         FROM payment_transactions pt JOIN orders o ON o.id = pt.order_id
         JOIN payment_attempts pa ON pa.id = pt.payment_attempt_id WHERE pt.id = $1`, [result.transactionId],
      );
      // PostgreSQL stamps the stored receipt on insert, after cancellation releases the order lock.
      expect(stored).toEqual({ review_status: 'OPEN', review_reason: 'PAYMENT_OUTSIDE_ACCEPTED_WINDOW',
        receipt_precedes_cancellation: false, attempt_status: 'SUPERSEDED', order_status: 'CANCELLED' });
      await expect(service.reviewPayment(admin, result.transactionId, {
        orderId: order.id, paymentAttemptId: checkout.attemptId, resolution: 'ACCEPT_AND_FULFILL', reason: 'Checked the sandbox receipt',
      })).rejects.toMatchObject({ status: 409, response: { code: 'SANDBOX_PAYMENT_OUTSIDE_ACCEPTED_WINDOW' } });
    } finally {
      resumeCancellation.resolve();
      await Promise.allSettled([cancellation, ingestion]);
    }
  });

  it('opens a review when the order lock delays an on-time provider payment past the IPN cutoff', async () => {
    const repository = new CommerceRepository(pool, 86_400, new NotificationRepository(pool));
    const service = new CommerceService(repository, new FakePaymentGateway(webhookSecret), {} as never, {} as never, chain);
    const order = await service.createOrder(customer, randomUUID(), undefined, { planId });
    const terms = await service.getServiceTerms(customer, order.id);
    await service.acceptServiceTerms(customer, order.id, { accepted: true, hash: terms.hash, version: terms.version });
    const checkout = await service.checkout(customer, order.id);

    const locker = await pool.connect();
    let ingestion: ReturnType<CommerceRepository['ingestPayment']> | undefined;
    try {
      // Shorten the fixture's deadlines after checkout and restore the snapshot guards before ingestion.
      await locker.query('BEGIN');
      await locker.query('SET CONSTRAINTS ALL IMMEDIATE');
      await locker.query('ALTER TABLE orders DISABLE TRIGGER trg_orders_immutable_snapshot');
      await locker.query('ALTER TABLE payment_attempts DISABLE TRIGGER trg_payment_attempts_immutable');
      const { rows: [fixture] } = await locker.query<{ occurred_at: Date; cutoff: string }>(
        `UPDATE orders o
         SET payment_due_at = date_trunc('milliseconds', GREATEST(pa.created_at, o.service_terms_accepted_at))
                              + interval '2 milliseconds',
             ipn_accept_until = clock_timestamp() + interval '4 seconds'
         FROM payment_attempts pa WHERE pa.id = $1 AND pa.order_id = o.id
         RETURNING o.payment_due_at - interval '1 millisecond' AS occurred_at, o.ipn_accept_until::text AS cutoff`,
        [checkout.attemptId],
      );
      await locker.query(`UPDATE payment_attempts pa SET expires_at = o.payment_due_at
        FROM orders o WHERE pa.id = $1 AND pa.order_id = o.id`, [checkout.attemptId]);
      await locker.query('ALTER TABLE payment_attempts ENABLE TRIGGER trg_payment_attempts_immutable');
      await locker.query('ALTER TABLE orders ENABLE TRIGGER trg_orders_immutable_snapshot');
      await locker.query('COMMIT');

      await locker.query('BEGIN');
      await locker.query('SELECT id FROM orders WHERE id = $1 FOR UPDATE', [order.id]);
      const webhook = new CommerceRepository(webhookPool, 86_400, new NotificationRepository(webhookPool));
      ingestion = webhook.ingestPayment({
        eventId: randomUUID(), amountVnd: order.priceVndSnapshot, protocolVersion: 1,
        providerReference: checkout.checkoutReference, occurredAt: fixture!.occurred_at, timingBasis: 'PROVIDER',
      }, {}, {} as never, chain);
      void ingestion.catch(() => undefined);
      await vi.waitFor(async () => {
        const { rows: [blocked] } = await pool.query<{ started_before_cutoff: boolean }>(
          `SELECT query_start < $2::timestamptz AS started_before_cutoff
           FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock'`,
          [webhookApplication, fixture!.cutoff],
        );
        expect(blocked?.started_before_cutoff).toBe(true);
      }, { timeout: 5_000, interval: 25 });
      await locker.query('SELECT pg_sleep_until($1::timestamptz)', [fixture!.cutoff]);
      await locker.query('ROLLBACK');

      const result = await ingestion;
      expect(result.classification).toBe('UNMATCHED');
      const { rows: [stored] } = await pool.query(
        `SELECT pt.classification, pt.review_status, pt.review_reason, pt.fulfillment_order_id,
                pt.received_at >= o.ipn_accept_until AS received_after_cutoff,
                pt.provider_occurred_at >= pa.created_at AND pt.provider_occurred_at >= o.service_terms_accepted_at
                  AND pt.provider_occurred_at < pa.expires_at AND pt.provider_occurred_at < o.payment_due_at AS provider_paid_on_time,
                pa.status AS attempt_status, o.order_status
         FROM payment_transactions pt JOIN orders o ON o.id = pt.order_id
         JOIN payment_attempts pa ON pa.id = pt.payment_attempt_id WHERE pt.id = $1`, [result.transactionId],
      );
      expect(stored).toEqual({ classification: 'UNMATCHED', review_status: 'OPEN',
        review_reason: 'PAYMENT_OUTSIDE_ACCEPTED_WINDOW', fulfillment_order_id: null, received_after_cutoff: true,
        provider_paid_on_time: true, attempt_status: 'PENDING', order_status: 'WAITING_PAYMENT' });
    } finally {
      try { await locker.query('ROLLBACK'); } finally { locker.release(); }
      await Promise.allSettled([ingestion]);
    }
  });
});
