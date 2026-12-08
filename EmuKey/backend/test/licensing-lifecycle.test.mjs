import 'reflect-metadata';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { after, before, beforeEach, mock, test } from 'node:test';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { LicensingController } from '../dist/modules/licensing/licensing.controller.js';
import { LicensingRepository } from '../dist/modules/licensing/infrastructure/licensing.repository.js';
import { LicensingService } from '../dist/modules/licensing/licensing.service.js';
import { IdentityService } from '../dist/modules/identity-access/identity.service.js';
import { ApiExceptionFilter } from '../dist/platform/http/api-exception.filter.js';

const licenseId = '9ffdefa5-99f0-4f3a-b346-8830d444f8bc';
const providerId = '9ffdefa5-99f0-4f3a-b346-8830d444f8bd';
const customerId = '9ffdefa5-99f0-4f3a-b346-8830d444f8be';
const principals = {
  provider: { sub: providerId, role: 'PROVIDER_ADMIN', sessionVersion: 1 },
  customer: { sub: customerId, role: 'CUSTOMER', sessionVersion: 1 },
  otherProvider: { sub: customerId, role: 'PROVIDER_ADMIN', sessionVersion: 1 },
  otherCustomer: { sub: providerId, role: 'CUSTOMER', sessionVersion: 1 },
};
const chain = { chainId: 11155111, network: 'sepolia', contractAddress: `0x${'1'.repeat(40)}` };
const query = mock.fn();
const connect = mock.fn();
const repository = new LicensingRepository({ query, connect });
const service = new LicensingService(repository, {}, {}, {}, new Uint8Array(32), chain);
let app;

before(async () => {
  const module = await Test.createTestingModule({
    controllers: [LicensingController],
    providers: [
      { provide: LicensingService, useValue: service },
      { provide: IdentityService, useValue: { authenticate: (token) => principals[token] } },
    ],
  }).compile();
  app = module.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ forbidNonWhitelisted: true, transform: true, whitelist: true }));
  app.useGlobalFilters(new ApiExceptionFilter());
  await app.init();
});

after(async () => { await app?.close(); });
beforeEach(() => { query.mock.resetCalls(); connect.mock.resetCalls(); });

function postLifecycle(body) {
  return request(app.getHttpServer()).post(`/api/v1/licenses/${licenseId}/lifecycle`)
    .set('Authorization', 'Bearer provider').send(body);
}

function getHistory(token) {
  return request(app.getHttpServer()).get(`/api/v1/licenses/${licenseId}/lifecycle-history`)
    .set('Authorization', `Bearer ${token}`);
}

for (const command of ['SUSPEND_LICENSE', 'RESUME_LICENSE', 'REVOKE_LICENSE']) {
  test(`${command} requires a reason`, async () => {
    const { body } = await postLifecycle({ command, confirmed: true }).expect(400);
    assert.equal(body.error.code, 'REASON_REQUIRED');
    assert.equal(connect.mock.callCount(), 0);
  });
}

for (const reason of ['  ab  ', 123, 'a'.repeat(501)]) {
  test(`rejects a reason of type ${typeof reason} and length ${String(reason).length}`, async () => {
    const { body } = await postLifecycle({ command: 'SUSPEND_LICENSE', reason, confirmed: true }).expect(400);
    assert.equal(body.error.code, 'REASON_REQUIRED');
    assert.equal(connect.mock.callCount(), 0);
  });
}

for (const confirmed of [undefined, false, 'true']) {
  test(`requires boolean confirmation when confirmed is ${JSON.stringify(confirmed)}`, async () => {
    const { body } = await postLifecycle({ command: 'REVOKE_LICENSE', reason: 'Account closed', confirmed }).expect(400);
    assert.equal(body.error.code, 'CONFIRMATION_REQUIRED');
    assert.equal(connect.mock.callCount(), 0);
  });
}

test('stores the acting provider and trimmed reason on a new command', async () => {
  const clientQuery = mock.fn(async (sql, parameters) => {
    if (sql.includes('FROM licenses')) {
      return { rows: [{ id: licenseId, provider_user_id: providerId, customer_user_id: customerId,
        status: 'SUSPENDED', activation_commitment: Buffer.alloc(32), expires_at: new Date() }] };
    }
    if (sql.includes('FROM chain_commands latest')) {
      return { rows: [{ id: 'previous', license_command_sequence: '1', basis_chain_event_id: 'event',
        network: chain.network, chain_id: String(chain.chainId), contract_address: chain.contractAddress }] };
    }
    if (sql.includes('INSERT INTO chain_commands')) {
      return { rows: [{ id: parameters[0], license_id: licenseId, status: 'PENDING' }] };
    }
    return { rows: [] };
  });
  connect.mock.mockImplementationOnce(async () => ({ query: clientQuery, release() {} }));
  const { body } = await postLifecycle({ command: 'RESUME_LICENSE', reason: '  Payment cleared  ', confirmed: true }).expect(201);
  assert.equal(body.status, 'PENDING');
  const insert = clientQuery.mock.calls.find(({ arguments: [sql] }) => sql.includes('INSERT INTO chain_commands'));
  assert.deepEqual(JSON.parse(insert.arguments[1][11]), {
    commandId: body.commandId, licenseId, protocolVersion: 1, actorUserId: providerId, reason: 'Payment cleared',
  });
});

const olderCommand = {
  commandId: 'older', action: 'SUSPEND_LICENSE', reason: null, actorUserId: null, actorName: null,
  requestedAt: '2026-11-01T00:00:00.000Z', status: 'PENDING', confirmedAt: null, transactionHash: null,
};
const newerCommand = {
  commandId: 'newer', action: 'RESUME_LICENSE', reason: 'Payment cleared', actorUserId: providerId, actorName: 'Provider Admin',
  requestedAt: '2026-11-02T00:00:00.000Z', status: 'CONFIRMED', confirmedAt: '2026-11-02T00:01:00.000Z',
  transactionHash: `0x${'a'.repeat(64)}`,
};

for (const token of ['provider', 'customer']) {
  test(`returns newest-first lifecycle history to the owning ${token}`, async () => {
    query.mock.mockImplementationOnce(async () => ({ rows: [newerCommand, olderCommand].map((command) => ({
      ...command, requestedAt: new Date(command.requestedAt),
      confirmedAt: command.confirmedAt && new Date(command.confirmedAt),
    })) }));
    const { body } = await getHistory(token).expect(200);
    assert.deepEqual(body, [newerCommand, olderCommand]);
    const [sql, parameters] = query.mock.calls[0].arguments;
    assert.match(sql, /command\.command_type=ANY\(\$4::text\[\]\)/);
    assert.match(sql, /ORDER BY command\.created_at DESC, command\.license_command_sequence DESC/);
    assert.deepEqual(parameters, [licenseId, principals[token].sub, principals[token].role,
      ['SUSPEND_LICENSE', 'RESUME_LICENSE', 'REVOKE_LICENSE'], 501]);
  });
}

for (const [token, ownerColumn] of [['otherProvider', 'provider_user_id'], ['otherCustomer', 'customer_user_id']]) {
  test(`blocks ${token} from seeing history`, async () => {
    query.mock.mockImplementationOnce(async () => ({ rows: [] }));
    const { body } = await getHistory(token).expect(404);
    assert.equal(body.error.code, 'LICENSE_NOT_FOUND');
    const [sql, parameters] = query.mock.calls[0].arguments;
    const { role, sub } = principals[token];
    assert.ok(sql.includes(`($3='${role}' AND license.${ownerColumn}=$2)`));
    assert.deepEqual(parameters.slice(0, 3), [licenseId, sub, role]);
  });
}

test('returns an empty array for an owned license with no lifecycle commands', async () => {
  query.mock.mockImplementationOnce(async () => ({ rows: [{ commandId: null }] }));
  const { body } = await getHistory('provider').expect(200);
  assert.deepEqual(body, []);
});
