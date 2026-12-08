import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiForbiddenResponse, ApiNotFoundResponse, ApiOkResponse, ApiTags, ApiUnprocessableEntityResponse } from '@nestjs/swagger';
import { CommerceService } from '../../commerce-payment/application/commerce.service.js';
import type { AuthPrincipal } from '../../identity-access/identity.types.js';
import { CurrentUser, Roles } from '../../identity-access/security.decorators.js';
import { AuthGuard, RolesGuard } from '../../identity-access/security.guards.js';
import { PromotionsService } from '../application/promotions.service.js';
import {
  AdminPromotionDto, CreatePromotionDto, PromotionDto, PromotionQuoteDto, PublicPromotionDto,
  QuotePromotionDto, UpdatePromotionDto, UpdatePromotionStatusDto,
} from './promotions.dto.js';

@ApiTags('promotions')
@Controller()
export class PromotionsController {
  constructor(
    private readonly service: PromotionsService,
    private readonly commerce: CommerceService,
  ) {}

  @Get('products/:productId/promotions')
  @ApiOkResponse({ type: [PublicPromotionDto] })
  listPublic(@Param('productId', ParseUUIDPipe) productId: string) {
    return this.service.listForProduct(productId);
  }

  @Post('promotions/quote')
  @HttpCode(200)
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('CUSTOMER')
  @ApiBearerAuth()
  @ApiForbiddenResponse()
  @ApiUnprocessableEntityResponse()
  @ApiOkResponse({ type: PromotionQuoteDto })
  quote(@CurrentUser() actor: AuthPrincipal, @Body() dto: QuotePromotionDto) {
    return this.commerce.quotePromotion(actor, dto);
  }

  @Get('provider/promotions')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PROVIDER_ADMIN')
  @ApiBearerAuth()
  @ApiForbiddenResponse()
  @ApiOkResponse({ type: [PromotionDto] })
  listProvider(@CurrentUser() actor: AuthPrincipal) {
    return this.service.listForProvider(actor.sub);
  }

  @Post('provider/promotions')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PROVIDER_ADMIN')
  @ApiBearerAuth()
  @ApiForbiddenResponse()
  @ApiCreatedResponse({ type: PromotionDto })
  create(@CurrentUser() actor: AuthPrincipal, @Body() dto: CreatePromotionDto) {
    return this.service.create(actor.sub, dto);
  }

  @Patch('provider/promotions/:id')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PROVIDER_ADMIN')
  @ApiBearerAuth()
  @ApiForbiddenResponse()
  @ApiNotFoundResponse()
  @ApiOkResponse({ type: PromotionDto })
  update(@CurrentUser() actor: AuthPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePromotionDto) {
    return this.service.update(id, actor.sub, dto);
  }

  @Get('admin/promotions')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('SYSTEM_ADMIN')
  @ApiBearerAuth()
  @ApiForbiddenResponse()
  @ApiOkResponse({ type: [AdminPromotionDto] })
  listAdmin() {
    return this.service.listForAdmin();
  }

  @Patch('admin/promotions/:id/status')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('SYSTEM_ADMIN')
  @ApiBearerAuth()
  @ApiForbiddenResponse()
  @ApiNotFoundResponse()
  @ApiOkResponse({ type: PromotionDto })
  updateStatus(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePromotionStatusDto) {
    return this.service.updateStatus(id, dto.status);
  }
}
