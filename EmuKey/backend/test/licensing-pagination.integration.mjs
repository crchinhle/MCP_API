import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Pool } from 'pg';
import request from 'supertest';
import { LicenseController } from '../dist/modules/blockchain/presentation/license.controller.js';
import { LicenseQueryService } from '../dist/modules/blockchain/application/license-query.service.js';
import { LicenseProjectionRepository } from '../dist/modules/blockchain/infrastructure/license-projection.repository.js';
import { IdentityService } from '../dist/modules/identity-access/identity.service.js';
import { LicensingController } from '../dist/modules/licensing/licensing.controller.js';
import { LicensingRepository } from '../dist/modules/licensing/infrastructure/licensing.repository.js';
import { LicensingService } from '../dist/modules/licensing/licensing.service.js';
import { ApiExceptionFilter } from '../dist/platform/http/api-exception.filter.js';
import { decodeCursor } from '../dist/platform/http/cursor-pagination.js';

const id = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const customer = { sub: id(10), role: 'CUSTOMER', sessionVersion: 1 };
const provider = { sub: id(11), role: 'PROVIDER_ADMIN', sessionVersion: 1 };
const otherCustomer = { ...customer, sub: id(12) };
const otherProvider = { ...provider, sub: id(13) };
const actors = { customer, provider, otherCustomer, otherProvider };
const tiedTime = '2026-12-01T10:00:00.000123Z';
const newerTime = '2026-12-01T10:00:00.000124Z';
let app;
let container;
let pool;

before(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg15').start();
  pool = new Pool({ connectionString: container.getConnectionUri() });
  // The fixture isolates read-side SQL and PostgreSQL timestamp/UUID/bigint ordering.
  await pool.query(`
    CREATE TABLE users (id uuid PRIMARY KEY, display_name text, organization_name text);
    CREATE TABLE products (id uuid PRIMARY KEY, name text);
    CREATE TABLE plans (id uuid PRIMARY KEY, name text, version int);
    CREATE TABLE orders (id uuid PRIMARY KEY, plan_name_snapshot text);
    CREATE TABLE licenses (
      id uuid PRIMARY KEY, public_license_id text, origin_order_id uuid, status text, period_start timestamptz,
      expires_at timestamptz, max_active_devices int, active_device_count int, device_state_version bigint,
      activation_key_version int, activation_key_trust_status text, activation_key_last4 text, entitlement_version int,
      created_at timestamptz, updated_at timestamptz, plan_commitment bytea, plan_id uuid, product_id uuid,
      provider_user_id uuid, customer_user_id uuid, last_applied_chain_event_id uuid,
      fulfillment_mode text, provider_revision bigint
    );
    CREATE TABLE chain_commands (
      id uuid PRIMARY KEY, license_id uuid, command_type text, status text, payload jsonb, provider_user_id uuid,
      license_command_sequence bigint, created_at timestamptz, confirmed_at timestamptz, transaction_hash text
    );
    CREATE TABLE chain_events (
      id uuid PRIMARY KEY, transaction_hash text, block_number bigint, confirmation_count int,
      finality_status text, chain_command_id uuid, event_type text
    );
    CREATE TABLE provider_license_deliveries (
      license_id uuid, revision bigint, status text, accepted_at timestamptz, key_version int, receipt_id text
    );
    CREATE TABLE license_key_deliveries (
      license_id uuid, key_version int, customer_user_id uuid, acknowledged_at timestamptz, retry_until timestamptz
    );
  `);
  for (const actor of Object.values(actors)) {
    await pool.query('INSERT INTO users (id, display_name) VALUES ($1,$2)', [actor.sub, actor.role]);
  }
  await pool.query("INSERT INTO products VALUES ($1,'Product')", [id(20)]);
  await pool.query("INSERT INTO plans VALUES ($1,'Plan',1)", [id(21)]);

  for (const [number, createdAt, buyer, seller] of [
    [1, tiedTime, customer, provider],
    [2, tiedTime, customer, provider],
    [3, newerTime, customer, provider],
    [4, newerTime, otherCustomer, otherProvider],
  ]) {
    await pool.query("INSERT INTO orders VALUES ($1,'Purchased plan')", [id(30 + number)]);
    await pool.query(
      `INSERT INTO licenses
        (id,origin_order_id,plan_id,product_id,customer_user_id,provider_user_id,created_at,
         fulfillment_mode,status,expires_at,activation_key_version)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'LEGACY_DEVICE','ACTIVE','2099-01-01',1)`,
      [id(number), id(30 + number), id(21), id(20), buyer.sub, seller.sub, createdAt],
    );
  }
  await pool.query(
    `INSERT INTO chain_commands (id,license_id,command_type,license_command_sequence,created_at,status)
     VALUES ($1,$4,'SUSPEND_LICENSE',1,$5,'CONFIRMED'),
            ($2,$4,'RESUME_LICENSE',2,$5,'CONFIRMED'),
            ($3,$4,'SYNC_ACTIVE_DEVICE_COUNT',3,$6,'CONFIRMED')`,
    [id(52), id(51), id(53), id(3), tiedTime, newerTime],
  );

  const projection = new LicenseProjectionRepository(pool);
  const module = await Test.createTestingModule({
    controllers: [LicenseController, LicensingController],
    providers: [
      { provide: IdentityService, useValue: { authenticate: (token) => actors[token] } },
      { provide: LicenseQueryService, useValue: new LicenseQueryService(projection, {}, {}) },
      { provide: LicensingService, useValue: new LicensingService(new LicensingRepository(pool), projection, {}, {}, new Uint8Array(32), {}) },
    ],
  }).compile();
  app = module.createNestApplication({ logger: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new ApiExceptionFilter());
  await app.init();
}, { timeout: 120_000 });

after(async () => {
  await app?.close();
  await pool?.end();
  await container?.stop();
});

const get = (path, token) => request(app.getHttpServer()).get(`/api/v1/licenses${path}`).set('Authorization', `Bearer ${token}`);

for (const actor of ['customer', 'provider']) {
  test(`lists two keyset pages for the owning ${actor}`, async () => {
    const first = await get('', actor).query({ limit: 2 }).expect(200);
    assert.deepEqual(first.body.map((row) => row.id), [id(3), id(2)]);
    const cursor = first.headers['x-next-cursor'];
    assert.deepEqual(decodeCursor(cursor), { k: tiedTime, id: id(2) });
    const second = await get('', actor).query({ cursor }).expect(200);
    assert.deepEqual(second.body.map((row) => row.id), [id(1)]);
    assert.equal(second.headers['x-next-cursor'], undefined);
  });
}

test('paginates lifecycle history in existing sequence order and checks license ownership', async () => {
  const path = `/${id(3)}/lifecycle-history`;
  const first = await get(path, 'provider').query({ limit: 1 }).expect(200);
  assert.deepEqual(first.body.map((row) => row.commandId), [id(51)]);
  const cursor = first.headers['x-next-cursor'];
  assert.deepEqual(decodeCursor(cursor), { k: `${tiedTime}/2`, id: id(51) });
  const second = await get(path, 'customer').query({ cursor }).expect(200);
  assert.deepEqual(second.body.map((row) => row.commandId), [id(52)]);
  assert.equal(second.headers['x-next-cursor'], undefined);
  await get(path, 'otherProvider').query({ cursor }).expect(404);
  await get(path, 'otherCustomer').query({ cursor }).expect(404);
  const empty = await get(`/${id(1)}/lifecycle-history`, 'customer').query({ cursor }).expect(200);
  assert.deepEqual(empty.body, []);
  const invalid = await get(path, 'customer').query({ cursor: 'bad' }).expect(400);
  assert.equal(invalid.body.error.code, 'INVALID_PAGINATION');
});
