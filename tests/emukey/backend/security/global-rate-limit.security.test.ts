import type { INestApplication } from '@nestjs/common';
import { Redis } from 'ioredis';
import type { Server } from 'node:http';
import request from 'supertest';

import { IdentityService } from '../../../../EmuKey/backend/src/modules/identity-access/identity.service.js';

describe('global API rate limits', () => {
  let app: INestApplication | undefined;

  beforeAll(async () => {
    for (const [name, value] of Object.entries({
      NODE_ENV: 'test',
      PORT: '3101',
      DATABASE_URL: 'postgresql://emukey:password@127.0.0.1:1/emukey',
      REDIS_URL: 'redis://127.0.0.1:1',
      CORS_ORIGINS: 'http://localhost:5173',
      TRUST_PROXY_CIDRS: '',
      LOG_LEVEL: 'fatal',
      OTEL_ENABLED: 'false',
      PAYMENT_ADAPTER: 'fake',
      SEPAY_SANDBOX_RECEIPT_TIMING: 'false',
      PAYMENT_WEBHOOK_SECRET: 'test-payment-secret',
      AI_ADAPTER: 'fake',
      EMAIL_ADAPTER: 'fake',
      PUSH_ADAPTER: 'fake',
      EVM_ADAPTER: 'viem',
      EVM_NETWORK: 'sepolia',
      EVM_CHAIN_ID: '11155111',
      EVM_CONFIRMATIONS: '2',
      EVM_CONTRACT_ADDRESS: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
      EVM_DEPLOYMENT_BLOCK: '1',
      EVM_INDEXER_BATCH_SIZE: '500',
      EVM_RPC_HTTP_URL: 'http://127.0.0.1:1',
      EVM_RELAYER_PRIVATE_KEY: `0x${'11'.repeat(32)}`,
      STORAGE_ADAPTER: 'local',
      ACTIVATION_ENVELOPE_ADAPTER: 'redis',
      ACTIVATION_ENVELOPE_KEY: '00'.repeat(32),
      JWT_SECRET: 'test-jwt-secret-32-characters-minimum',
      GLOBAL_RATE_LIMIT_PER_IP_PER_MINUTE: '3',
      GLOBAL_RATE_LIMIT_PER_USER_PER_MINUTE: '1',
    })) vi.stubEnv(name, value);
    const { createApiApplication } = await import('../../../../EmuKey/backend/src/entrypoints/api/create-api-application.js');
    app = await createApiApplication({ logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('limits authenticated requests by sub and blocks the fourth request by IP while exempting health', async () => {
    const api = app!;
    const counts = new Map<string, number>();
    const evaluate = vi.spyOn(api.get(Redis), 'eval').mockImplementation(async (_script, _keys, keyArg) => {
      const key = String(keyArg);
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return [count, 23];
    });
    const identity = api.get(IdentityService);
    const authenticate = vi.spyOn(identity, 'authenticate').mockImplementation(async (sub) => ({
      sub, role: 'CUSTOMER', sessionVersion: 1,
    }));
    vi.spyOn(identity, 'profile').mockImplementation(async (id) => ({
      id,
      email: 'customer@example.test',
      displayName: 'Customer',
      role: 'CUSTOMER',
      status: 'ACTIVE',
      sessionVersion: 1,
      customerType: 'INDIVIDUAL',
      emailVerifiedAt: null,
      organizationName: null,
      phone: null,
      address: null,
    }));
    const http = request(api.getHttpServer() as Server);
    const profile = (sub: string, forwarded: string) => http.get('/api/v1/auth/profile')
      .set('Authorization', `Bearer ${sub}`)
      .set('X-Forwarded-For', forwarded);

    await profile('user-a', '198.51.100.1').expect(200);
    await profile('user-b', '198.51.100.2').expect(200);
    await profile('user-c', '198.51.100.3').expect(200);
    const blocked = await profile('user-d', '198.51.100.4').expect(429).expect('Retry-After', '23');
    expect(blocked.body.error).toMatchObject({ code: 'RATE_LIMITED', message: 'Too many requests.' });
    expect(authenticate).toHaveBeenCalledTimes(3);

    const evaluations = evaluate.mock.calls.length;
    await http.get('/api/v1/health/live').expect(200);
    await http.get('/api/v1/openapi.json').expect(200);
    await http.options('/api/v1/auth/profile')
      .set('Origin', 'http://localhost:5173').set('Access-Control-Request-Method', 'GET').expect(204);
    expect(evaluate).toHaveBeenCalledTimes(evaluations);

    for (const key of counts.keys()) {
      if (key.startsWith('rate:global:ip:')) counts.delete(key);
    }
    await profile('user-a', '198.51.100.1').expect(429).expect('Retry-After', '23');
    expect(authenticate).toHaveBeenCalledTimes(4);
  });
});
