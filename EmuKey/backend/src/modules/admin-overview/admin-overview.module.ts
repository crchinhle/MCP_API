import { Module } from '@nestjs/common';

import { IdentityModule } from '../identity-access/identity.module.js';
import { AdminOverviewRepository } from './infrastructure/admin-overview.repository.js';
import { AdminOverviewController } from './presentation/admin-overview.controller.js';

@Module({
  imports: [IdentityModule],
  controllers: [AdminOverviewController],
  providers: [AdminOverviewRepository],
})
export class AdminOverviewModule {}
