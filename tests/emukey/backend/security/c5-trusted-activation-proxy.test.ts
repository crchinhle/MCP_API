import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import request from 'supertest';

import { AuthGuard, OptionalAuthGuard, RolesGuard } from '../../../../EmuKey/backend/src/modules/identity-access/security.guards.js';
import { LicensingController } from '../../../../EmuKey/backend/src/modules/licensing/licensing.controller.js';
import { LicensingService } from '../../../../EmuKey/backend/src/modules/licensing/licensing.service.js';

it('keys both activation routes by the client IP only when the proxy is trusted', async () => {
  const service = { limitPublicActivation: vi.fn(), challenge: vi.fn(), activate: vi.fn() };
  const module = await Test.createTestingModule({
    controllers: [LicensingController],
    providers: [{ provide: LicensingService, useValue: service }],
  }).overrideGuard(OptionalAuthGuard).useValue({ canActivate: () => true })
    .overrideGuard(AuthGuard).useValue({ canActivate: () => false })
    .overrideGuard(RolesGuard).useValue({ canActivate: () => false }).compile();
  const app = module.createNestApplication<NestExpressApplication>();
  app.set('trust proxy', ['127.0.0.1/32', '::1']);
  await app.init();
  try {
    const http = request(app.getHttpServer() as Server);
    await http.post('/activations/challenge').set('x-forwarded-for', '198.51.100.7').send({}).expect(201);
    await http.post('/activations').set('x-forwarded-for', '198.51.100.8').send({}).expect(201);
    expect(service.limitPublicActivation.mock.calls).toEqual([['198.51.100.7'], ['198.51.100.8']]);

    app.set('trust proxy', false);
    await http.post('/activations').set('x-forwarded-for', '198.51.100.8').send({}).expect(201);
    expect(service.limitPublicActivation).toHaveBeenLastCalledWith(expect.stringMatching(/127\.0\.0\.1|^::1$/));
  } finally {
    await app.close();
  }
});
