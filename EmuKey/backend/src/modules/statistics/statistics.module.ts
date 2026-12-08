import { Module } from '@nestjs/common';

import { IdentityModule } from '../identity-access/identity.module.js';
import { StatisticsService } from './application/statistics.service.js';
import { StatisticsRepository } from './infrastructure/statistics.repository.js';
import { StatisticsController } from './presentation/statistics.controller.js';

@Module({
  imports: [IdentityModule],
  controllers: [StatisticsController],
  providers: [StatisticsService, StatisticsRepository],
})
export class StatisticsModule {}
