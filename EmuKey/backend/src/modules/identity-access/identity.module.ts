// Lắp ghép dịch vụ danh tính, lưu trữ, email và các guard NestJS.
import { forwardRef, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import { Redis } from 'ioredis';
import { IdentityController } from './identity.controller.js';
import { IdentityRepository } from './identity.repository.js';
import { IdentityService } from './identity.service.js';
import { AuthGuard, OptionalAuthGuard, RolesGuard } from './security.guards.js';
import { Reflector } from '@nestjs/core';
import { Argon2Admission } from '../../platform/security/argon2-admission.js';
import {
  EMAIL_DELIVERY,
  type EmailDeliveryPort,
} from '../operations/application/ports/email-delivery.port.js';
import { OperationsModule } from '../operations/operations.module.js';
import { IdentityEmailDelivery } from './infrastructure/identity-email-delivery.js';

/** Cung cấp các dependency xác thực và phân quyền cho những module gọi đến. */
@Module({
  imports: [forwardRef(() => OperationsModule)],
  controllers: [IdentityController],
  providers: [
    {
      provide: IdentityRepository,
      inject: [Pool],
      useFactory: (pool: Pool) =>
        new IdentityRepository(pool),
    },
    {
      provide: IdentityService,
      inject: [IdentityRepository, Redis, ConfigService, EMAIL_DELIVERY, Argon2Admission],
      useFactory: (
        repo: IdentityRepository,
        redis: Redis,
        c: ConfigService,
        email: EmailDeliveryPort,
        argon2Admission: Argon2Admission,
      ) => {
        return new IdentityService(
          repo,
          redis,
          new TextEncoder().encode(c.getOrThrow('JWT_SECRET')),
          c.getOrThrow<string>('EMAIL_ADAPTER') === 'brevo'
            ? IdentityEmailDelivery.forBrevo(c.getOrThrow<string>('BREVO_API_KEY'), {
              publicWebUrl: c.getOrThrow<string>('WEB_APP_URL'),
              sender: {
                email: c.getOrThrow<string>('BREVO_SENDER_EMAIL'),
                name: c.getOrThrow<string>('BREVO_SENDER_NAME'),
              },
            })
            : new IdentityEmailDelivery(email),
          undefined,
          argon2Admission,
        );
      },
    },
    AuthGuard,
    OptionalAuthGuard,
    RolesGuard,
    Reflector,
  ],
  exports: [AuthGuard, OptionalAuthGuard, RolesGuard, IdentityService],
})
export class IdentityModule {}
