import type { Server } from 'node:http';

import type { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';

import { CommerceService } from '../../../../EmuKey/backend/src/modules/commerce-payment/application/commerce.service.js';
import { CommerceController, PaymentController } from '../../../../EmuKey/backend/src/modules/commerce-payment/presentation/commerce.controller.js';
import { AuthGuard, RolesGuard } from '../../../../EmuKey/backend/src/modules/identity-access/security.guards.js';
import type { CommerceRepository, OrderRecord } from '../../../../EmuKey/backend/src/modules/commerce-payment/infrastructure/commerce.repository.js';
import type { PaymentGatewayPort } from '../../../../EmuKey/backend/src/modules/commerce-payment/application/ports/payment-gateway.port.js';
import type { ActivationEnvelopePort } from '../../../../EmuKey/backend/src/modules/blockchain/application/ports/activation-envelope.port.js';
import type { ActivationEnvelopeRecoveryService } from '../../../../EmuKey/backend/src/modules/blockchain/application/activation-envelope-recovery.service.js';
import { ServiceTermsContent } from '../../../../EmuKey/backend/src/platform/terms/service-terms-content.js';
import { ApiExceptionFilter } from '../../../../EmuKey/backend/src/platform/http/api-exception.filter.js';
import { encodeCursor, parsePagination } from '../../../../EmuKey/backend/src/platform/http/cursor-pagination.js';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('ServiceTermsContent production readiness', () => {
  it('rejects missing approval and detects content changes against the approved hash', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'emukey-terms-'));
    const path = join(directory, 'terms.md');
    const content = 'Isolated test terms. No legal approval is asserted.';
    await writeFile(path, content);
    try {
      await expect(new ServiceTermsContent(path, { nodeEnvironment: 'production' }).onModuleInit()).rejects.toThrow('SERVICE_TERMS_APPROVAL_REQUIRED');
      const terms = new ServiceTermsContent(path, {
        nodeEnvironment: 'production', version: 'review-2026-11',
        approvedHash: createHash('sha256').update(content).digest('hex'),
      });
      await expect(terms.onModuleInit()).resolves.toBeUndefined();
      await expect(new ServiceTermsContent(path, {
        nodeEnvironment: 'production', version: 'x'.repeat(41),
        approvedHash: createHash('sha256').update(content).digest('hex'),
      }).onModuleInit()).rejects.toThrow('SERVICE_TERMS_APPROVAL_REQUIRED');
      expect((await terms.loadServiceTermsArtifact()).version).toBe('review-2026-11');
      await writeFile(path, content + ' changed');
      await expect(terms.loadServiceTermsArtifact()).rejects.toThrow('SERVICE_TERMS_APPROVAL_HASH_MISMATCH');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('retains deterministic local/test fixture terms without claiming approval', async () => {
    const artifact = await new ServiceTermsContent(undefined, { nodeEnvironment: 'test' }).loadServiceTermsArtifact();
    expect(artifact.version).toBe('v1');
    expect(artifact.hash).toBe(createHash('sha256').update(artifact.content).digest('hex'));
  });
});

const customer = { role: 'CUSTOMER' as const, sessionVersion: 1, sub: '00000000-0000-4000-8000-000000000004' };
const admin = { role: 'SYSTEM_ADMIN' as const, sessionVersion: 1, sub: '00000000-0000-4000-8000-000000000001' };
const orderId = '00000000-0000-4000-8000-000000000901';

function order(overrides: Partial<OrderRecord> = {}): OrderRecord {
  return {
    billingCycleSnapshot: 'MONTHLY', createdAt: new Date(), currency: 'VND',
    customerUserId: customer.sub, durationMonthsSnapshot: 1, entitlementsSnapshot: {},
    id: orderId, licenseId: null, maxActiveDevicesSnapshot: 1, orderNumber: 'ORD-1',
    orderStatus: 'WAITING_SERVICE_TERMS_ACCEPTANCE', orderType: 'NEW_PURCHASE',
    paymentDueAt: new Date(), planCommitmentSnapshot: `0x${'11'.repeat(32)}`,
    planId: '00000000-0000-4000-8000-000000000301', planNameSnapshot: 'Pro',
    planVersionSnapshot: 1, priceVndSnapshot: 100_000, productId: '00000000-0000-4000-8000-000000000201',
    productNameSnapshot: 'EmuKey', providerNameSnapshot: 'Provider', providerUserId: '00000000-0000-4000-8000-000000000002',
    publicLicenseId: null, targetLicenseId: null, serviceTermsAcceptedAt: null,
    serviceTermsContentSnapshot: null, serviceTermsHashSnapshot: null, serviceTermsVersionSnapshot: null,
    ...overrides,
  };
}

function service(repository: Partial<CommerceRepository>) {
  return new CommerceService(
    repository as never,
    {} as PaymentGatewayPort,
    {} as ActivationEnvelopePort,
    {} as ActivationEnvelopeRecoveryService,
    { chainId: 11_155_111, contractAddress: '0xAf61c3712e0A5fe9d5be0b3Fe080C786076e2845', network: 'sepolia' },
    new ServiceTermsContent(),
  );
}

describe('CommerceService service terms snapshot', () => {
  it('serves the order snapshot instead of the currently published document', async () => {
    const findOrder = vi.fn().mockResolvedValue(order({
      serviceTermsContentSnapshot: 'terms shown at checkout',
      serviceTermsHashSnapshot: 'a'.repeat(64),
      serviceTermsVersionSnapshot: 'v1',
    }));

    await expect(service({ findOrder }).getServiceTerms(customer, orderId)).resolves.toEqual({
      content: 'terms shown at checkout',
      hash: 'a'.repeat(64),
      version: 'v1',
    });
  });

  it('refuses to serve terms for a legacy order that never recorded a snapshot', async () => {
    const findOrder = vi.fn().mockResolvedValue(order());

    await expect(service({ findOrder }).getServiceTerms(customer, orderId)).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects accepting a snapshot the order was not created with', async () => {
    const acceptServiceTerms = vi.fn().mockRejectedValue(new Error('ORDER_TERMS_SNAPSHOT_CHANGED'));
    const findOrder = vi.fn().mockResolvedValue(order({
      serviceTermsContentSnapshot: 'a', serviceTermsHashSnapshot: 'a'.repeat(64), serviceTermsVersionSnapshot: 'v1',
    }));
    const target = service({ acceptServiceTerms, findOrder });

    await expect(
      target.acceptServiceTerms(customer, orderId, { accepted: true, hash: 'b'.repeat(64), version: 'v1' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not expose another account order terms', async () => {
    const findOrder = vi.fn().mockResolvedValue(null);

    await expect(
      service({ findOrder }).getServiceTerms(
        { ...customer, sub: '00000000-0000-4000-8000-000000000099' }, orderId,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('CommerceService payment review visibility', () => {
  it('keeps the reconciliation queue limited to reviewers', async () => {
    const page = { items: [], nextCursor: null };
    const pagination = parsePagination({});
    const listPaymentReview = vi.fn().mockResolvedValue(page);
    const target = service({ listPaymentReview });

    await expect(target.listPaymentReview(admin, pagination)).resolves.toEqual(page);
    expect(listPaymentReview).toHaveBeenCalledWith(pagination);
    await expect(target.listPaymentReview(customer, pagination)).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('PaymentController', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
  });

  it('exposes the retry contract only to customers and validates the order UUID', async () => {
    let actor = customer;
    const target = service({ paymentRetryDecision: async (owner, id) => {
      if (owner !== customer.sub || id !== orderId) throw new Error('ORDER_NOT_FOUND');
      return { allowed: false, canResume: false, reason: 'ATTEMPT_PENDING' };
    } });
    const module = await Test.createTestingModule({
      controllers: [CommerceController],
      providers: [{ provide: CommerceService, useValue: target }],
    }).overrideGuard(AuthGuard).useValue({ canActivate: (context: ExecutionContext) => {
      context.switchToHttp().getRequest<{ user: typeof customer }>().user = actor;
      return true;
    } }).compile();
    app = module.createNestApplication();
    await app.init();
    const http = app.getHttpServer() as Server;
    await request(http).get(`/orders/${orderId}/payment-retry`).expect(200, { allowed: false, canResume: false, reason: 'ATTEMPT_PENDING' });
    await request(http).get('/orders/invalid/payment-retry').expect(400);
    actor = { ...customer, sub: '00000000-0000-4000-8000-000000000099' };
    await request(http).get(`/orders/${orderId}/payment-retry`).expect(404);
    actor = admin as typeof customer;
    await request(http).get(`/orders/${orderId}/payment-retry`).expect(403);
  });

  it('sends array pages and rejects malformed timestamps and order filters', async () => {
    const history = vi.fn().mockResolvedValue({ items: [{ orderId }], nextCursor: 'next' });
    const module = await Test.createTestingModule({
      controllers: [PaymentController],
      providers: [{ provide: CommerceService, useValue: { listPaymentHistory: history } }],
    }).overrideGuard(AuthGuard).useValue({ canActivate: (context: ExecutionContext) => {
      context.switchToHttp().getRequest<{ user: typeof customer }>().user = customer;
      return true;
    } }).compile();
    app = module.createNestApplication();
    app.useGlobalFilters(new ApiExceptionFilter());
    await app.init();
    const get = () => request(app!.getHttpServer() as Server).get('/payments/history');
    await get().query({ orderId, limit: 1 }).expect('X-Next-Cursor', 'next').expect(200, [{ orderId }]);
    expect(history).toHaveBeenCalledWith(customer, { mode: 'page', limit: 1, cursor: null }, orderId);
    for (const query of [{ orderId: 'bad' }, { orderId: [orderId, orderId] }]) {
      const invalid = await get().query(query).expect(400);
      expect(invalid.body.error.code).toBe('VALIDATION');
    }
    for (const k of [100, '2026-02-30T12:00:00.123456Z', 'not-a-timestamp']) {
      const invalid = await get().query({ cursor: encodeCursor({ k, id: orderId }) }).expect(400);
      expect(invalid.body.error.code).toBe('INVALID_PAGINATION');
    }
    expect(history).toHaveBeenCalledTimes(1);
  });

  it('passes the official SePay X-Secret-Key header to IPN verification', async () => {
    const ingestIpn = vi.fn().mockResolvedValue({
      classification: 'DUPLICATE',
      transactionId: '286c64be-fdcf-4940-8e78-f1a01482d613',
    });
    const module = await Test.createTestingModule({
      controllers: [PaymentController],
      providers: [
        { provide: CommerceService, useValue: { ingestIpn } },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    await app.init();

    const payload = { notification_type: 'ORDER_PAID' };
    await request(app.getHttpServer() as Server)
      .post('/payments/ipn')
      .set('X-Secret-Key', 'sandbox-ipn-secret')
      .send(payload)
      .expect(200);

    expect(ingestIpn).toHaveBeenCalledWith(payload, 'sandbox-ipn-secret');
  });
});
