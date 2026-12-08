import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Server } from 'node:http';

import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import Redis from 'ioredis';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ActivationEnvelopeRecoveryService } from '../../../../../EmuKey/backend/src/modules/blockchain/application/activation-envelope-recovery.service.js';
import { ChainCommandRepository } from '../../../../../EmuKey/backend/src/modules/blockchain/infrastructure/chain-command.repository.js';
import { RedisActivationEnvelope } from '../../../../../EmuKey/backend/src/modules/blockchain/infrastructure/redis-activation-envelope.js';
import { CommerceService } from '../../../../../EmuKey/backend/src/modules/commerce-payment/application/commerce.service.js';
import { CommerceRepository } from '../../../../../EmuKey/backend/src/modules/commerce-payment/infrastructure/commerce.repository.js';
import { FakePaymentGateway } from '../../../../../EmuKey/backend/src/modules/commerce-payment/infrastructure/fake-payment.gateway.js';
import { IdentityService } from '../../../../../EmuKey/backend/src/modules/identity-access/identity.service.js';
import { NotificationRepository } from '../../../../../EmuKey/backend/src/modules/operations/infrastructure/notification.repository.js';
import { StatisticsService } from '../../../../../EmuKey/backend/src/modules/statistics/application/statistics.service.js';
import { StatisticsRepository } from '../../../../../EmuKey/backend/src/modules/statistics/infrastructure/statistics.repository.js';
import { StatisticsController } from '../../../../../EmuKey/backend/src/modules/statistics/presentation/statistics.controller.js';
import { planCommitment } from '../../../../../EmuKey/backend/src/platform/crypto/license-crypto.js';
import { seedBaseline } from '../../../../../EmuKey/backend/src/platform/database/seed-baseline.js';
import { ApiExceptionFilter } from '../../../../../EmuKey/backend/src/platform/http/api-exception.filter.js';

const adminId = '00000000-0000-4000-8000-000000000001';
const providerId = '00000000-0000-4000-8000-000000000002';
const returningCustomerId = '00000000-0000-4000-8000-000000000004';
const newCustomerId = '00000000-0000-4000-8000-000000000005';
const otherProviderId = '00000000-0000-4000-8000-000000000006';
const productId = '00000000-0000-4000-8000-000000000200';
const otherProductId = '00000000-0000-4000-8000-000000000201';
const starterPlanId = '00000000-0000-4000-8000-000000000301';
const professionalPlanId = '00000000-0000-4000-8000-000000000302';
const otherPlanId = '00000000-0000-4000-8000-000000000304';
const promotionId = '00000000-0000-4000-8000-000000000401';
const otherPromotionId = '00000000-0000-4000-8000-000000000402';
const webhookSecret = 'statistics-integration-secret';
const range = '?from=2025-12-08&to=2025-12-11';

describe('statistics reports on PostgreSQL', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let redisContainer: StartedRedisContainer | undefined;
  let pool: Pool | undefined;
  let redis: Redis | undefined;
  let app: INestApplication | undefined;
  let commerce: CommerceService;

  async function order(
    customerId: string, planId: string, status: 'paid' | 'pending' | 'cancelled', promotionCode?: string,
  ) {
    const customer = { sub: customerId, role: 'CUSTOMER' as const, sessionVersion: 1 };
    const order = await commerce.createOrder(customer, randomUUID(), undefined, {
      planId, ...(promotionCode ? { promotionCode } : {}),
    });
    if (status === 'cancelled') await commerce.cancelOrder(customer, order.id);
    if (status === 'paid') {
      const terms = await commerce.getServiceTerms(customer, order.id);
      await commerce.acceptServiceTerms(customer, order.id, { accepted: true, hash: terms.hash, version: terms.version });
      const checkout = await commerce.checkout(customer, order.id);
      const { rows: [clock] } = await pool!.query<{ at: Date }>('SELECT statement_timestamp() AS at');
      const payment = await commerce.ingestIpn({
        eventId: randomUUID(),
        providerReference: checkout.checkoutReference,
        amountVnd: order.priceVndSnapshot,
        occurredAt: clock!.at.toISOString(),
      }, webhookSecret);
      expect(payment.classification).toBe('MATCHED');
    }
    return order.id;
  }

  async function seedOrders(database: Pool) {
    const historical = await order(returningCustomerId, starterPlanId, 'paid');
    const firstDay = await order(newCustomerId, starterPlanId, 'paid', 'STATS-A');
    const lastDay = await order(returningCustomerId, professionalPlanId, 'paid');
    const afterRange = await order(newCustomerId, professionalPlanId, 'paid');
    const otherPaid = await order(newCustomerId, otherPlanId, 'paid', 'STATS-B');
    const pending = await order(newCustomerId, starterPlanId, 'pending', 'STATS-A');
    const cancelled = await order(returningCustomerId, starterPlanId, 'cancelled', 'STATS-A');
    const otherPending = await order(newCustomerId, otherPlanId, 'pending');

    // Commerce sets lifecycle timestamps from the DB clock. Backdate these test-only
    // fixtures after their real transitions and keep the CHECKs and payment effects enabled.
    const fixture = await database.connect();
    try {
      await fixture.query('BEGIN');
      await fixture.query('ALTER TABLE orders DISABLE TRIGGER trg_orders_immutable_snapshot');
      await fixture.query(`
        UPDATE orders o SET created_at = dates.created_at, payment_accepted_at = dates.paid_at
        FROM (VALUES
          ($1::uuid, '2025-12-07T16:00:00Z'::timestamptz, '2025-12-07T16:59:59.999999Z'::timestamptz),
          ($2, '2025-12-07T17:00:00Z', '2025-12-07T17:00:00Z'),
          ($3, '2025-12-07T16:59:59Z', '2025-12-11T16:59:59.999999Z'),
          ($4, '2025-12-11T16:00:00Z', '2025-12-11T17:00:00Z'),
          ($5, '2025-12-08T17:01:00Z', '2025-12-08T17:01:00Z'),
          ($6, '2025-12-10T17:00:00Z', NULL),
          ($7, '2025-12-10T17:00:00Z', NULL),
          ($8, '2025-12-10T17:00:00Z', NULL)
        ) AS dates(id, created_at, paid_at)
        WHERE o.id = dates.id`, [
        historical, firstDay, lastDay, afterRange, otherPaid, pending, cancelled, otherPending,
      ]);
      await fixture.query('SET CONSTRAINTS ALL IMMEDIATE');
      await fixture.query('ALTER TABLE orders ENABLE TRIGGER trg_orders_immutable_snapshot');
      await fixture.query('COMMIT');
    } catch (error) {
      await fixture.query('ROLLBACK');
      throw error;
    } finally {
      fixture.release();
    }
  }

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('pgvector/pgvector:pg15').start();
    redisContainer = await new RedisContainer('redis:8.2-alpine').start();
    redis = new Redis(redisContainer.getConnectionUrl());
    pool = new Pool({ connectionString: postgres.getConnectionUri() });
    await pool.query(await readFile('database/schema.sql', 'utf8'));
    await seedBaseline(pool, 'Statistics-test@123');

    const providerChainAddress = '0x0000000000000000000000000000000000000006';
    await pool.query(`
      INSERT INTO users (id, email, password_hash, display_name, role, status, customer_type, organization_name,
                         provider_chain_address, provider_chain_namespace, email_verified_at, created_at)
      VALUES ($1, 'statistics-provider@example.test', 'hash', 'Provider B', 'PROVIDER_ADMIN', 'ACTIVE',
              NULL, 'Organization B', $3, 'statistics-provider-b', NULL, '2025-12-07T17:00:00Z'),
             ($2, 'statistics-customer@example.test', 'hash', 'Customer B', 'CUSTOMER', 'ACTIVE',
              'INDIVIDUAL', NULL, NULL, NULL, '2025-12-08T17:00:00Z', '2025-12-08T17:00:00Z')`,
    [otherProviderId, newCustomerId, providerChainAddress]);
    await pool.query(`
      INSERT INTO products (id, provider_user_id, code, name, status, published_at)
      VALUES ($1, $2, 'STATS_OTHER', 'Product B', 'PUBLISHED', now())`, [otherProductId, otherProviderId]);
    const commitment = planCommitment({
      durationMonths: 1, entitlements: { desktop: true }, maxActiveDevices: 1, planId: otherPlanId,
      planVersion: 1, productId: otherProductId, providerChainAddress,
    });
    await pool.query(`
      INSERT INTO plans (id, product_id, code, version, name, duration_months, price_vnd,
                         max_active_devices, entitlements, plan_commitment, status, published_at)
      VALUES ($1, $2, 'STATS_OTHER', 1, 'Plan B', 1, 1180000, 1, '{"desktop":true}', decode($3, 'hex'), 'PUBLISHED', now())`,
    [otherPlanId, otherProductId, commitment.slice(2)]);
    await pool.query(`
      INSERT INTO promotions (id, provider_user_id, code, name, discount_type, discount_value, starts_at)
      VALUES ($1, $2, 'STATS-A', 'Promotion A', 'FIXED', 30000, '2025-12-01'),
             ($3, $4, 'STATS-B', 'Promotion B', 'FIXED', 10000, '2025-12-01')`,
    [promotionId, providerId, otherPromotionId, otherProviderId]);

    const envelopes = new RedisActivationEnvelope(redis, '00'.repeat(32));
    commerce = new CommerceService(
      new CommerceRepository(pool, 86_400, new NotificationRepository(pool)),
      new FakePaymentGateway(webhookSecret),
      envelopes,
      new ActivationEnvelopeRecoveryService(new ChainCommandRepository(pool), envelopes),
      {
        chainId: 11_155_111,
        contractAddress: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
        network: 'sepolia',
      },
    );
    await seedOrders(pool);

    const module = await Test.createTestingModule({
      controllers: [StatisticsController],
      providers: [
        StatisticsService, StatisticsRepository,
        { provide: Pool, useValue: pool },
        { provide: Redis, useValue: redis },
        { provide: ConfigService, useValue: new ConfigService({ STATISTICS_CACHE_TTL_SECONDS: 60 }) },
        { provide: IdentityService, useValue: { authenticate: (sub: string) => ({
          sub, sessionVersion: 1, role: sub === adminId ? 'SYSTEM_ADMIN' : 'PROVIDER_ADMIN',
        }) } },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new ApiExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    redis?.disconnect();
    await pool?.end();
    await Promise.all([postgres?.stop(), redisContainer?.stop()]);
  });

  function get(scope: string, actor: string, search = range) {
    return request(app!.getHttpServer() as Server).get(`/api/v1/${scope}/statistics${search}`)
      .set('Authorization', `Bearer ${actor}`).expect(200);
  }

  it('uses Vietnam days and separates each provider’s sales, first purchases and promotions', async () => {
    const { body } = await get('provider', providerId, `${range}&providerUserId=${otherProviderId}`);
    expect(body).toEqual({
      summary: {
        revenueVnd: 1170000, paidOrders: 2, averageOrderVnd: 585000, newCustomers: 1,
        activeLicenses: 0, discountTotalVnd: 30000, pendingOrders: 1, cancelledOrders: 1,
      },
      daily: [
        { date: '2025-12-08', revenueVnd: 270000, paidOrders: 1 },
        { date: '2025-12-09', revenueVnd: 0, paidOrders: 0 },
        { date: '2025-12-10', revenueVnd: 0, paidOrders: 0 },
        { date: '2025-12-11', revenueVnd: 900000, paidOrders: 1 },
      ],
      topProducts: [{ productId, productName: 'Emukey Desktop', revenueVnd: 1170000, paidOrders: 2 }],
      topPlans: [
        { planId: professionalPlanId, planName: 'Professional', revenueVnd: 900000, paidOrders: 1 },
        { planId: starterPlanId, planName: 'Starter', revenueVnd: 270000, paidOrders: 1 },
      ],
      promotions: [{ promotionId, code: 'STATS-A', usedCount: 2, discountTotalVnd: 60000 }],
    });
    const other = await get('provider', otherProviderId);
    expect(other.body.summary).toMatchObject({
      revenueVnd: 1170000, paidOrders: 1, newCustomers: 1, pendingOrders: 1, cancelledOrders: 0,
    });
    expect(other.body.topProducts.map((product: { productId: string }) => product.productId)).toEqual([otherProductId]);
    expect(other.body.promotions).toEqual([
      { promotionId: otherPromotionId, code: 'STATS-B', usedCount: 1, discountTotalVnd: 10000 },
    ]);
  });

  it('reports registrations and breaks provider and product revenue ties by ID', async () => {
    const { body } = await get('admin', adminId);
    expect(body.summary).toEqual({
      revenueVnd: 2340000, paidOrders: 3, averageOrderVnd: 780000, newCustomers: 1,
      newProviders: 1, activeProviders: 2, activeLicenses: 0, discountTotalVnd: 40000,
    });
    expect(body.daily).toEqual([
      { date: '2025-12-08', revenueVnd: 270000, paidOrders: 1, newCustomers: 0 },
      { date: '2025-12-09', revenueVnd: 1170000, paidOrders: 1, newCustomers: 1 },
      { date: '2025-12-10', revenueVnd: 0, paidOrders: 0, newCustomers: 0 },
      { date: '2025-12-11', revenueVnd: 900000, paidOrders: 1, newCustomers: 0 },
    ]);
    expect(body.topProviders).toEqual([
      { providerUserId: providerId, providerName: 'Emukey Demo Provider', revenueVnd: 1170000, paidOrders: 2 },
      { providerUserId: otherProviderId, providerName: 'Organization B', revenueVnd: 1170000, paidOrders: 1 },
    ]);
    expect(body.topProducts).toEqual([
      { productId, productName: 'Emukey Desktop', revenueVnd: 1170000, paidOrders: 2 },
      { productId: otherProductId, productName: 'Product B', revenueVnd: 1170000, paidOrders: 1 },
    ]);
  });

  it('serves cached sales after a payment and refreshes after deleting the key', async () => {
    const { rows: [dates] } = await pool!.query<{ from: string; to: string }>(`
      SELECT to_char(today - 1, 'YYYY-MM-DD') AS "from", to_char(today + 1, 'YYYY-MM-DD') AS "to"
      FROM (SELECT (statement_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS today) clock
    `);
    const { from, to } = dates!;
    const search = `?from=${from}&to=${to}`;
    const key = `stats:v1:provider:${providerId}:${from}:${to}`;

    const { body: initial } = await get('provider', providerId, search);
    await order(returningCustomerId, professionalPlanId, 'paid');

    const { body: cached } = await get('provider', providerId, search);
    expect(cached).toEqual(initial);
    expect(await redis!.del(key)).toBe(1);

    const { body: refreshed } = await get('provider', providerId, search);
    expect(refreshed.summary).toMatchObject({
      paidOrders: initial.summary.paidOrders + 1,
      revenueVnd: initial.summary.revenueVnd + 900000,
    });
  });
});
