import type { Server } from 'node:http';

import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { Redis } from 'ioredis';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { IdentityService } from '../../../../EmuKey/backend/src/modules/identity-access/identity.service.js';
import { StatisticsService } from '../../../../EmuKey/backend/src/modules/statistics/application/statistics.service.js';
import { StatisticsRepository } from '../../../../EmuKey/backend/src/modules/statistics/infrastructure/statistics.repository.js';
import { StatisticsController } from '../../../../EmuKey/backend/src/modules/statistics/presentation/statistics.controller.js';
import { ApiExceptionFilter } from '../../../../EmuKey/backend/src/platform/http/api-exception.filter.js';

describe('statistics authorization', () => {
  const authenticate = vi.fn();
  const provider = vi.fn();
  const admin = vi.fn();
  let app: Awaited<ReturnType<typeof createApp>>;

  async function createApp() {
    const module = await Test.createTestingModule({
      controllers: [StatisticsController],
      providers: [
        StatisticsService,
        { provide: ConfigService, useValue: new ConfigService({ STATISTICS_CACHE_TTL_SECONDS: 0 }) },
        { provide: Redis, useValue: { get: vi.fn(), set: vi.fn() } },
        { provide: StatisticsRepository, useValue: { provider, admin } },
        { provide: IdentityService, useValue: { authenticate } },
      ],
    }).compile();
    const application = module.createNestApplication({ logger: false });
    application.setGlobalPrefix('api/v1');
    application.useGlobalFilters(new ApiExceptionFilter());
    await application.init();
    return application;
  }

  function get(scope: string, query = '') {
    return request(app.getHttpServer() as Server)
      .get(`/api/v1/${scope}/statistics${query}`).set('Authorization', 'Bearer session');
  }

  beforeEach(async () => { app = await createApp(); });
  afterEach(async () => { await app.close(); });

  it.each([
    ['admin', 'PROVIDER_ADMIN'], ['admin', 'CUSTOMER'], ['admin', 'SUPPORT_STAFF'],
    ['provider', 'SYSTEM_ADMIN'], ['provider', 'CUSTOMER'], ['provider', 'SUPPORT_STAFF'],
  ])('denies %s statistics to %s before querying', async (scope, role) => {
    authenticate.mockResolvedValue({ sub: 'actor', role });
    const response = await get(scope).expect(403);
    expect(response.body.error.code).toBe('FORBIDDEN');
    expect(provider).not.toHaveBeenCalled();
    expect(admin).not.toHaveBeenCalled();
  });

  it('scopes provider results to the session even if a different provider is supplied', async () => {
    authenticate.mockResolvedValue({ sub: 'own-provider', role: 'PROVIDER_ADMIN' });
    provider.mockImplementation((providerUserId: string) => ({
      summary: { revenueVnd: providerUserId === 'own-provider' ? 100 : 900, paidOrders: 1 },
    }));
    const response = await get('provider', '?from=2026-12-08&to=2026-12-08&providerUserId=other-provider')
      .expect(200);
    expect(provider).toHaveBeenCalledWith('own-provider', { from: '2026-12-08', to: '2026-12-08' });
    expect(response.body.summary.revenueVnd).toBe(100);
    expect(admin).not.toHaveBeenCalled();
  });

  it('returns INVALID_RANGE for duplicate date parameters', async () => {
    authenticate.mockResolvedValue({ sub: 'actor', role: 'SYSTEM_ADMIN' });
    const response = await get('admin', '?from=2026-12-08&from=2026-12-09').expect(400);
    expect(response.body.error.code).toBe('INVALID_RANGE');
    expect(admin).not.toHaveBeenCalled();
  });
});
