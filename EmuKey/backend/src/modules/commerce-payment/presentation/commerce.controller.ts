import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { isUUID } from 'class-validator';
import type { Response } from 'express';

import { ApiCursorPagination, cursorTimestampKey, parsePagination, setNextCursorHeader } from '../../../platform/http/cursor-pagination.js';
import type { AuthPrincipal } from '../../identity-access/identity.types.js';
import { SkipGlobalRateLimit } from '../../../platform/http/global-rate-limit.js';
import { CurrentUser, Roles } from '../../identity-access/security.decorators.js';
import { AuthGuard, RolesGuard } from '../../identity-access/security.guards.js';
import { CommerceService } from '../application/commerce.service.js';
import {
  AcceptServiceTermsDto,
  CheckoutSessionDto,
  CreateOrderDto,
  OrderDto,
  OrderTermsDto,
  PaymentHistoryDto,
  PaymentIngestResultDto,
  PaymentReceiptDto,
  PaymentRetryDecisionDto,
  PaymentReviewDto,
  ReviewPaymentDto,
  RenewalPreviewDto,
} from './commerce.dto.js';

interface CommercePageQuery {
  cursor?: unknown;
  limit?: unknown;
}

function parseCommercePage(query: CommercePageQuery) {
  const page = parsePagination(query);
  if (page.cursor) cursorTimestampKey(page.cursor);
  return page;
}

@ApiTags('commerce')
@Controller('orders')
@UseGuards(AuthGuard, RolesGuard)
@Roles('CUSTOMER')
@ApiBearerAuth()
export class CommerceController {
  constructor(private readonly service: CommerceService) {}

  @Post()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Create a purchase or resume an account-owned renewal. No license secret required.' })
  @ApiCreatedResponse({ type: OrderDto })
  @ApiUnprocessableEntityResponse()
  create(
    @CurrentUser() actor: AuthPrincipal,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: CreateOrderDto,
  ) {
    return this.service.createOrder(actor, idempotencyKey, undefined, dto);
  }

  @Get()
  @ApiCursorPagination({ type: OrderDto, isArray: true })
  async list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: CommercePageQuery,
    @Res({ passthrough: true }) response: Response,
  ) {
    const page = await this.service.listOrders(actor, parseCommercePage(query));
    setNextCursorHeader(response, page.nextCursor);
    return page.items;
  }

  @Get('renewal-preview/:licenseId')
  @ApiOkResponse({ type: RenewalPreviewDto })
  @ApiNotFoundResponse()
  renewalPreview(@CurrentUser() actor: AuthPrincipal, @Param('licenseId', ParseUUIDPipe) licenseId: string) {
    return this.service.renewalPreview(actor, licenseId);
  }

  @Get(':id')
  @ApiOkResponse({ type: OrderDto })
  @ApiNotFoundResponse()
  find(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.findOrder(actor, id);
  }

  @Get(':id/service-terms')
  @ApiOperation({ summary: 'Get the platform Service Terms content' })
  @ApiOkResponse({ type: OrderTermsDto })
  @ApiNotFoundResponse()
  serviceTerms(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.getServiceTerms(actor, id);
  }

  @Post(':id/accept-service-terms')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: OrderDto })
  acceptServiceTerms(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AcceptServiceTermsDto,
  ) {
    return this.service.acceptServiceTerms(actor, id, dto);
  }

  @Get(':id/payment-retry')
  @ApiOperation({ summary: 'Check whether a new payment attempt is safe for this order' })
  @ApiOkResponse({ type: PaymentRetryDecisionDto })
  @ApiNotFoundResponse()
  paymentRetryDecision(@CurrentUser() actor: AuthPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.paymentRetryDecision(actor, id);
  }

  @Post(':id/checkout')
  @HttpCode(HttpStatus.OK)
  @ApiHeader({ name: 'X-Checkout-Presentation', required: false, schema: { enum: ['web'] } })
  @ApiOkResponse({ type: CheckoutSessionDto })
  checkout(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('x-checkout-presentation') presentation?: string,
  ) {
    return this.service.checkout(actor, id, presentation === 'web');
  }

  @Post(':id/payment-attempts/:attemptId/simulate')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Request a sandbox bank transfer for an eligible checkout' })
  @ApiNoContentResponse()
  @ApiNotFoundResponse()
  simulatePayment(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
  ) {
    return this.service.simulatePayment(actor, id, attemptId);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: OrderDto })
  cancel(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.cancelOrder(actor, id);
  }
}

@ApiTags('payments')
@Controller('payments')
export class PaymentController {
  constructor(private readonly service: CommerceService) {}

  @Post('sepay-bank/webhook')
  @SkipGlobalRateLimit()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Receive an authenticated SePay bank transfer webhook' })
  @ApiOkResponse({ schema: { type: 'object', required: ['success'], properties: { success: { type: 'boolean' } } } })
  bankWebhook(@Body() payload: unknown, @Headers('authorization') signature?: string) {
    return this.service.ingestBankWebhook(payload, signature);
  }

  @Post('ipn')
  @SkipGlobalRateLimit()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Ingest an idempotent payment provider event' })
  @ApiOkResponse({ type: PaymentIngestResultDto })
  ingest(
    @Body() payload: unknown,
    @Headers('x-secret-key') signature?: string,
  ) {
    return this.service.ingestIpn(payload, signature);
  }

  @Get('history')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('CUSTOMER', 'PROVIDER_ADMIN', 'SYSTEM_ADMIN', 'SUPPORT_STAFF')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List role-scoped durable payment evidence' })
  @ApiCursorPagination({ type: PaymentHistoryDto, isArray: true })
  @ApiQuery({ name: 'orderId', required: false, schema: { type: 'string', format: 'uuid' } })
  async history(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: CommercePageQuery & { orderId?: unknown },
    @Res({ passthrough: true }) response: Response,
  ) {
    const { orderId } = query;
    if (orderId !== undefined && (typeof orderId !== 'string' || !isUUID(orderId, 'loose'))) {
      throw new BadRequestException({ code: 'VALIDATION', message: 'orderId must be a UUID.' });
    }
    const page = await this.service.listPaymentHistory(actor, parseCommercePage(query), orderId);
    setNextCursorHeader(response, page.nextCursor);
    return page.items;
  }

  @Get('review')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('SYSTEM_ADMIN')
  @ApiBearerAuth()
  @ApiCursorPagination({ type: PaymentReviewDto, isArray: true })
  @ApiForbiddenResponse()
  async reviewQueue(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: CommercePageQuery,
    @Res({ passthrough: true }) response: Response,
  ) {
    const page = await this.service.listPaymentReview(actor, parseCommercePage(query));
    setNextCursorHeader(response, page.nextCursor);
    return page.items;
  }

  @Post('review/:id')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('SYSTEM_ADMIN')
  @ApiBearerAuth()
  @ApiOkResponse({ type: PaymentReviewDto })
  @ApiNotFoundResponse()
  @ApiForbiddenResponse()
  review(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewPaymentDto,
  ) {
    return this.service.reviewPayment(actor, id, dto);
  }

  @Get(':id/receipt')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('CUSTOMER', 'PROVIDER_ADMIN', 'SYSTEM_ADMIN', 'SUPPORT_STAFF')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get a receipt derived from durable matched payment evidence' })
  @ApiOkResponse({ type: PaymentReceiptDto })
  @ApiNotFoundResponse()
  getReceipt(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.getPaymentReceipt(actor, id);
  }
}
