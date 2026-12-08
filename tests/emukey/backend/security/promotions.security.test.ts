import type { Server } from 'node:http';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { CommerceService } from '../../../../EmuKey/backend/src/modules/commerce-payment/application/commerce.service.js';
import { IdentityService } from '../../../../EmuKey/backend/src/modules/identity-access/identity.service.js';
import { PromotionsService } from '../../../../EmuKey/backend/src/modules/promotions/application/promotions.service.js';
import { PromotionsRepository } from '../../../../EmuKey/backend/src/modules/promotions/infrastructure/promotions.repository.js';
import { PromotionsController } from '../../../../EmuKey/backend/src/modules/promotions/presentation/promotions.controller.js';
import { ApiExceptionFilter } from '../../../../EmuKey/backend/src/platform/http/api-exception.filter.js';

const providerId = '00000000-0000-4000-8000-000000000002';
const offerId = '00000000-0000-4000-8000-000000000077';

describe('promotions authorization', () => {
  async function setup() {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const quotePromotion = vi.fn().mockResolvedValue({ code: 'SALE' });
    const module = await Test.createTestingModule({
      controllers: [PromotionsController],
      providers: [
        PromotionsService,
        PromotionsRepository,
        { provide: Pool, useValue: { query } },
        { provide: CommerceService, useValue: { quotePromotion } },
        { provide: IdentityService, useValue: { authenticate: (role: string) => ({ sub: providerId, role }) } },
      ],
    }).compile();
    const app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new ApiExceptionFilter());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    return { app, http: request(app.getHttpServer() as Server), query, quotePromotion };
  }

  it('denies customer access to provider and system management before querying', async () => {
    const { app, http, query } = await setup();
    try {
      const auth = 'Bearer CUSTOMER';
      await http.get('/api/v1/provider/promotions').set('Authorization', auth).expect(403);
      await http.post('/api/v1/provider/promotions').set('Authorization', auth).send({}).expect(403);
      await http.patch(`/api/v1/provider/promotions/${offerId}`).set('Authorization', auth).send({ status: 'PAUSED' }).expect(403);
      await http.get('/api/v1/admin/promotions').set('Authorization', auth).expect(403);
      await http.patch(`/api/v1/admin/promotions/${offerId}/status`).set('Authorization', auth).send({ status: 'PAUSED' }).expect(403);
      expect(query).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('scopes a provider write to the authenticated provider and returns 404 for a foreign code', async () => {
    const { app, http, query } = await setup();
    try {
      const url = `/api/v1/provider/promotions/${offerId}`;
      const response = await http.patch(url).set('Authorization', 'Bearer PROVIDER_ADMIN').send({ status: 'PAUSED' }).expect(404);
      expect(response.body.error).toMatchObject({ code: 'PROMOTION_NOT_FOUND' });
      expect(query).toHaveBeenCalledWith(expect.stringContaining('WHERE id = $1 AND provider_user_id = $2'),
        [offerId, providerId, 'PAUSED']);
      await http.patch(url).set('Authorization', 'Bearer PROVIDER_ADMIN').send({ code: null }).expect(400);
      await http.patch(url).set('Authorization', 'Bearer PROVIDER_ADMIN').send({ providerUserId: offerId }).expect(400);
      expect(query).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });

  it('enforces the quote role and exposes the product list publicly', async () => {
    const { app, http, query, quotePromotion } = await setup();
    try {
      await http.get(`/api/v1/products/${offerId}/promotions`).expect(200, []);
      expect(query).toHaveBeenCalledWith(expect.stringContaining('p.is_public'), [offerId]);
      const body = { planId: offerId, code: 'sale', deviceQuantity: 2, durationMonths: 3 };
      await http.post('/api/v1/promotions/quote').set('Authorization', 'Bearer PROVIDER_ADMIN').send(body).expect(403);
      await http.post('/api/v1/promotions/quote').set('Authorization', 'Bearer CUSTOMER').send(body).expect(200, { code: 'SALE' });
      expect(quotePromotion).toHaveBeenCalledWith({ sub: providerId, role: 'CUSTOMER' }, body);
    } finally {
      await app.close();
    }
  });
});

