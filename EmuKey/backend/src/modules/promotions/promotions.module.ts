// Kết nối API khuyến mãi với service và repository.
import { Module } from '@nestjs/common';
import { CommerceModule } from '../commerce-payment/commerce.module.js';
import { IdentityModule } from '../identity-access/identity.module.js';
import { PromotionsService } from './application/promotions.service.js';
import { PromotionsRepository } from './infrastructure/promotions.repository.js';
import { PromotionsController } from './presentation/promotions.controller.js';

/** Kết nối API khuyến mãi với service và repository. */
@Module({
  imports: [CommerceModule, IdentityModule],
  controllers: [PromotionsController],
  providers: [PromotionsRepository, PromotionsService],
})
export class PromotionsModule {}
