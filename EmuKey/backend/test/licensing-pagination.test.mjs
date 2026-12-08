import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { LicenseQueryService } from '../dist/modules/blockchain/application/license-query.service.js';
import { LicenseProjectionRepository } from '../dist/modules/blockchain/infrastructure/license-projection.repository.js';
import { ProviderDeliveryRepository } from '../dist/modules/licensing/infrastructure/provider-delivery.repository.js';
import { parseLicensingPagination } from '../dist/modules/licensing/licensing-pagination.js';
import { LicensingService } from '../dist/modules/licensing/licensing.service.js';
import { decodeCursor, encodeCursor } from '../dist/platform/http/cursor-pagination.js';

const id = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const customer = { sub: id(100), role: 'CUSTOMER', sessionVersion: 1 };
const timestamp = '2026-12-01T10:00:00.000123Z';

test('validates cursor types, calendar dates and lifecycle bigint sequences', () => {
  const cursor = (k) => encodeCursor({ k, id: id(1) });
  const invalid = { status: 400, response: { code: 'INVALID_PAGINATION' } };
  for (const key of [99, '2026-02-30T00:00:00.000000Z', `${timestamp}/1`]) {
    assert.throws(() => parseLicensingPagination({ cursor: cursor(key) }), invalid);
  }
  assert.throws(() => parseLicensingPagination({ cursor: cursor(`${timestamp}/9223372036854775808`) }, true), invalid);
  assert.throws(() => parseLicensingPagination({ limit: '101' }), invalid);
  assert.deepEqual(parseLicensingPagination({ cursor: cursor(`${timestamp}/9223372036854775807`) }, true), {
    mode: 'page', limit: 20, cursor: { k: `${timestamp}/9223372036854775807`, id: id(1) },
  });
});

for (const limit of [5, 90]) {
  test(`customer list batches SQL/Redis and excludes lookahead at limit ${limit}`, async () => {
    const baseRows = Array.from({ length: limit + 1 }, (_, index) => ({ id: id(index + 1), cursor_key: timestamp }));
    const projectionRows = baseRows.slice(0, limit).map(({ id: licenseId }, index) => ({
      id: licenseId,
      fulfillment_mode: index >= 2 && index <= 4 ? 'PROVIDER_HANDOFF' : 'LEGACY_DEVICE',
      provider_delivery_status: index === 4 ? 'PENDING' : 'DELIVERED',
      provider_revision: 2,
      status: 'ACTIVE',
      expires_at: new Date('2099-01-01'),
      activation_key_trust_status: 'TRUSTED',
      activation_command_id: index >= 2 && index <= 4 ? null : id(1000 + index),
      receipt_available: index !== 3 && index !== 5,
    }));
    const query = mock.fn(async (_, args) => ({
      rows: args[1] === limit + 1 ? baseRows : projectionRows,
    }));
    const mget = mock.fn(async (...keys) => keys.map((key) => key.endsWith(id(1001)) ? null : 'envelope'));
    const service = new LicenseQueryService(new LicenseProjectionRepository({ query }), {}, { mget });
    const { items, nextCursor } = await service.list(customer, parseLicensingPagination({ limit }));

    assert.equal(items.length, limit);
    assert.deepEqual(items.slice(0, 5).map((row) => row.activationKeyAvailable), [true, false, true, false, false]);
    assert.equal(items[2].providerAcceptedRevision, 2);
    assert.equal(items[3].keyAvailable, false);
    assert.equal(items[4].providerAcceptedRevision, null);
    assert.equal(query.mock.callCount(), 2);
    assert.deepEqual(query.mock.calls[0].arguments[1], [customer.sub, limit + 1]);
    assert.match(query.mock.calls[0].arguments[0], /FROM licenses WHERE customer_user_id=\$1/);
    assert.deepEqual(query.mock.calls[1].arguments[1], [customer.sub, baseRows.slice(0, limit).map((row) => row.id)]);
    assert.equal(mget.mock.callCount(), 1);
    assert.deepEqual(mget.mock.calls[0].arguments, projectionRows
      .filter((row) => row.activation_command_id && row.receipt_available)
      .map((row) => `activation-envelope:${row.activation_command_id}`));
    assert.deepEqual(decodeCursor(nextCursor), { k: timestamp, id: id(limit) });
    assert.equal('activation_command_id' in items[0], false);
  });
}

test('provider delivery keyset supports owner and status filters alongside legacy offset', async () => {
  const query = mock.fn(async () => ({ rows: [] }));
  const repository = new ProviderDeliveryRepository({ query });
  const cursor = encodeCursor({ k: timestamp, id: id(5) });
  await repository.listPage(customer.sub, 'DELIVERED', parseLicensingPagination({ limit: 2, cursor }));
  await repository.listPage(undefined, undefined, parseLicensingPagination({ cursor }));
  await repository.list(customer.sub, 'DELIVERED', 100);
  const [[scopedSql, scopedArgs], [globalSql, globalArgs], [legacySql, legacyArgs]] =
    query.mock.calls.map((call) => call.arguments);
  assert.match(scopedSql, /provider_user_id=\$2 AND status=\$3 AND \(created_at,id\)<\(\$4::timestamptz,\$5::uuid\)/);
  assert.deepEqual(scopedArgs, [3, customer.sub, 'DELIVERED', timestamp, id(5)]);
  assert.match(globalSql, /WHERE \(created_at,id\)<\(\$2::timestamptz,\$3::uuid\)/);
  assert.deepEqual(globalArgs, [21, timestamp, id(5)]);
  assert.match(legacySql, /LIMIT 50 OFFSET \$3/);
  assert.deepEqual(legacyArgs, [customer.sub, 'DELIVERED', 100]);
});

test('public license verification and activation preserve their 429 responses with atomic Redis limits', async () => {
  const redis = { eval: mock.fn(async () => 31), ttl: mock.fn(async () => 12) };
  const queries = new LicenseQueryService({}, {}, redis);
  const licensing = new LicensingService({}, {}, {}, redis, new Uint8Array(32), {});
  await assert.rejects(queries.verify('verified-license-id-long', 'client'), { status: 429, response: 'Too many requests' });
  await assert.rejects(licensing.limitPublicActivation('client'), {
    status: 429, response: { code: 'RATE_LIMITED', message: 'Too many requests.', retryAfterSeconds: 12 },
  });
  const [verify, activation] = redis.eval.mock.calls.map((call) => call.arguments);
  assert.match(verify[0], /'INCR'[\s\S]*'EXPIRE'/);
  assert.deepEqual(verify.slice(1), [1, 'public-license-verify:client', 60]);
  assert.match(activation[2], /^rate:public-activation:[a-f0-9]{64}$/);
  assert.deepEqual(redis.ttl.mock.calls[0].arguments, [activation[2]]);
});
