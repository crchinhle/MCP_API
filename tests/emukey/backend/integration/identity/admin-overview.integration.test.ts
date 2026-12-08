import { readFile } from 'node:fs/promises';
import type { Server } from 'node:http';

import type { INestApplication } from '@nestjs/common';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { SignJWT } from 'jose';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { seedBaseline } from '../../../../../EmuKey/backend/src/platform/database/seed-baseline.js';

const admin = '00000000-0000-4000-8000-000000000001';
const provider = '00000000-0000-4000-8000-000000000002';
const secret = 'test-jwt-secret-32-characters-minimum';

describe('admin overview uses the same count rules as the system lists', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let redis: StartedRedisContainer | undefined;
  let pool: Pool | undefined;
  let app: INestApplication | undefined;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('pgvector/pgvector:pg15').start();
    redis = await new RedisContainer('redis:8.2-alpine').start();
    pool = new Pool({ connectionString: postgres.getConnectionUri() });
    await pool.query(await readFile('database/schema.sql', 'utf8'));
    await seedBaseline(pool, 'Identity-test@123');
    await pool.query(
      "INSERT INTO products (provider_user_id, code, name) VALUES ($1, 'overview-a', 'Overview A'), ($1, 'overview-b', 'Overview B')",
      [provider],
    );
    await pool.query(
      "INSERT INTO knowledge_documents (product_id, logical_document_key, version, source_type, title, status, is_current)" +
      " SELECT p.id, 'overview-guide', v.version, 'TXT', 'Overview guide', v.status, v.is_current" +
      " FROM (VALUES ('overview-a', 1, 'READY', false), ('overview-a', 2, 'READY', true)," +
      " ('overview-a', 3, 'READY', false), ('overview-a', 4, 'FAILED', false)," +
      " ('overview-b', 2, 'READY', true), ('overview-b', 1, 'READY', false)) v(code, version, status, is_current)" +
      " JOIN products p ON p.code = v.code",
    );
    await pool.query(
      "INSERT INTO payment_transactions (provider_event_id, amount_minor, classification, review_status, review_reason," +
      " review_resolution, reviewed_by_user_id, reviewed_at, raw_payload, provider_occurred_at)" +
      " VALUES ('overview-open', 1, 'UNMATCHED', 'OPEN', 'Needs review', NULL, NULL, NULL, '{}', now())," +
      " ('overview-closed', 1, 'UNMATCHED', 'OPEN', 'Closed', NULL, NULL, NULL, '{}', now())",
    );
    await pool.query(
      "INSERT INTO payment_transactions (provider_event_id, amount_minor, classification, review_status, review_reason," +
      " review_resolution, reviewed_by_user_id, reviewed_at, raw_payload, provider_occurred_at, received_at)" +
      " SELECT 'overview-filler-' || n, 1, 'UNMATCHED', 'OPEN', 'Closed', NULL," +
      " NULL::uuid, NULL::timestamptz, '{}'::jsonb, now() - interval '1 day', now() - interval '1 day' FROM generate_series(1, 499) n" +
      " UNION ALL SELECT 'overview-old-open', 1, 'UNMATCHED', 'OPEN', 'Old review'," +
      " NULL, NULL, NULL, '{}', now() - interval '2 days', now() - interval '2 days'",
    );
    // Reviews cannot be inserted in a terminal state; close them through the review transition.
    await pool.query(
      "UPDATE payment_transactions SET review_status = 'CLOSED_NO_ACTION', review_resolution = 'NO_ACTION'," +
      " reviewed_by_user_id = $1, reviewed_at = now()" +
      " WHERE provider_event_id = 'overview-closed' OR provider_event_id LIKE 'overview-filler-%'",
      [admin],
    );
    await pool.query(
      "INSERT INTO provider_invitations (email, token_hash, invited_by_user_id, expires_at, accepted_at, accepted_user_id)" +
      " VALUES ('pending-overview@example.test', decode(repeat('aa', 32), 'hex'), $1, now() + interval '1 day', NULL, NULL)," +
      " ('expired-overview@example.test', decode(repeat('bb', 32), 'hex'), $1, now() - interval '1 day', NULL, NULL)," +
      " ('accepted-overview@example.test', decode(repeat('cc', 32), 'hex'), $1, now() - interval '1 day', now() - interval '2 days', $2)",
      [admin, provider],
    );

    Object.assign(process.env, {
      NODE_ENV: 'test', PORT: '3101', DATABASE_URL: postgres.getConnectionUri(), REDIS_URL: redis.getConnectionUrl(),
      CORS_ORIGINS: 'http://localhost:5173', LOG_LEVEL: 'fatal', OTEL_ENABLED: 'false',
      PAYMENT_ADAPTER: 'fake', SEPAY_SANDBOX_RECEIPT_TIMING: 'false', PAYMENT_WEBHOOK_SECRET: 'test-payment-secret',
      AI_ADAPTER: 'fake', EMAIL_ADAPTER: 'fake', PUSH_ADAPTER: 'fake', STORAGE_ADAPTER: 'local',
      EVM_ADAPTER: 'viem', EVM_NETWORK: 'sepolia', EVM_CHAIN_ID: '11155111', EVM_CONFIRMATIONS: '2',
      EVM_CONTRACT_ADDRESS: '0x5FbDB2315678afecb367f032d93F642f64180aa3', EVM_DEPLOYMENT_BLOCK: '1',
      EVM_INDEXER_BATCH_SIZE: '500', EVM_RPC_HTTP_URL: 'http://127.0.0.1:1', EVM_RELAYER_PRIVATE_KEY: '0x' + '11'.repeat(32),
      ACTIVATION_ENVELOPE_ADAPTER: 'redis', ACTIVATION_ENVELOPE_KEY: '00'.repeat(32), JWT_SECRET: secret,
    });
    const { createApiApplication } = await import('../../../../../EmuKey/backend/src/entrypoints/api/create-api-application.js');
    app = await createApiApplication({ logger: false });
    await app.init();
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await Promise.all([postgres?.stop(), redis?.stop()]);
  });

  it('matches list-derived counts including PREVIOUS documents and expired invitations', async () => {
    const token = await new SignJWT({ sessionVersion: 1 })
      .setProtectedHeader({ alg: 'HS256' }).setSubject(admin).sign(new TextEncoder().encode(secret));
    const get = (path: string) => request(app!.getHttpServer() as Server)
      .get('/api/v1' + path).set('Authorization', 'Bearer ' + token).expect(200);
    const [overview, users, documents, payments, invitations] = await Promise.all([
      get('/admin/overview-counts'), get('/auth/users'), get('/knowledge/documents'),
      get('/payments/review'), get('/auth/provider-invitations'),
    ]);
    type Document = { providerUserId: string; logicalDocumentKey: string; version: number; isCurrent: boolean; status: string };
    const docs = documents.body as Document[];
    const key = (document: Document) => JSON.stringify([document.providerUserId, document.logicalDocumentKey]);
    const current = docs.filter((document) => document.isCurrent);
    const pending = docs.filter((document) => document.status === 'READY' && !document.isCurrent &&
      !current.some((other) => key(other) === key(document) && other.version > document.version));
    expect(docs.filter((document) => document.logicalDocumentKey === 'overview-guide' && document.version === 1)).toHaveLength(2);
    expect(pending.filter((document) => document.logicalDocumentKey === 'overview-guide').map((document) => document.version)).toEqual([3]);
    const invitationCounts = { PENDING: 0, EXPIRED: 0, ACCEPTED: 0 };
    for (const invitation of invitations.body as Array<{ status: keyof typeof invitationCounts }>) {
      invitationCounts[invitation.status]++;
    }
    expect(invitationCounts).toEqual({ PENDING: 1, EXPIRED: 1, ACCEPTED: 1 });
    expect(payments.body).toHaveLength(500);
    // Counts cover the whole table: the old OPEN review beyond the 500-row legacy list still counts.
    expect(overview.body.openPaymentReviews).toBe(2);
    expect(overview.body).toEqual({
      totalUsers: users.body.length,
      activeProviderAdmins: users.body.filter((user: { role: string; status: string }) =>
        user.role === 'PROVIDER_ADMIN' && user.status === 'ACTIVE').length,
      publishedDocuments: new Set(current.filter((document) => document.status === 'READY').map(key)).size,
      pendingDocuments: pending.length,
      openPaymentReviews: payments.body.filter((payment: { reviewStatus: string }) => payment.reviewStatus === 'OPEN').length + 1,
      invitations: invitationCounts,
    });
  });
});
