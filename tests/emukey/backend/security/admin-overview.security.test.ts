import type { Server } from 'node:http';

import { Test } from '@nestjs/testing';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { AdminOverviewRepository } from '../../../../EmuKey/backend/src/modules/admin-overview/infrastructure/admin-overview.repository.js';
import { AdminOverviewController } from '../../../../EmuKey/backend/src/modules/admin-overview/presentation/admin-overview.controller.js';
import { IdentityService } from '../../../../EmuKey/backend/src/modules/identity-access/identity.service.js';
import { ApiExceptionFilter } from '../../../../EmuKey/backend/src/platform/http/api-exception.filter.js';

describe('admin overview authorization', () => {
  it.each(['CUSTOMER', 'PROVIDER_ADMIN', 'SUPPORT_STAFF'])('denies %s before querying counts', async (role) => {
    const counts = vi.fn();
    const module = await Test.createTestingModule({
      controllers: [AdminOverviewController],
      providers: [
        { provide: AdminOverviewRepository, useValue: { counts } },
        { provide: IdentityService, useValue: { authenticate: vi.fn().mockResolvedValue({ role }) } },
      ],
    }).compile();
    const app = module.createNestApplication({ logger: false });
    try {
      app.setGlobalPrefix('api/v1');
      app.useGlobalFilters(new ApiExceptionFilter());
      await app.init();
      const response = await request(app.getHttpServer() as Server)
        .get('/api/v1/admin/overview-counts').set('Authorization', 'Bearer non-admin').expect(403);
      expect(response.body.error).toMatchObject({ code: 'FORBIDDEN' });
      expect(counts).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
