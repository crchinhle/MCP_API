import { NotificationRepository } from '../../../../../EmuKey/backend/src/modules/operations/infrastructure/notification.repository.js';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { NotFoundException, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { Server } from 'node:http';
import { CommerceController, PaymentController } from '../../../../../EmuKey/backend/src/modules/commerce-payment/presentation/commerce.controller.js';
import { IdentityService } from '../../../../../EmuKey/backend/src/modules/identity-access/identity.service.js';
import type { AuthPrincipal } from '../../../../../EmuKey/backend/src/modules/identity-access/identity.types.js';
import { parsePagination } from '../../../../../EmuKey/backend/src/platform/http/cursor-pagination.js';
import { ApiExceptionFilter } from '../../../../../EmuKey/backend/src/platform/http/api-exception.filter.js';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import { EstimateGasExecutionError, ExecutionRevertedError, HttpRequestError } from 'viem';

import { ActivationEnvelopeRecoveryService } from '../../../../../EmuKey/backend/src/modules/blockchain/application/activation-envelope-recovery.service.js';
import { ChainCommandService } from '../../../../../EmuKey/backend/src/modules/blockchain/application/chain-command.service.js';
import { ChainCommandRepository } from '../../../../../EmuKey/backend/src/modules/blockchain/infrastructure/chain-command.repository.js';
import { RedisActivationEnvelope } from '../../../../../EmuKey/backend/src/modules/blockchain/infrastructure/redis-activation-envelope.js';
import { CommerceService } from '../../../../../EmuKey/backend/src/modules/commerce-payment/application/commerce.service.js';
import { CommerceRepository } from '../../../../../EmuKey/backend/src/modules/commerce-payment/infrastructure/commerce.repository.js';
import { FakePaymentGateway } from '../../../../../EmuKey/backend/src/modules/commerce-payment/infrastructure/fake-payment.gateway.js';
import { SePayPaymentGateway } from '../../../../../EmuKey/backend/src/modules/commerce-payment/infrastructure/sepay-payment.gateway.js';
import { SePayVietQrGateway } from '../../../../../EmuKey/backend/src/modules/commerce-payment/infrastructure/sepay-viet-qr.gateway.js';
import { seedBaseline } from '../../../../../EmuKey/backend/src/platform/database/seed-baseline.js';
import { CatalogAdminService } from '../../../../../EmuKey/backend/src/modules/catalog/application/catalog-admin.service.js';
import { CatalogAdminRepository } from '../../../../../EmuKey/backend/src/modules/catalog/infrastructure/catalog-admin.repository.js';
import { ChainEventRepository } from '../../../../../EmuKey/backend/src/modules/blockchain/infrastructure/chain-event.repository.js';
import { ChainIndexerCheckpointRepository } from '../../../../../EmuKey/backend/src/modules/blockchain/infrastructure/chain-indexer-checkpoint.repository.js';
import { providerNamespaceDigest } from '../../../../../EmuKey/backend/src/platform/crypto/license-crypto.js';
import { randomUUID } from 'node:crypto';
import { PromotionsService } from '../../../../../EmuKey/backend/src/modules/promotions/application/promotions.service.js';
import { PromotionsRepository } from '../../../../../EmuKey/backend/src/modules/promotions/infrastructure/promotions.repository.js';

describe('customer commerce and payment flow', () => {
  it('keeps test checkout pending until the authenticated bank webhook and fulfills exactly once', async () => {
    const commands: string[][] = [];
    const qr = new SePayVietQrGateway({ environment: 'sandbox', accountNumber: '1234567890', bank: 'ACB',
      webhookKey: 'isolated-test-bank-webhook-key', webAppUrl: 'https://demo.test', simulation: {
        bankAccountXid: randomUUID(), buyerIds: [customer.sub, otherCustomer.sub],
      } }, redis, async args => { commands.push(args); });
    const envelopes = new RedisActivationEnvelope(redis, '00'.repeat(32));
    const checkoutService = new CommerceService(new CommerceRepository(pool, 86_400, new NotificationRepository(pool)),
      new FakePaymentGateway(webhookSecret), envelopes, new ActivationEnvelopeRecoveryService(new ChainCommandRepository(pool), envelopes),
      { chainId: 11155111, contractAddress: '0x5FbDB2315678afecb367f032d93F642f64180aa3', network: 'sepolia' }, undefined, qr);
    const module = await Test.createTestingModule({ controllers: [CommerceController, PaymentController], providers: [
      { provide: CommerceService, useValue: checkoutService },
      { provide: IdentityService, useValue: { authenticate: (token: string) => token === 'owner' ? customer : otherCustomer } },
    ] }).compile();
    const app = module.createNestApplication();
    await app.init();
    const http = request(app.getHttpServer() as Server);
    try {
      const order = await service.createOrder(customer, randomUUID(), undefined, { planId });
      await acceptTerms(order.id);
      const checkout = () => http.post(`/orders/${order.id}/checkout`).auth('owner', { type: 'bearer' })
        .set('X-Checkout-Presentation', 'web').expect(200);
      const { body: session } = await checkout();
      expect(session).toMatchObject({ checkoutMethod: 'VIETQR', vietQr: { mode: 'sandbox', canSimulate: true } });
      expect((await checkout()).body).toEqual(session);
      await http.post(`/orders/${order.id}/checkout`).auth('owner', { type: 'bearer' }).expect(409);
      const simulationUrl = `/orders/${order.id}/payment-attempts/${session.attemptId}/simulate`;
      await http.post(simulationUrl).expect(401);
      await http.post(simulationUrl).auth('other', { type: 'bearer' }).expect(404);
      await Promise.all([1, 2].map(() => http.post(simulationUrl).auth('owner', { type: 'bearer' }).expect(204)));
      expect(commands).toHaveLength(1);
      expect(commands[0]).toContain(session.checkoutReference);
      expect(commands[0]).toContain(String(order.priceVndSnapshot));
      expect((await service.findOrder(customer, order.id)).orderStatus).toBe('WAITING_PAYMENT');

      const payload = { id: 98888, gateway: 'ACB', transactionDate: '2026-12-03 09:30:04',
        accountNumber: '1234567890', transferType: 'in', transferAmount: order.priceVndSnapshot,
        code: session.checkoutReference, referenceCode: 'BANK-1' };
      await http.post('/payments/sepay-bank/webhook').send(payload).expect(401);
      await http.post('/payments/ipn').set('x-secret-key', webhookSecret).send({
        amountVnd: order.priceVndSnapshot, occurredAt: new Date().toISOString(), eventId: randomUUID(), providerReference: session.checkoutReference,
      }).expect(400);
      for (const _ of [1, 2]) {
        const result = await http.post('/payments/sepay-bank/webhook').set('Authorization', 'Apikey isolated-test-bank-webhook-key').send(payload).expect(200);
        expect(result.body).toEqual({ success: true });
      }
      expect((await service.findOrder(customer, order.id)).orderStatus).toBe('PAYMENT_ACCEPTED');
      const { rows: [counts] } = await pool.query(`SELECT
        (SELECT count(*)::int FROM licenses WHERE origin_order_id = $1) AS licenses,
        (SELECT count(*)::int FROM chain_commands WHERE order_id = $1) AS commands`, [order.id]);
      expect(counts).toEqual({ licenses: 1, commands: 1 });
      await http.post(simulationUrl).auth('owner', { type: 'bearer' }).expect(404);
    } finally {
      await app.close();
    }
  });

  it('snapshots custom quantity, term and buyer; preserves them through payment and renewal', async () => {
    const key = randomUUID();
    const selection = { planId, deviceQuantity: 4, durationMonths: 3 };
    const order = await service.createOrder(customer, key, undefined, selection);
    expect(order).toMatchObject({ priceVndSnapshot: 3600000, maxActiveDevicesSnapshot: 4, durationMonthsSnapshot: 3,
      purchaseSnapshot: { buyerName: 'Emukey Demo Customer', buyerEmail: 'customer@example.test', basePriceVnd: 300000 } });
    expect((await service.createOrder(customer, key, undefined, selection)).id).toBe(order.id);
    await expect(service.createOrder(customer, key, undefined, { ...selection, deviceQuantity: 5 })).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_CONFLICT' } });
    await expect(service.createOrder(customer, key, undefined, { planId })).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_CONFLICT' } });
    const base = (await pool.query('SELECT plan_commitment FROM plans WHERE id=$1', [planId])).rows[0];
    expect(order.planCommitmentSnapshot).not.toBe(`0x${base.plan_commitment.toString('hex')}`);
    await expect(pool.query("UPDATE orders SET purchase_snapshot='{}' WHERE id=$1", [order.id])).rejects.toThrow();
    await acceptTerms(order.id);
    const checkout = await service.checkout(customer, order.id);
    const paymentTime = await pool.query<{ at: Date }>("SELECT created_at + interval '1 millisecond' AS at FROM payment_attempts WHERE id=$1", [checkout.attemptId]);
    const paid = await service.ingestIpn({ amountVnd: 3600000, eventId: randomUUID(), occurredAt: paymentTime.rows[0]!.at.toISOString(), providerReference: checkout.checkoutReference }, webhookSecret);
    expect(paid.classification).toBe('MATCHED');
    const license = (await pool.query('SELECT * FROM licenses WHERE origin_order_id=$1', [order.id])).rows[0];
    expect(license.max_active_devices).toBe(4);
    expect(`0x${license.plan_commitment.toString('hex')}`).toBe(order.planCommitmentSnapshot);
    const preview = await service.renewalPreview(customer, license.id);
    expect(preview).toMatchObject({ durationMonths: 3, priceVnd: 3600000 });
  });

  it('routes a payment immediately before checkout creation to review', async () => {
    const order = await service.createOrder(customer, randomUUID(), undefined, { planId });
    await acceptTerms(order.id);
    const checkout = await service.checkout(customer, order.id);
    const {
      rows: [boundary],
    } = await pool.query<{ occurred_at: Date }>(
      `SELECT date_trunc('milliseconds', created_at - interval '1 microsecond') AS occurred_at
       FROM payment_attempts WHERE id = $1`,
      [checkout.attemptId],
    );

    const result = await service.ingestIpn({
      amountVnd: order.priceVndSnapshot,
      eventId: randomUUID(),
      occurredAt: boundary!.occurred_at.toISOString(),
      providerReference: checkout.checkoutReference,
    }, webhookSecret);
    expect(result.classification).toBe('UNMATCHED');
    const stored = await pool.query('SELECT review_reason FROM payment_transactions WHERE id=$1', [result.transactionId]);
    expect(stored.rows[0].review_reason).toBe('PAYMENT_OUTSIDE_ACCEPTED_WINDOW');
    expect((await service.findOrder(customer, order.id)).licenseId).toBeNull();
  });

  it('records refund evidence explicitly and never accepts an amount mismatch by an ambiguous status', async () => {
    const order = await service.createOrder(customer, randomUUID(), undefined, { planId });
    const terms = await service.getServiceTerms(customer, order.id);
    await service.acceptServiceTerms(customer, order.id, { accepted: true, version: terms.version, hash: terms.hash });
    const attempt = await service.checkout(customer, order.id);
    const occurred = await pool.query('SELECT statement_timestamp() AS at');
    const payment = await service.ingestIpn({ amountVnd: order.priceVndSnapshot + 1, eventId: randomUUID(), occurredAt: occurred.rows[0].at.toISOString(), providerReference: attempt.checkoutReference }, webhookSecret);
    await expect(service.reviewPayment(admin, payment.transactionId, { resolution: 'ACCEPT_AND_FULFILL', orderId: order.id, paymentAttemptId: attempt.attemptId, reason: 'Not eligible' })).rejects.toBeDefined();
    const result = await service.reviewPayment(admin, payment.transactionId, { resolution: 'REFUND_CONFIRMED', refundReference: 'BANK-REFUND-1', reason: 'Refund confirmed by bank' });
    expect(result).toMatchObject({ reviewStatus: 'RESOLVED', reviewResolution: 'REFUND_CONFIRMED' });
    const stored = await pool.query('SELECT review_evidence FROM payment_transactions WHERE id=$1', [payment.transactionId]);
    expect(stored.rows[0].review_evidence).toMatchObject({ refundReference: 'BANK-REFUND-1' });
    expect((await service.findOrder(customer, order.id)).licenseId).toBeNull();
    await expect(pool.query("UPDATE payment_transactions SET review_evidence='{}'::jsonb WHERE id=$1", [payment.transactionId])).rejects.toThrow('Review evidence');
    await expect(service.reviewPayment(admin, payment.transactionId, { resolution: 'REFUND_CONFIRMED', refundReference: 'BANK-REFUND-1', reason: 'Refund confirmed by bank' })).resolves.toMatchObject({ reviewResolution: 'REFUND_CONFIRMED' });
    await expect(service.reviewPayment(admin, payment.transactionId, { resolution: 'NO_ACTION', reason: 'Changed decision' })).rejects.toBeDefined();
  });

  it('rematches one verified transfer exactly once under simultaneous admin resolutions', async () => {
    const order = await service.createOrder(customer, randomUUID(), undefined, { planId });
    await acceptTerms(order.id);
    const checkout = await service.checkout(customer, order.id);
    const at = (await pool.query('SELECT statement_timestamp() AS at')).rows[0].at.toISOString();
    const payment = await service.ingestIpn({ amountVnd: order.priceVndSnapshot, eventId: randomUUID(), occurredAt: at, providerReference: 'unknown-reference' }, webhookSecret);
    const input = { resolution: 'REMATCHED' as const, orderId: order.id, paymentAttemptId: checkout.attemptId, reason: 'Bank reference verified against original transfer' };
    const results = await Promise.allSettled([service.reviewPayment(admin, payment.transactionId, input), service.reviewPayment(admin, payment.transactionId, input)]);
    expect(results.filter((result) => result.status === 'fulfilled').length).toBeGreaterThan(0);
    expect((await pool.query('SELECT count(*)::int AS count FROM licenses WHERE origin_order_id=$1', [order.id])).rows[0].count).toBe(1);
    expect((await pool.query('SELECT count(*)::int AS count FROM chain_commands WHERE order_id=$1', [order.id])).rows[0].count).toBe(1);
    expect((await service.findOrder(customer, order.id)).orderStatus).toBe('PAYMENT_ACCEPTED');
    await expect(service.reviewPayment(admin, payment.transactionId, input)).resolves.toMatchObject({ reviewResolution: 'REMATCHED' });
  });
  let postgres: StartedPostgreSqlContainer;
  let redisContainer: StartedRedisContainer;
  let pool: Pool;
  let redis: Redis;
  let service: CommerceService;
  const customer = { role: 'CUSTOMER' as const, sessionVersion: 1, sub: '00000000-0000-4000-8000-000000000004' };
  const otherCustomer = { ...customer, sub: '00000000-0000-4000-8000-000000000099' };
  const planId = '00000000-0000-4000-8000-000000000301';
  const webhookSecret = 'commerce-integration-secret';
  const admin = { role: 'SYSTEM_ADMIN' as const, sessionVersion: 1, sub: '00000000-0000-4000-8000-000000000001' };
  function sandboxService(receiptTiming: boolean) {
    const envelopes = new RedisActivationEnvelope(redis, '00'.repeat(32));
    return new CommerceService(new CommerceRepository(pool, 86_400, new NotificationRepository(pool)), new SePayPaymentGateway({ environment: 'sandbox', merchantId: 'test', secretKey: webhookSecret, webAppUrl: 'https://demo.test', sandboxReceiptTiming: receiptTiming }), envelopes, new ActivationEnvelopeRecoveryService(new ChainCommandRepository(pool), envelopes), { chainId: 11155111, contractAddress: '0x5FbDB2315678afecb367f032d93F642f64180aa3', network: 'sepolia' });
  }
  function sandboxPayload(reference: string, amount: number, eventId: string) {
    return { notification_type: 'ORDER_PAID', order: { order_amount: String(amount), order_currency: 'VND', order_invoice_number: reference, order_status: 'CAPTURED' }, transaction: { id: eventId, transaction_amount: String(amount), transaction_currency: 'VND', transaction_id: `bank-${eventId}`, transaction_status: 'APPROVED', transaction_type: 'PAYMENT', transaction_date: '2025-09-01 00:00:15' } };
  }

  async function acceptTerms(orderId: string) {
    const terms = await service.getServiceTerms(customer, orderId);
    return service.acceptServiceTerms(customer, orderId, {
      accepted: true, hash: terms.hash, version: terms.version,
    });
  }

  beforeAll(async () => {
    [postgres, redisContainer] = await Promise.all([
      new PostgreSqlContainer('pgvector/pgvector:pg15')
        .withDatabase('emukey_commerce_test')
        .withUsername('emukey')
        .withPassword('test-password')
        .start(),
      new RedisContainer('redis:8.2-alpine').start(),
    ]);
    pool = new Pool({ connectionString: postgres.getConnectionUri() });
    const schema = await readFile(resolve(process.cwd(), 'database/schema.sql'), 'utf8');
    await pool.query(schema);
    await seedBaseline(pool, 'Commerce-test@123');
    redis = new Redis(redisContainer.getConnectionUrl());
    const envelopes = new RedisActivationEnvelope(redis, '00'.repeat(32));
    service = new CommerceService(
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
  }, 120_000);

  const providerUserId = '00000000-0000-4000-8000-000000000002';
  const productId = '00000000-0000-4000-8000-000000000200';

  it('quotes customized pricing and accepts exactly the discounted amount through SePay', async () => {
    const promotions = new PromotionsService(new PromotionsRepository(pool));
    const offer = await promotions.create(providerUserId, {
      code: 'sepay_25', name: 'Giảm 25%', discountType: 'PERCENT', discountValue: 25,
      productId, planId, appliesTo: 'NEW_PURCHASE', isPublic: true,
    });
    expect(offer).toMatchObject({ code: 'SEPAY_25', usedCount: 0 });
    expect(await promotions.listForProduct(productId)).toContainEqual({
      code: 'SEPAY_25', name: 'Giảm 25%', description: null, discountType: 'PERCENT', discountValue: 25,
      maxDiscountVnd: null, minOrderVnd: 0, planId, appliesTo: 'NEW_PURCHASE', endsAt: null,
    });
    const checkoutService = sandboxService(true);
    const selection = { planId, deviceQuantity: 2, durationMonths: 3 };
    const quote = await checkoutService.quotePromotion(customer, { ...selection, code: 'sepay_25' });
    expect(quote).toEqual({ code: 'SEPAY_25', listPriceVnd: 1_800_000, discountVnd: 450_000, payableVnd: 1_350_000,
      promotion: { name: 'Giảm 25%', discountType: 'PERCENT', discountValue: 25 } });
    await expect(checkoutService.quotePromotion(customer, { ...selection, code: 'ABSENT' }))
      .rejects.toMatchObject({ status: 422, response: { code: 'PROMOTION_NOT_FOUND', message: 'Không tìm thấy mã khuyến mãi.' } });

    const undiscounted = await checkoutService.createOrder(customer, randomUUID(), undefined, selection);
    const order = await checkoutService.createOrder(customer, randomUUID(), undefined, { ...selection, promotionCode: 'sepay_25' });
    expect(order).toMatchObject({ priceVndSnapshot: quote.payableVnd, listPriceVnd: quote.listPriceVnd,
      discountVnd: quote.discountVnd, promotionCode: quote.code, planCommitmentSnapshot: undiscounted.planCommitmentSnapshot,
      purchaseSnapshot: undiscounted.purchaseSnapshot });
    await acceptTerms(order.id);
    const checkout = await checkoutService.checkout(customer, order.id);
    expect(checkout.amountVnd).toBe(quote.payableVnd);
    await expect(checkoutService.ingestIpn(sandboxPayload(checkout.checkoutReference, quote.listPriceVnd, randomUUID()), webhookSecret))
      .resolves.toMatchObject({ classification: 'AMOUNT_MISMATCH' });
    await expect(checkoutService.ingestIpn(sandboxPayload(checkout.checkoutReference, quote.payableVnd, randomUUID()), webhookSecret))
      .resolves.toMatchObject({ classification: 'MATCHED' });
    await expect(checkoutService.findOrder(customer, order.id)).resolves.toMatchObject({
      orderStatus: 'PAYMENT_ACCEPTED', priceVndSnapshot: quote.payableVnd, listPriceVnd: quote.listPriceVnd,
      discountVnd: quote.discountVnd, promotionCode: quote.code,
    });
    expect((await pool.query("SELECT payload->>'planCommitment' AS commitment FROM chain_commands WHERE order_id = $1", [order.id])).rows)
      .toEqual([{ commitment: order.planCommitmentSnapshot }]);
    expect(await promotions.listForProvider(providerUserId)).toContainEqual(expect.objectContaining({
      id: offer.id, usedCount: 1, discountTotalVnd: quote.discountVnd,
    }));
  });

  it('serializes the last promotion use, returns cancelled uses and counts idempotent retries once', async () => {
    const buyer = { ...customer, sub: randomUUID() };
    await pool.query(`INSERT INTO users (id, email, password_hash, display_name, role, status, customer_type, email_verified_at)
      VALUES ($1,$2,'hash','Promotion buyer','CUSTOMER','ACTIVE','INDIVIDUAL',now())`,
    [buyer.sub, `promotion-${buyer.sub}@example.test`]);
    const promotions = new PromotionsService(new PromotionsRepository(pool));
    const offer = await promotions.create(providerUserId, {
      code: 'one-use', name: 'Một lượt', discountType: 'FIXED', discountValue: 10_000, usageLimit: 1,
    });
    const attempts = [customer, buyer].map((actor) => ({ actor, key: randomUUID() }));
    const create = ({ actor, key }: typeof attempts[number], promotionCode = offer.code) =>
      service.createOrder(actor, key, undefined, { planId, promotionCode });
    const results = await Promise.allSettled(attempts.map((attempt) => create(attempt)));
    const winner = results.findIndex((result) => result.status === 'fulfilled');
    const loser = results.findIndex((result) => result.status === 'rejected');
    expect(winner).toBeGreaterThanOrEqual(0);
    expect(loser).toBeGreaterThanOrEqual(0);
    expect(results[loser]).toMatchObject({ reason: { status: 422, response: { code: 'PROMOTION_USAGE_EXHAUSTED' } } });
    const success = results[winner] as PromiseFulfilledResult<Awaited<ReturnType<typeof create>>>;
    const order = await create(attempts[winner]!, 'one-use');
    expect(order.id).toBe(success.value.id);
    expect((await pool.query('SELECT count(*)::int AS used FROM orders WHERE promotion_id = $1', [offer.id])).rows).toEqual([{ used: 1 }]);
    await service.cancelOrder(attempts[winner]!.actor, order.id);
    await expect(create(attempts[loser]!)).resolves.toMatchObject({ discountVnd: 10_000, promotionCode: offer.code });
  });

  it('enforces per-customer limits and provider ownership on promotion writes', async () => {
    const promotions = new PromotionsService(new PromotionsRepository(pool));
    const foreignProvider = randomUUID();
    await pool.query(`INSERT INTO users (id,email,password_hash,display_name,role,status,organization_name,provider_chain_namespace)
      VALUES ($1,$2,'hash','Other provider','PROVIDER_ADMIN','ACTIVE','Other provider',$3)`,
    [foreignProvider, `provider-${foreignProvider}@example.test`, `promo-${foreignProvider}`]);
    const offer = await promotions.create(providerUserId, {
      code: 'per-customer', name: 'Một lượt mỗi khách', discountType: 'FIXED', discountValue: 5_000, perCustomerLimit: 1,
    });
    await expect(promotions.update(offer.id, foreignProvider, { status: 'PAUSED' })).rejects.toMatchObject({ status: 404 });
    await expect(promotions.create(foreignProvider, {
      code: offer.code, name: offer.name, discountType: 'FIXED', discountValue: 5_000, productId,
    })).rejects.toMatchObject({ status: 422, response: { code: 'PROMOTION_NOT_APPLICABLE' } });
    await expect(promotions.update(offer.id, providerUserId, { discountType: 'PERCENT', discountValue: 101 }))
      .rejects.toMatchObject({ status: 422, response: { code: 'PROMOTION_INVALID_CONFIGURATION' } });
    await service.createOrder(customer, randomUUID(), undefined, { planId, promotionCode: offer.code });
    await expect(service.createOrder(customer, randomUUID(), undefined, { planId, promotionCode: offer.code }))
      .rejects.toMatchObject({ status: 422, response: { code: 'PROMOTION_CUSTOMER_LIMIT' } });
    await expect(promotions.updateStatus(offer.id, 'PAUSED')).resolves.toMatchObject({ status: 'PAUSED' });
    await expect(service.quotePromotion(customer, { planId, code: offer.code }))
      .rejects.toMatchObject({ status: 422, response: { code: 'PROMOTION_INACTIVE' } });
  });

  it('pages equally timestamped orders and payments, with owner-scoped order filtering', async () => {
    const buyer = { ...customer, sub: randomUUID() };
    const outsider = { ...customer, sub: randomUUID() };
    await pool.query(`INSERT INTO users (id, email, password_hash, display_name, role, status, email_verified_at)
      SELECT id, id::text || '@example.test', 'hash', 'Pagination buyer', 'CUSTOMER', 'ACTIVE', now()
      FROM unnest($1::uuid[]) AS buyers(id)`, [[buyer.sub, outsider.sub]]);
    const template = await service.createOrder(outsider, randomUUID(), undefined, { planId });
    const { rows: orders } = await pool.query<{ id: string }>(`
      WITH inserted AS (
        INSERT INTO orders (order_number, idempotency_key, customer_user_id, provider_user_id,
          product_id, plan_id, order_type, provider_name_snapshot, product_name_snapshot, plan_name_snapshot,
          plan_version_snapshot, price_vnd_snapshot, duration_months_snapshot, max_active_devices_snapshot,
          entitlements_snapshot, plan_commitment_snapshot, purchase_snapshot, payment_due_at, ipn_accept_until,
          service_terms_version_snapshot, service_terms_hash_snapshot, service_terms_content_snapshot)
        SELECT 'CURSOR-' || gen_random_uuid(), gen_random_uuid(), $2, o.provider_user_id,
          o.product_id, o.plan_id, o.order_type, o.provider_name_snapshot, o.product_name_snapshot, o.plan_name_snapshot,
          o.plan_version_snapshot, o.price_vnd_snapshot, o.duration_months_snapshot, o.max_active_devices_snapshot,
          o.entitlements_snapshot, o.plan_commitment_snapshot, o.purchase_snapshot, o.payment_due_at, o.ipn_accept_until,
          o.service_terms_version_snapshot, o.service_terms_hash_snapshot, o.service_terms_content_snapshot
        FROM orders o CROSS JOIN generate_series(1, 4) WHERE o.id = $1
        RETURNING id, created_at
      ) SELECT id FROM inserted ORDER BY created_at DESC, id DESC`, [template.id, buyer.sub]);

    const { rows: payments } = await pool.query<{ id: string; order_id: string }>(`
      WITH inserted AS (
        INSERT INTO payment_transactions (provider_event_id, order_id, amount_minor, classification,
          review_status, review_reason, provider_occurred_at, raw_payload)
        SELECT gen_random_uuid()::text, id, 100, 'UNMATCHED', 'OPEN', 'Pagination fixture', statement_timestamp(), '{}'::jsonb
        FROM unnest($1::uuid[]) AS orders(id)
        RETURNING id, order_id, received_at
      ) SELECT id, order_id FROM inserted ORDER BY received_at DESC, id DESC`,
    [[...orders.map(({ id }) => id), template.id]]);

    // Both insert statements stamp all their rows with one statement_timestamp().
    const module = await Test.createTestingModule({
      controllers: [CommerceController, PaymentController],
      providers: [
        { provide: CommerceService, useValue: service },
        { provide: IdentityService, useValue: { authenticate: () => buyer } },
      ],
    }).compile();
    const app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new ApiExceptionFilter());
    await app.init();
    try {
      const http = request(app.getHttpServer() as Server);
      async function checkPages(path: string, key: string, ids: string[]) {
        const get = (query: Record<string, unknown>) => http.get(`/api/v1/${path}`)
          .auth('owner', { type: 'bearer' }).query({ limit: 2, ...query }).expect(200);
        const first = await get({});
        expect(first.headers['x-next-cursor']).toEqual(expect.any(String));
        const next = await get({ cursor: first.headers['x-next-cursor'] });
        expect(first.body.map((row: Record<string, string>) => row[key])).toEqual(ids.slice(0, 2));
        expect(next.body.map((row: Record<string, string>) => row[key])).toEqual(ids.slice(2));
        expect(next.headers['x-next-cursor']).toBeUndefined();
      }
      await checkPages('orders', 'id', orders.map(({ id }) => id));
      const ownedPayments = payments.filter(({ order_id }) => order_id !== template.id);
      await checkPages('payments/history', 'transactionId', ownedPayments.map(({ id }) => id));
      const own = ownedPayments[0]!;
      const history = (orderId: string) => http.get('/api/v1/payments/history')
        .auth('owner', { type: 'bearer' }).query({ orderId }).expect(200);
      expect((await history(own.order_id)).body).toEqual([
        expect.objectContaining({ transactionId: own.id, orderId: own.order_id }),
      ]);
      expect((await history(template.id)).body).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('enforces payment review roles, validation, fulfillment gates and concurrent replay through HTTP', async () => {
    const secondAdmin = { ...admin, sub: randomUUID() };
    await pool.query("INSERT INTO users(id,email,password_hash,display_name,role,status) VALUES ($1,$2,'hash','Review admin','SYSTEM_ADMIN','ACTIVE')", [secondAdmin.sub, `review-${secondAdmin.sub}@example.test`]);
    const actors: Record<string, AuthPrincipal> = { customer, admin, secondAdmin,
      provider: { ...customer, role: 'PROVIDER_ADMIN' }, support: { ...customer, role: 'SUPPORT_STAFF' } };
    const module = await Test.createTestingModule({ controllers: [CommerceController, PaymentController], providers: [
      { provide: CommerceService, useValue: service },
      { provide: IdentityService, useValue: { authenticate: async (token: string) => {
        if (!actors[token]) throw new UnauthorizedException(); return actors[token];
      } } },
    ] }).compile();
    const app = module.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    app.useGlobalFilters(new ApiExceptionFilter()); await app.init();
    const http = request(app.getHttpServer() as Server);
    await http.post('/orders').auth('customer', { type: 'bearer' }).set('Idempotency-Key', randomUUID())
      .send({ planId, deviceQuantity: 2, durationMonths: 4 }).expect(400);
    await http.post('/orders').auth('customer', { type: 'bearer' }).set('Idempotency-Key', randomUUID())
      .send({ planId, deviceQuantity: 2, durationMonths: 3, priceVnd: 1 }).expect(400);
    const customized = await http.post('/orders').auth('customer', { type: 'bearer' }).set('Idempotency-Key', randomUUID())
      .send({ planId, deviceQuantity: 2, durationMonths: 2 }).expect(201);
    expect(customized.body).toMatchObject({ maxActiveDevicesSnapshot: 2, durationMonthsSnapshot: 2, priceVndSnapshot: 1200000 });
    const create = async () => (await http.post('/orders').auth('customer', { type: 'bearer' }).set('Idempotency-Key', randomUUID()).send({ planId }).expect(201)).body;
    const checkout = async (id: string) => {
      const terms = (await http.get(`/orders/${id}/service-terms`).auth('customer', { type: 'bearer' }).expect(200)).body;
      await http.post(`/orders/${id}/accept-service-terms`).auth('customer', { type: 'bearer' }).send({ accepted: true, hash: terms.hash, version: terms.version }).expect(200);
      return (await http.post(`/orders/${id}/checkout`).auth('customer', { type: 'bearer' }).send({}).expect(200)).body;
    };
    const payment = async (amountVnd: number, providerReference = 'unmatched-http-reference', occurredAt?: string) => {
      const at = occurredAt ?? (await pool.query("SELECT statement_timestamp()+interval '1 second' AS at")).rows[0].at.toISOString();
      return (await http.post('/payments/ipn').set('x-secret-key', webhookSecret).send({ amountVnd, providerReference, occurredAt: at, eventId: randomUUID() }).expect(200)).body;
    };
    const review = (id: string, body: Record<string, unknown>, token = 'admin') => http.post(`/payments/review/${id}`).auth(token, { type: 'bearer' }).send(body);
    const noEffect = async (id: string) => {
      expect((await pool.query('SELECT count(*)::int AS count FROM licenses WHERE origin_order_id=$1', [id])).rows[0].count).toBe(0);
      expect((await pool.query('SELECT count(*)::int AS count FROM chain_commands WHERE order_id=$1', [id])).rows[0].count).toBe(0);
    };
    try {
      const order = await create(); const attempt = await checkout(order.id);
      const mismatch = await payment(order.priceVndSnapshot + 1, attempt.checkoutReference);
      const target = { orderId: order.id, paymentAttemptId: attempt.attemptId, reason: 'Verified bank evidence' };
      await http.post(`/payments/review/${mismatch.transactionId}`).send({ resolution: 'NO_ACTION', reason: 'Review' }).expect(401);
      for (const role of ['customer', 'provider', 'support']) await review(mismatch.transactionId, { resolution: 'NO_ACTION', reason: 'Review' }, role).expect(403);
      await review(mismatch.transactionId, { status: 'RESOLVED', reason: 'Legacy client' }).expect(400);
      await review(mismatch.transactionId, { resolution: 'REFUND_CONFIRMED', reason: 'Refund' }).expect(400);
      await review(mismatch.transactionId, { resolution: 'REMATCHED', reason: 'No target' }).expect(400);
      await review(mismatch.transactionId, { ...target, resolution: 'ACCEPT_AND_FULFILL' }).expect(409);
      await review(mismatch.transactionId, { ...target, resolution: 'REMATCHED' }).expect(409);
      await noEffect(order.id);
      const refund = { resolution: 'REFUND_CONFIRMED', refundReference: 'HTTP-BANK-REFUND', reason: 'Bank refund confirmed' };
      expect((await review(mismatch.transactionId, refund).expect(200)).body).toMatchObject({ reviewStatus: 'RESOLVED', reviewResolution: 'REFUND_CONFIRMED' });
      await review(mismatch.transactionId, refund).expect(200);
      await review(mismatch.transactionId, { resolution: 'NO_ACTION', reason: 'Changed outcome' }).expect(409);
      await noEffect(order.id);

      const ready = await create(); const readyAttempt = await checkout(ready.id);
      const verified = await payment(ready.priceVndSnapshot);
      const rematch = { resolution: 'REMATCHED', orderId: ready.id, paymentAttemptId: readyAttempt.attemptId, reason: 'Bank reference verified' };
      const concurrent = await Promise.all([review(verified.transactionId, rematch), review(verified.transactionId, rematch, 'secondAdmin')]);
      expect(concurrent.some((response) => response.status === 200)).toBe(true);
      expect(concurrent.every((response) => [200, 409].includes(response.status))).toBe(true);
      await review(verified.transactionId, rematch).expect(200);
      expect((await http.get(`/orders/${ready.id}`).auth('customer', { type: 'bearer' }).expect(200)).body.orderStatus).toBe('PAYMENT_ACCEPTED');
      expect((await pool.query('SELECT count(*)::int AS count FROM licenses WHERE origin_order_id=$1', [ready.id])).rows[0].count).toBe(1);
      expect((await pool.query('SELECT count(*)::int AS count FROM chain_commands WHERE order_id=$1', [ready.id])).rows[0].count).toBe(1);

      const pendingTerms = await create();
      await http.post(`/orders/${pendingTerms.id}/checkout`).auth('customer', { type: 'bearer' }).send({}).expect(409);
      await review(verified.transactionId, { ...rematch, orderId: pendingTerms.id }).expect(409);
      await noEffect(pendingTerms.id);
      for (const condition of ['terminal', 'failed-attempt', 'deadline']) {
        const blocked = await create(); const blockedAttempt = await checkout(blocked.id);
        const evidence = await payment(blocked.priceVndSnapshot, 'unmatched-http-reference', condition === 'deadline' ? blocked.paymentDueAt : undefined);
        if (condition === 'terminal') await http.post(`/orders/${blocked.id}/cancel`).auth('customer', { type: 'bearer' }).send({}).expect(200);
        if (condition === 'failed-attempt') await pool.query("UPDATE payment_attempts SET status='FAILED' WHERE id=$1", [blockedAttempt.attemptId]);
        await review(evidence.transactionId, { resolution: 'REMATCHED', orderId: blocked.id, paymentAttemptId: blockedAttempt.attemptId, reason: 'Outside fulfillment gate' }).expect(409);
        await noEffect(blocked.id);
      }
    } finally { await app.close(); }
  });

  it('blocks unavailable namespace sales and keeps issuance and renewals on their own registry', async () => {
    const provider = { role: 'PROVIDER_ADMIN' as const, sessionVersion: 1, sub: randomUUID() };
    const namespace = `provider-${randomUUID()}`;
    await pool.query(`INSERT INTO users (id,email,password_hash,display_name,role,status,organization_name,provider_chain_namespace)
      VALUES ($1,'namespace.commerce@example.test','hash','Namespace','PROVIDER_ADMIN','ACTIVE','Namespace Ltd',$2)`, [provider.sub, namespace]);
    const catalog = new CatalogAdminService(new CatalogAdminRepository(pool, true));
    const product = await catalog.createProduct(provider, { code: 'NAMESPACE', name: 'Namespace product' });
    const plan = await catalog.createPlan(provider, { productId: product.id, code: 'MONTHLY', name: 'Namespace monthly', billingCycle: 'MONTHLY', durationMonths: 1, priceVnd: 100000, maxActiveDevices: 1 });
    await catalog.publishProduct(provider, product.id);
    await catalog.publishPlan(provider, plan.id);
    await expect(service.createOrder(customer, randomUUID(), undefined, { planId: plan.id })).rejects.toMatchObject({ response: { code: 'PROVIDER_NAMESPACE_CAPABILITY_NOT_CONFIGURED' } });
    const chain = { chainId: 11155111, network: 'sepolia', contractAddress: `0x${'12'.repeat(20)}`, namespaceContractAddress: `0x${'34'.repeat(20)}` };
    const envelopes = new RedisActivationEnvelope(redis, '00'.repeat(32));
    const commands = new ChainCommandRepository(pool);
    const enabled = (namespaceContractAddress = chain.namespaceContractAddress) => new CommerceService(new CommerceRepository(pool, 86_400, new NotificationRepository(pool)), new FakePaymentGateway(webhookSecret), envelopes, new ActivationEnvelopeRecoveryService(commands, envelopes), { ...chain, namespaceContractAddress });
    const namespaceService = enabled();
    const order = await namespaceService.createOrder(customer, randomUUID(), undefined, { planId: plan.id });
    const terms = await namespaceService.getServiceTerms(customer, order.id);
    await namespaceService.acceptServiceTerms(customer, order.id, { accepted: true, hash: terms.hash, version: terms.version });
    await expect(service.checkout(customer, order.id)).rejects.toMatchObject({ response: { code: 'PROVIDER_NAMESPACE_CAPABILITY_NOT_CONFIGURED' } });
    const checkout = await namespaceService.checkout(customer, order.id);
    const issuanceTime = (await pool.query("SELECT statement_timestamp()+interval '1 second' AS at")).rows[0].at.toISOString();
    const payment = await namespaceService.ingestIpn({ amountVnd: order.priceVndSnapshot, eventId: randomUUID(), occurredAt: issuanceTime, providerReference: checkout.checkoutReference }, webhookSecret);
    const command = (await pool.query('SELECT * FROM chain_commands WHERE id=$1', [payment.commandId])).rows[0];
    expect(command.contract_address).toBe(chain.namespaceContractAddress);
    expect(command.payload).toMatchObject({ providerNamespace: providerNamespaceDigest(namespace), protocolVersion: 3 });
    expect(command.payload).not.toHaveProperty('providerAddress');
    const txHash = `0x${'51'.repeat(32)}`;
    const blockHash = `0x${'52'.repeat(32)}`;
    const relayerAddress = `0x${'53'.repeat(20)}`;
    const nonce = await commands.reserveNonce(command.id, relayerAddress, 0);
    await commands.markPrepared(command.id, { network: chain.network, nonce, relayerAddress, rawTransaction: '0x01', transactionHash: txHash });
    await commands.markSubmitted(command.id);
    const events = new ChainEventRepository(pool);
    const event = await events.ingest({ blockHash, blockNumber: 100, chainCommandId: command.id, chainId: chain.chainId, confirmationCount: 2, contractAddress: chain.namespaceContractAddress, eventType: 'LICENSE_ISSUED', licenseId: payment.licenseId!, logIndex: 0, network: chain.network, payload: { activationCommitment: command.payload.activationCommitment, keyVersion: 1, planCommitment: command.payload.planCommitment, providerNamespace: command.payload.providerNamespace }, providerUserId: provider.sub, transactionHash: txHash });
    await events.confirm(event.id, 2, blockHash);
    await expect(service.createOrder(customer, randomUUID(), undefined, { planId: plan.id, targetLicenseId: payment.licenseId! })).rejects.toMatchObject({ response: { code: 'PROVIDER_NAMESPACE_CAPABILITY_NOT_CONFIGURED' } });
    const moved = enabled(`0x${'56'.repeat(20)}`);
    await pool.query("UPDATE plans SET status='ARCHIVED' WHERE id=$1", [plan.id]);
    expect((await moved.renewalPreview(customer, payment.licenseId!)).canRenew).toBe(true);
    await expect(moved.createOrder(customer, randomUUID(), undefined, { planId, targetLicenseId: payment.licenseId! })).rejects.toBeDefined();
    const renewal = await moved.createOrder(customer, randomUUID(), undefined, { planId: plan.id, targetLicenseId: payment.licenseId! });
    const renewalTerms = await moved.getServiceTerms(customer, renewal.id);
    await moved.acceptServiceTerms(customer, renewal.id, { accepted: true, hash: renewalTerms.hash, version: renewalTerms.version });
    await expect(service.checkout(customer, renewal.id)).rejects.toMatchObject({ response: { code: 'PROVIDER_NAMESPACE_CAPABILITY_NOT_CONFIGURED' } });
    expect((await pool.query('SELECT count(*)::int AS count FROM payment_attempts WHERE order_id=$1', [renewal.id])).rows[0].count).toBe(0);
    const renewalCheckout = await moved.checkout(customer, renewal.id);
    const renewalTime = (await pool.query("SELECT statement_timestamp()+interval '1 second' AS at")).rows[0].at.toISOString();
    const renewed = await moved.ingestIpn({ amountVnd: renewal.priceVndSnapshot, eventId: randomUUID(), occurredAt: renewalTime, providerReference: renewalCheckout.checkoutReference }, webhookSecret);
    expect((await pool.query('SELECT contract_address FROM chain_commands WHERE id=$1', [renewed.commandId])).rows[0].contract_address).toBe(chain.namespaceContractAddress);
    const checkpoints = new ChainIndexerCheckpointRepository(pool);
    const checkpointOnlyAddress = `0x${'79'.repeat(20)}`;
    await pool.query('INSERT INTO chain_indexer_checkpoints (network, chain_id, contract_address, next_block) VALUES ($1,$2,$3,99), ($1,$2,$4,99)', [chain.network, chain.chainId, checkpointOnlyAddress, chain.namespaceContractAddress]);
    expect(await checkpoints.namespaceRegistryOrigins(chain)).toEqual([
      { network: chain.network, chainId: chain.chainId, contractAddress: chain.namespaceContractAddress },
    ]);
    expect(await checkpoints.namespaceRegistryOrigins({ network: 'different-network', chainId: chain.chainId })).toEqual([]);
    const owner = { network: chain.network, chainId: chain.chainId, contractAddress: chain.namespaceContractAddress };
    await expect(checkpoints.claimRange(owner, 'retired-registry-worker', 0, 120, 10, 3)).resolves.toEqual({ fromBlock: 96, toBlock: 105 });
    await checkpoints.release(owner, 'retired-registry-worker');
  });

  afterAll(async () => {
    if (redis) await redis.quit();
    if (pool) await pool.end();
    await Promise.all([postgres?.stop(), redisContainer?.stop()]);
  });

  it('reviews additional bank transfers without issuing another license, and deduplicates the same transfer', async () => {
    const order = await service.createOrder(customer, '00000000-0000-4000-8000-000000000790', undefined, { planId });
    await acceptTerms(order.id);
    const checkout = await service.checkout(customer, order.id);
    expect(checkout.expiresWithOrder).toBe(false);
    const sandbox = sandboxService(true);
    const first = await sandbox.ingestIpn(sandboxPayload(checkout.checkoutReference, order.priceVndSnapshot, 'extra-bank-one'), webhookSecret);
    const second = await sandbox.ingestIpn(sandboxPayload(checkout.checkoutReference, order.priceVndSnapshot, 'extra-bank-two'), webhookSecret);
    expect(first.classification).toBe('MATCHED');
    expect(second.classification).toBe('UNMATCHED');
    expect((await service.listPaymentReview(admin, parsePagination({}))).items).toEqual(expect.arrayContaining([expect.objectContaining({ id: second.transactionId, reviewStatus: 'OPEN' })]));
    const repeated = sandboxPayload(checkout.checkoutReference, order.priceVndSnapshot, 'extra-bank-replay');
    repeated.transaction.transaction_id = 'bank-extra-bank-one';
    expect((await sandbox.ingestIpn(repeated, webhookSecret)).classification).toBe('DUPLICATE');
    expect((await pool.query('SELECT count(*)::int AS count FROM licenses WHERE origin_order_id=$1', [order.id])).rows[0].count).toBe(1);
  });

  it('checks retry ownership and blocks a new attempt while an expired pending attempt is unresolved', async () => {
    const order = await service.createOrder(customer, '00000000-0000-4000-8000-000000000780', undefined, { planId });
    await acceptTerms(order.id);
    await expect(service.paymentRetryDecision(otherCustomer, order.id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.paymentRetryDecision(admin, order.id)).rejects.toThrow();
    await expect(service.paymentRetryDecision(customer, order.id)).resolves.toMatchObject({ allowed: true, canResume: false, reason: 'READY' });
    const attemptId = '00000000-0000-4000-8000-000000000880';
    await pool.query("INSERT INTO payment_attempts (id, order_id, attempt_no, provider_reference, amount_vnd, expires_at) VALUES ($1::uuid,$2,1,$1::text,$3,statement_timestamp()+interval '0.1 second')", [attemptId, order.id, order.priceVndSnapshot]);
    await pool.query('SELECT pg_sleep(0.2)');
    await expect(service.paymentRetryDecision(customer, order.id)).resolves.toMatchObject({ allowed: false, canResume: false, reason: 'ATTEMPT_PENDING' });
    await expect(service.checkout(customer, order.id)).rejects.toThrow();
    expect((await pool.query('SELECT count(*)::int AS count FROM payment_attempts WHERE order_id=$1', [order.id])).rows[0].count).toBe(1);
    await pool.query("UPDATE payment_attempts SET status='EXPIRED' WHERE id=$1", [attemptId]);
    await expect(service.paymentRetryDecision(customer, order.id)).resolves.toMatchObject({ allowed: true, canResume: false, reason: 'READY' });
    const retry = await service.checkout(customer, order.id);
    expect(retry.attemptId).not.toBe(attemptId);
    await expect(service.paymentRetryDecision(customer, order.id)).resolves.toMatchObject({ allowed: false, canResume: true, reason: 'ATTEMPT_PENDING' });
    const same = await service.checkout(customer, order.id);
    expect(same.attemptId).toBe(retry.attemptId);
    expect(same.checkoutReference).toBe(retry.checkoutReference);
    expect((await pool.query('SELECT count(*)::int AS count FROM payment_attempts WHERE order_id=$1', [order.id])).rows[0].count).toBe(2);
  });

  it('blocks retry and checkout after mismatched payment evidence and exposes it only to the owning provider', async () => {
    const order = await service.createOrder(customer, '00000000-0000-4000-8000-000000000781', undefined, { planId });
    await acceptTerms(order.id);
    const checkout = await service.checkout(customer, order.id);
    await sandboxService(true).ingestIpn(sandboxPayload(checkout.checkoutReference, 1, 'retry-mismatched-evidence'), webhookSecret);
    await expect(service.paymentRetryDecision(customer, order.id)).resolves.toMatchObject({ allowed: false, canResume: false, reason: 'PAYMENT_REVIEW' });
    await expect(service.checkout(customer, order.id)).rejects.toThrow();
    const provider = { ...customer, role: 'PROVIDER_ADMIN' as const, sub: order.providerUserId };
    const repository = new CommerceRepository(pool, 86_400, new NotificationRepository(pool));
    expect((await repository.listPaymentHistory(provider, parsePagination({}))).items.some((row) => row.orderId === order.id && row.classification === 'AMOUNT_MISMATCH')).toBe(true);
    expect((await repository.listPaymentHistory({ ...provider, sub: otherCustomer.sub }, parsePagination({}))).items.some((row) => row.orderId === order.id)).toBe(false);
  });

  it('permits a definitive failed checkout but rechecks payment accepted after eligibility was read', async () => {
    const order = await service.createOrder(customer, '00000000-0000-4000-8000-000000000782', undefined, { planId });
    await acceptTerms(order.id);
    const repository = new CommerceRepository(pool, 86_400, new NotificationRepository(pool));
    const first = await service.checkout(customer, order.id);
    await repository.failCheckout(first.attemptId);
    await expect(service.paymentRetryDecision(customer, order.id)).resolves.toMatchObject({ allowed: true, canResume: false, reason: 'READY' });
    const second = await service.checkout(customer, order.id);
    expect(second.attemptId).not.toBe(first.attemptId);
    await sandboxService(true).ingestIpn(sandboxPayload(second.checkoutReference, order.priceVndSnapshot, 'retry-order-now-paid'), webhookSecret);
    await expect(service.paymentRetryDecision(customer, order.id)).resolves.toMatchObject({ allowed: false, reason: 'ORDER_NOT_PAYABLE' });
    await expect(service.checkout(customer, order.id)).rejects.toThrow();
    expect((await pool.query('SELECT count(*)::int AS count FROM payment_attempts WHERE order_id=$1', [order.id])).rows[0].count).toBe(2);
  });

  it('uses a customer-scoped idempotency key and enforces ownership', async () => {
    const idempotencyKey = '00000000-0000-4000-8000-000000000701';
    const first = await service.createOrder(customer, idempotencyKey, undefined, { planId });
    const repeated = await service.createOrder(customer, idempotencyKey, undefined, { planId });
    expect(repeated.id).toBe(first.id);
    expect(first.customerUserId).toBe(customer.sub);

    await expect(service.findOrder(otherCustomer, first.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const stored = await pool.query<{
      customer_user_id: string;
      idempotency_key: string;
      ipn_delivery_grace_seconds: number;
    }>(
      `SELECT customer_user_id, idempotency_key,
              extract(epoch FROM ipn_accept_until - payment_due_at)::integer
                AS ipn_delivery_grace_seconds
       FROM orders WHERE id=$1`,
      [first.id],
    );
    expect(stored.rows[0]).toEqual({
      customer_user_id: customer.sub,
      idempotency_key: idempotencyKey,
      ipn_delivery_grace_seconds: 86_400,
    });
  });

  it('cancels both unpaid states within two seconds while order foreign keys are being checked', async () => {
    const module = await Test.createTestingModule({ controllers: [CommerceController], providers: [
      { provide: CommerceService, useValue: service },
      { provide: IdentityService, useValue: { authenticate: async () => customer } },
    ] }).compile();
    const app = module.createNestApplication();
    try {
      app.setGlobalPrefix('api/v1');
      app.useGlobalFilters(new ApiExceptionFilter());
      await app.init();
      const http = request(app.getHttpServer() as Server);
      const cancel = (id: string) => http.post(`/api/v1/orders/${id}/cancel`)
        .auth('customer', { type: 'bearer' }).timeout({ deadline: 2_500 });

      const termsPending = await service.createOrder(customer, randomUUID(), undefined, { planId });
      expect(termsPending.orderStatus).toBe('WAITING_SERVICE_TERMS_ACCEPTANCE');
      const paymentPending = await service.createOrder(customer, randomUUID(), undefined, { planId });
      expect((await acceptTerms(paymentPending.id)).orderStatus).toBe('WAITING_PAYMENT');
      const attempt = await service.checkout(customer, paymentPending.id);
      const attemptStatus = async () => (await pool.query<{ status: string }>(
        'SELECT status FROM payment_attempts WHERE id=$1', [attempt.attemptId],
      )).rows[0]?.status;

      // A concurrent checkout/payment writer can hold the attempt row after cancel locks the order.
      const writer = await pool.connect();
      try {
        await writer.query('BEGIN');
        await writer.query('SELECT id FROM payment_attempts WHERE id=$1 FOR UPDATE', [attempt.attemptId]);
        const started = performance.now();
        const busy = await cancel(paymentPending.id).expect(503);
        expect(performance.now() - started).toBeLessThan(2_000);
        expect(busy.body.error.code).toBe('ORDER_CANCELLATION_BUSY');
        expect((await service.findOrder(customer, paymentPending.id)).orderStatus).toBe('WAITING_PAYMENT');
        expect(await attemptStatus()).toBe('PENDING');
      } finally {
        try { await writer.query('ROLLBACK'); } finally { writer.release(); }
      }

      // Leave the inserts open so their foreign keys retain FOR KEY SHARE on both orders.
      const support = await pool.connect();
      try {
        await support.query('BEGIN');
        await support.query(
          'INSERT INTO conversations (customer_user_id, order_id) VALUES ($1, $2), ($1, $3)',
          [customer.sub, termsPending.id, paymentPending.id],
        );
        for (const { id } of [termsPending, paymentPending]) {
          const started = performance.now();
          const response = await cancel(id).expect(200);
          expect(performance.now() - started).toBeLessThan(2_000);
          expect(response.body).toMatchObject({ id, orderStatus: 'CANCELLED' });
          expect((await service.findOrder(customer, id)).orderStatus).toBe('CANCELLED');
        }
        expect(await attemptStatus()).toBe('SUPERSEDED');
      } finally {
        try { await support.query('ROLLBACK'); } finally { support.release(); }
      }
      await cancel(paymentPending.id).expect(409);
    } finally {
      await app.close();
    }
  });

  it('auto-cancels overdue unpaid orders once and accepts only an on-time delayed payment', async () => {
    const repo = new CommerceRepository(pool, 86_400, new NotificationRepository(pool));
    const original = await service.createOrder(customer, '00000000-0000-4000-8000-000000000710', undefined, { planId });
    expect(original.paymentDueAt.getTime() - original.createdAt.getTime()).toBe(30 * 60_000);
    const overdueId = '00000000-0000-4000-8000-000000000711';
    const termsPendingId = '00000000-0000-4000-8000-000000000715';
    for (const fixtureId of [overdueId, termsPendingId]) await pool.query(`INSERT INTO orders (id, order_number, idempotency_key, customer_user_id, provider_user_id,
      product_id, plan_id, order_type, provider_name_snapshot, product_name_snapshot, plan_name_snapshot,
      plan_version_snapshot, price_vnd_snapshot,  duration_months_snapshot,
      max_active_devices_snapshot, entitlements_snapshot, plan_commitment_snapshot,
      service_terms_version_snapshot, service_terms_hash_snapshot, service_terms_content_snapshot,
      payment_due_at, ipn_accept_until)
      SELECT $2::uuid, 'TIMEOUT-' || $2::text, $2::uuid, customer_user_id, provider_user_id, product_id, plan_id, order_type,
      provider_name_snapshot, product_name_snapshot, plan_name_snapshot, plan_version_snapshot, price_vnd_snapshot,
       duration_months_snapshot, max_active_devices_snapshot, entitlements_snapshot,
      plan_commitment_snapshot, service_terms_version_snapshot, service_terms_hash_snapshot, service_terms_content_snapshot,
      statement_timestamp()+interval '30 minutes', statement_timestamp()+interval '24 hours 30 minutes'
      FROM orders WHERE id=$1`, [original.id, fixtureId]);
    await acceptTerms(overdueId);
    const checkout = await service.checkout(customer, overdueId);
    const { due_at: dueAt } = (await pool.query<{ due_at: Date }>(
      "SELECT date_trunc('milliseconds', created_at) + interval '2 milliseconds' AS due_at FROM payment_attempts WHERE id=$1",
      [checkout.attemptId],
    )).rows[0]!;
    const occurredAt = new Date(dueAt.getTime() - 1);

    // Backdate the fixture cutoffs after real checkout. Restore both immutable
    // snapshot triggers before exercising cancellation and payment processing.
    const fixture = await pool.connect();
    try {
      await fixture.query('BEGIN');
      await fixture.query('SET CONSTRAINTS ALL IMMEDIATE');
      await fixture.query('ALTER TABLE orders DISABLE TRIGGER trg_orders_immutable_snapshot');
      await fixture.query('ALTER TABLE payment_attempts DISABLE TRIGGER trg_payment_attempts_immutable');
      await fixture.query(`UPDATE orders SET payment_due_at=$1::timestamptz,
        ipn_accept_until=$1::timestamptz + interval '24 hours' WHERE id=ANY($2::uuid[])`,
      [dueAt, [overdueId, termsPendingId]]);
      await fixture.query('UPDATE payment_attempts SET expires_at=$1 WHERE id=$2', [dueAt, checkout.attemptId]);
      await fixture.query('ALTER TABLE payment_attempts ENABLE TRIGGER trg_payment_attempts_immutable');
      await fixture.query('ALTER TABLE orders ENABLE TRIGGER trg_orders_immutable_snapshot');
      await fixture.query('COMMIT');
    } catch (error) {
      await fixture.query('ROLLBACK');
      throw error;
    } finally {
      fixture.release();
    }

    // The cutoff is at most two milliseconds after the attempt was created.
    await pool.query('SELECT pg_sleep_until($1::timestamptz)', [dueAt]);
    // Referencing the terms-pending order must not make the timeout worker skip it.
    const reference = await pool.connect();
    try {
      await reference.query('BEGIN');
      await reference.query('SELECT id FROM orders WHERE id=$1 FOR KEY SHARE', [termsPendingId]);
      const cancellations = await Promise.all([repo.cancelOverdueOrders(customer.sub), repo.cancelOverdueOrders(customer.sub)]);
      expect(cancellations.reduce((total, count) => total + count, 0)).toBe(2);
    } finally {
      try { await reference.query('ROLLBACK'); } finally { reference.release(); }
    }
    expect((await repo.findOrder(customer.sub, overdueId))?.orderStatus).toBe('CANCELLED');
    expect((await repo.findOrder(customer.sub, termsPendingId))?.orderStatus).toBe('CANCELLED');
    expect((await repo.findOrder(customer.sub, original.id))?.orderStatus).toBe('WAITING_SERVICE_TERMS_ACCEPTANCE');
    const payment = { amountVnd: original.priceVndSnapshot, protocolVersion: 1 as const, eventId: 'late-timeout', occurredAt, providerReference: checkout.checkoutReference };
    const issuance = { activationCommitment: `0x${'77'.repeat(32)}` as const, commandId: '00000000-0000-4000-8000-000000000712', licenseId: '00000000-0000-4000-8000-000000000713', payload: {}, payloadHash: `0x${'88'.repeat(32)}` as const };
    const chain = { chainId: 11155111, contractAddress: '0x5FbDB2315678afecb367f032d93F642f64180aa3', network: 'sepolia' };
    const tooLate = new Date(dueAt.getTime() + 1);
    expect((await repo.ingestPayment({ ...payment, eventId: 'paid-after-deadline', occurredAt: tooLate }, {}, issuance, chain)).classification).toBe('UNMATCHED');
    const manual = await service.createOrder(customer, '00000000-0000-4000-8000-000000000714', undefined, { planId });
    await acceptTerms(manual.id);
    const manualCheckout = await service.checkout(customer, manual.id);
    await service.cancelOrder(customer, manual.id);
    expect((await repo.ingestPayment({ ...payment, eventId: 'manual-cancelled', providerReference: manualCheckout.checkoutReference, occurredAt: (await pool.query<{ at: Date }>('SELECT statement_timestamp() AS at')).rows[0]!.at }, {}, issuance, chain)).classification).toBe('UNMATCHED');
    const result = await repo.ingestPayment(payment, {}, issuance, chain);
    expect(result.classification).toBe('MATCHED');
    expect((await repo.ingestPayment(payment, {}, issuance, chain)).classification).toBe('DUPLICATE');
    expect(await repo.cancelOverdueOrders(customer.sub)).toBe(0);
    expect((await repo.findOrder(customer.sub, overdueId))?.orderStatus).toBe('PAYMENT_ACCEPTED');
  });

  it('accepts payment and creates a license owned by the customer account', async () => {
    const order = await service.createOrder(customer, '00000000-0000-4000-8000-000000000702', undefined, { planId });
    await acceptTerms(order.id);
    const checkout = await service.checkout(customer, order.id);
    const providerClock = await pool.query<{ occurred_at: Date }>(
      "SELECT statement_timestamp() + interval '1 second' AS occurred_at",
    );
    const payment = await service.ingestIpn(
      {
        amountVnd: order.priceVndSnapshot,
        eventId: 'customer-payment-event-1',
        occurredAt: providerClock.rows[0]!.occurred_at.toISOString(),
        providerReference: checkout.checkoutReference,
      },
      webhookSecret,
    );
    expect(payment).toMatchObject({ activationRequired: true, classification: 'MATCHED' });
    const license = await pool.query<{ customer_user_id: string }>(
      'SELECT customer_user_id FROM licenses WHERE origin_order_id=$1',
      [order.id],
    );
    expect(license.rows[0]?.customer_user_id).toBe(customer.sub);
  });

  it('uses database receipt for sandbox without rewriting provider time and rejects wrong amounts', async () => {
    const sandbox = sandboxService(true);
    const order = await service.createOrder(customer, '00000000-0000-4000-8000-000000000703', undefined, { planId });
    await acceptTerms(order.id);
    const checkout = await service.checkout(customer, order.id);
    const payload = sandboxPayload(checkout.checkoutReference, order.priceVndSnapshot, 'sandbox-clock-drift');
    await expect(sandbox.ingestIpn(payload, 'wrong')).rejects.toThrow();
    const wrong = await sandbox.ingestIpn(sandboxPayload(checkout.checkoutReference, 1, 'sandbox-wrong-amount'), webhookSecret);
    expect(wrong.classification).toBe('AMOUNT_MISMATCH');
    const results = await Promise.all([sandbox.ingestIpn(payload, webhookSecret), sandbox.ingestIpn(payload, webhookSecret)]);
    expect(results.map(r => r.classification).sort()).toEqual(['DUPLICATE', 'MATCHED']);
    const evidence = await pool.query(`SELECT pt.*, l.period_start = pt.received_at AS exact_period FROM payment_transactions pt JOIN licenses l ON l.origin_order_id = pt.order_id WHERE pt.provider_event_id = $1`, ['sandbox-clock-drift']);
    expect(evidence.rows[0]).toMatchObject({ timing_basis: 'SANDBOX_RECEIPT', provider_occurred_at: new Date('2025-08-31T17:00:15Z'), exact_period: true });
  });

  it('reconciles stored clock-drift evidence once and preserves source evidence', async () => {
    const order = await service.createOrder(customer, '00000000-0000-4000-8000-000000000704', undefined, { planId });
    await acceptTerms(order.id);
    const checkout = await service.checkout(customer, order.id);
    const payload = sandboxPayload(checkout.checkoutReference, order.priceVndSnapshot, 'sandbox-legacy');
    const rejected = await sandboxService(false).ingestIpn(payload, webhookSecret);
    expect(rejected.classification).toBe('UNMATCHED');
    const before = (await pool.query<Record<string, unknown>>('SELECT * FROM payment_transactions WHERE id=$1', [rejected.transactionId])).rows[0]!;
    await expect(pool.query("UPDATE payment_transactions SET timing_basis='SANDBOX_RECEIPT' WHERE id=$1", [rejected.transactionId])).rejects.toThrow('Payment timing basis is immutable');
    await expect(sandboxService(true).reconcileSandboxPayment(customer, rejected.transactionId, 'sandbox clock repair')).rejects.toThrow();
    await expect(sandboxService(false).reconcileSandboxPayment(admin, rejected.transactionId, 'sandbox clock repair')).rejects.toThrow();
    const results = await Promise.all([sandboxService(true).reconcileSandboxPayment(admin, rejected.transactionId, 'sandbox clock repair'), sandboxService(true).reconcileSandboxPayment(admin, rejected.transactionId, 'sandbox clock repair')]);
    expect(results.map(r => r.classification).sort()).toEqual(['DUPLICATE', 'MATCHED']);
    const after = (await pool.query<Record<string, unknown>>('SELECT * FROM payment_transactions WHERE id=$1', [rejected.transactionId])).rows[0];
    expect(after).toMatchObject({ classification: 'UNMATCHED', review_status: 'RESOLVED', review_resolution: 'ACCEPT_AND_FULFILL', timing_basis: 'SANDBOX_RECEIPT', received_at: before.received_at, provider_occurred_at: before.provider_occurred_at, raw_payload: before.raw_payload });
    expect((await service.findOrder(customer, order.id)).orderStatus).toBe('PAYMENT_ACCEPTED');
    expect(await service.getPaymentReceipt(customer, rejected.transactionId)).toMatchObject({ orderId: order.id });
    expect((await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM licenses WHERE origin_order_id=$1', [order.id])).rows[0]!.count).toBe(1);
    expect((await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM chain_commands WHERE order_id=$1', [order.id])).rows[0]!.count).toBe(1);
    await expect(pool.query("UPDATE payment_transactions SET timing_basis='PROVIDER' WHERE id=$1", [rejected.transactionId])).rejects.toThrow();
  });

  it('does not accept sandbox callbacks received after attempt expiry or revive a cancelled order', async () => {
    const order = await service.createOrder(customer, '00000000-0000-4000-8000-000000000705', undefined, { planId });
    await acceptTerms(order.id);
    const attemptId = '00000000-0000-4000-8000-000000000805';
    await pool.query("INSERT INTO payment_attempts (id, order_id, attempt_no, provider_reference, amount_vnd, expires_at) VALUES ($1::uuid,$2,1,$1::text,$3,statement_timestamp()+interval '1 second')", [attemptId, order.id, order.priceVndSnapshot]);
    await pool.query('SELECT pg_sleep(1.1)');
    const expired = await sandboxService(true).ingestIpn(sandboxPayload(attemptId, order.priceVndSnapshot, 'sandbox-expired'), webhookSecret);
    expect(expired.classification).toBe('UNMATCHED');
    await expect(sandboxService(true).reconcileSandboxPayment(admin, expired.transactionId, 'cannot rescue expired receipt')).rejects.toThrow('SANDBOX_PAYMENT_OUTSIDE_ACCEPTED_WINDOW');
    await pool.query("UPDATE payment_attempts SET status='EXPIRED' WHERE id=$1", [attemptId]);
    await service.cancelOrder(customer, order.id);
    const cancelled = await sandboxService(true).ingestIpn(sandboxPayload(attemptId, order.priceVndSnapshot, 'sandbox-cancelled'), webhookSecret);
    expect(cancelled.classification).toBe('UNMATCHED');
    expect((await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM licenses WHERE origin_order_id=$1', [order.id])).rows[0]!.count).toBe(0);
  });

  async function paidCommand() {
    const id = randomUUID();
    const order = await service.createOrder(customer, id, undefined, { planId });
    await acceptTerms(order.id);
    const checkout = await service.checkout(customer, order.id);
    const payment = await sandboxService(true).ingestIpn(
      sandboxPayload(checkout.checkoutReference, order.priceVndSnapshot, id), webhookSecret,
    );
    expect(payment.classification).toBe('MATCHED');
    return payment.commandId!;
  }

  it('allocates consecutive RPC nonces despite an already submitted far-future nonce', async () => {
    const commands = new ChainCommandRepository(pool);
    const relayerAddress = '0x0000000000000000000000000000000000001538';
    const old = await paidCommand();
    expect(await commands.reserveNonce(old, relayerAddress, 537)).toBe(537);
    const transactionHash = `0x${'ba'.repeat(32)}`;
    await commands.markPrepared(old, { network: 'sepolia', nonce: 537, relayerAddress, rawTransaction: '0x02aabb', transactionHash });
    await commands.markSubmitted(old);

    const first = await paidCommand();
    const second = await paidCommand();
    const assigned = await Promise.all([first, second].map((id) => commands.reserveNonce(id, relayerAddress, 63)));
    expect([...assigned].sort((a, b) => a - b)).toEqual([63, 64]);
    expect(await commands.reserveNonce(first, relayerAddress, 63)).toBe(assigned[0]);
    const stored = await pool.query('SELECT nonce, status, transaction_hash FROM chain_commands WHERE id=$1', [old]);
    expect(stored.rows[0]).toEqual({ nonce: '537', status: 'SUBMITTED', transaction_hash: transactionHash });
  });

  it.each([[1, 'RETRYABLE_FAILED'], [5, 'DEAD_LETTER']] as const)(
    'releases an unsigned reservation on attempt %i (%s) and retains a signed nonce',
    async (attempt, status) => {
      const commandId = await paidCommand();
      const next = await paidCommand();
      const commands = new ChainCommandRepository(pool);
      const relayerAddress = `0x${commandId.replaceAll('-', '')}00000000`;
      const read = async (id: string) => (await pool.query(
        'SELECT nonce, relayer_address, status, signed_transaction, transaction_hash FROM chain_commands WHERE id=$1', [id],
      )).rows[0];
      expect(await commands.reserveNonce(commandId, relayerAddress, 27)).toBe(27);
      await expect(pool.query('UPDATE chain_commands SET nonce=NULL, relayer_address=NULL WHERE id=$1', [commandId]))
        .rejects.toThrow('Reserved nonce/raw transaction/hash evidence is immutable');
      await commands.markFailure(commandId, attempt, 'Signer failed');
      expect(await read(commandId)).toMatchObject({ status, nonce: null, relayer_address: null });
      expect(await commands.reserveNonce(next, relayerAddress, 27)).toBe(27);
      if (status === 'DEAD_LETTER') {
        const recovered = await commands.recoverDeadLetter(commandId, 'REQUEUE_NO_SUBMISSION', 'Signer recovered');
        expect(recovered).toMatchObject({ status: 'PENDING', nonce: null, relayerAddress: null });
        expect(await commands.reserveNonce(commandId, relayerAddress, 27)).toBe(28);
      }
      const transactionHash = `0x${next.replaceAll('-', '').repeat(2)}`;
      await commands.markPrepared(next, { network: 'sepolia', nonce: 27, relayerAddress, rawTransaction: '0x02aabb', transactionHash });
      await commands.markFailure(next, attempt, 'Broadcast failed');
      expect(await read(next)).toEqual({ status, nonce: '27', relayer_address: relayerAddress, signed_transaction: '0x02aabb', transaction_hash: transactionHash });
      if (status === 'DEAD_LETTER') {
        await expect(commands.recoverDeadLetter(next, 'REQUEUE_NO_SUBMISSION', 'Must reconcile same raw'))
          .rejects.toThrow('DEAD_LETTER_SUBMISSION_EVIDENCE_EXISTS');
      }
    },
  );

  it('does not spend the dispatch attempt budget on seven temporary RPC failures', async () => {
    const commandId = await paidCommand();
    await pool.query(`UPDATE chain_commands SET created_at =
      (SELECT min(created_at) - interval '1 second' FROM chain_commands) WHERE id=$1`, [commandId]);
    const commands = new ChainCommandRepository(pool);
    const relayerAddress = `0x${commandId.replaceAll('-', '')}00000000`;
    const revert = new EstimateGasExecutionError(new ExecutionRevertedError({ message: 'License already issued' }), {});
    const temporary = new EstimateGasExecutionError(new HttpRequestError({ status: 503, url: 'http://rpc.test' }), {});
    const estimate = vi.fn().mockRejectedValueOnce(revert).mockRejectedValue(temporary);
    const broadcast = vi.fn();
    const submitter = new ChainCommandService(commands, {
      getSubmissionContext: async () => ({ pendingNonce: 27, relayerAddress }),
      estimate, broadcast, prepare: vi.fn(), receipt: vi.fn(),
    }, new RedisActivationEnvelope(redis, '00'.repeat(32)), undefined, { hasDurableCommandKey: async () => true });
    const processAttempt = async () => {
      await pool.query('UPDATE chain_commands SET next_attempt_at=NULL WHERE id=$1', [commandId]);
      expect(await submitter.processNext('retry-test-worker')).toBe(commandId);
      const { rows } = await pool.query(`
        SELECT status, attempt_count, nonce, last_error,
               extract(epoch FROM next_attempt_at - updated_at)::int AS retry_seconds
        FROM chain_commands WHERE id=$1`, [commandId]);
      return rows[0];
    };
    expect(await processAttempt()).toMatchObject({ status: 'RETRYABLE_FAILED', attempt_count: 1 });
    for (let index = 0; index < 7; index += 1) {
      expect(await processAttempt()).toEqual({
        status: 'RETRYABLE_FAILED', attempt_count: 1, nonce: null,
        last_error: 'CHAIN_RPC_UNAVAILABLE', retry_seconds: 2,
      });
    }
    estimate.mockRejectedValue(revert);
    for (let attempt = 2; attempt < 5; attempt += 1) {
      expect(await processAttempt()).toMatchObject({ status: 'RETRYABLE_FAILED', attempt_count: attempt });
    }
    expect(await processAttempt()).toMatchObject({ status: 'DEAD_LETTER', attempt_count: 5, nonce: null, retry_seconds: null });
    expect(broadcast).not.toHaveBeenCalled();
  });
});
