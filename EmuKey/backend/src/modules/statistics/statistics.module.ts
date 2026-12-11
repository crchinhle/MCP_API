// Đăng ký các thành phần lập báo cáo thống kê.
import { Module } from '@nestjs/common';

import { IdentityModule } from '../identity-access/identity.module.js';
import { StatisticsService } from './application/statistics.service.js';
import { StatisticsRepository } from './infrastructure/statistics.repository.js';
import { StatisticsController } from './presentation/statistics.controller.js';

/** Đăng ký các thành phần lập báo cáo thống kê. */
@Module({
  imports: [IdentityModule],
  controllers: [StatisticsController],
  providers: [StatisticsService, StatisticsRepository],
})
export class StatisticsModule {}
