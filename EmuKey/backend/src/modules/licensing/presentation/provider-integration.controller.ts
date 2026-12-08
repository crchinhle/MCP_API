import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiTags,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiQuery,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { ApiCursorPagination, setNextCursorHeader } from '../../../platform/http/cursor-pagination.js';
import {
  CurrentUser,
  Roles,
} from '../../identity-access/security.decorators.js';
import {
  AuthGuard,
  RolesGuard,
} from '../../identity-access/security.guards.js';
import type { AuthPrincipal } from '../../identity-access/identity.types.js';
import { ProviderIntegrationService } from '../application/provider-integration.service.js';
import { ProviderHandoffService } from '../application/provider-handoff.service.js';
import { parseLicensingPagination } from '../licensing-pagination.js';
import {
  ProviderIntegrationStateDto,
  RetryProviderDeliveryDto,
  SaveProviderIntegrationDto,
  ProviderIntegrationViewDto,
  ProviderDeliveryViewDto,
  ProviderActivationQueryDto,
  ProviderKeyActivationDto,
  RemoveProviderDeviceDto,
} from './provider-integration.dto.js';

function pageOffset(value?: string) {
  const page = Number(value ?? 0);
  return Number.isSafeInteger(page) && page >= 0 && page <= 10000
    ? page * 50
    : 0;
}

@ApiTags('provider-integration')
@ApiBearerAuth()
@Controller('provider')
@UseGuards(AuthGuard, RolesGuard)
@Roles('PROVIDER_ADMIN')
export class ProviderIntegrationController {
  constructor(
    private readonly service: ProviderIntegrationService,
    private readonly handoff: ProviderHandoffService,
  ) {}
  @Post('license-activations')
  @Header('Cache-Control', 'no-store')
  @ApiCreatedResponse({ type: ProviderKeyActivationDto, isArray: true })
  activationStatus(@CurrentUser() actor: AuthPrincipal, @Body() body: ProviderActivationQueryDto) {
    return this.handoff.activationStatus(actor.sub, body.licenseIds);
  }
  @Get('license-activations/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: ProviderKeyActivationDto, isArray: true })
  activationDetail(@CurrentUser() actor: AuthPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.handoff.activationStatus(actor.sub, [id], true);
  }
  @Post('license-activations/:id/devices/:deviceId/remove')
  @Header('Cache-Control', 'no-store')
  removeDevice(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
    @Body() body: RemoveProviderDeviceDto,
  ) {
    return this.handoff.removeProviderDevice(actor.sub, id, body.keyVersion, deviceId);
  }
  @Get('integration')
  @ApiOkResponse({
    type: ProviderIntegrationViewDto,
    description: 'Masked integration; configVersion is zero until configured',
  })
  get(@CurrentUser() actor: AuthPrincipal) {
    return this.service.get(actor.sub);
  }
  @Put('integration') @ApiOkResponse({ type: ProviderIntegrationViewDto }) save(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: SaveProviderIntegrationDto,
  ) {
    return this.service.save(actor.sub, body);
  }
  @Post('integration/test')
  @ApiCreatedResponse({ type: ProviderIntegrationViewDto })
  test(@CurrentUser() actor: AuthPrincipal) {
    return this.service.test(actor.sub);
  }
  @Post('integration/state')
  @ApiCreatedResponse({ type: ProviderIntegrationViewDto })
  state(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: ProviderIntegrationStateDto,
  ) {
    return this.service.state(
      actor.sub,
      body.configVersion,
      body.action === 'ENABLE',
    );
  }
  @Get('license-deliveries')
  @ApiCursorPagination({ type: ProviderDeliveryViewDto, isArray: true })
  @ApiQuery({ name: 'page', required: false, type: Number, description: 'Zero-based offset page when limit and cursor are omitted.' })
  async list(
    @CurrentUser() actor: AuthPrincipal,
    @Query('status') status: string | undefined,
    @Query('page') page: string | undefined,
    @Query('cursor') cursor: unknown,
    @Query('limit') limit: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const pagination = parseLicensingPagination({ cursor, limit });
    const { items, nextCursor } = await this.handoff.listDeliveries(actor, status, pageOffset(page), pagination);
    setNextCursorHeader(response, nextCursor);
    return items;
  }
  @Post('license-deliveries/:id/retry') retry(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RetryProviderDeliveryDto,
  ) {
    return this.handoff.retryDelivery(actor, id, body.reason);
  }
}

@ApiTags('licenses')
@ApiBearerAuth()
@Controller('licenses/:id/provider-devices')
@UseGuards(AuthGuard, RolesGuard)
@Roles('CUSTOMER')
export class CustomerProviderDevicesController {
  constructor(private readonly handoff: ProviderHandoffService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: ProviderKeyActivationDto, isArray: true })
  list(@CurrentUser() actor: AuthPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.handoff.customerActivationDetail(actor.sub, id);
  }

  @Post(':deviceId/remove')
  @Header('Cache-Control', 'no-store')
  remove(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
    @Body() body: RemoveProviderDeviceDto,
  ) {
    return this.handoff.removeCustomerDevice(actor.sub, id, body.keyVersion, deviceId);
  }
}

@ApiTags('provider-integration')
@ApiBearerAuth()
@Controller('operations/license-deliveries')
@UseGuards(AuthGuard, RolesGuard)
export class ProviderDeliveryOperationsController {
  constructor(private readonly handoff: ProviderHandoffService) {}
  @Get()
  @Roles('SYSTEM_ADMIN', 'SUPPORT_STAFF')
  @ApiCursorPagination({ type: ProviderDeliveryViewDto, isArray: true })
  @ApiQuery({ name: 'page', required: false, type: Number, description: 'Zero-based offset page when limit and cursor are omitted.' })
  async list(
    @CurrentUser() actor: AuthPrincipal,
    @Query('status') status: string | undefined,
    @Query('page') page: string | undefined,
    @Query('cursor') cursor: unknown,
    @Query('limit') limit: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const pagination = parseLicensingPagination({ cursor, limit });
    const { items, nextCursor } = await this.handoff.listDeliveries(actor, status, pageOffset(page), pagination);
    setNextCursorHeader(response, nextCursor);
    return items;
  }
  @Post(':id/retry') @Roles('SYSTEM_ADMIN') retry(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RetryProviderDeliveryDto,
  ) {
    return this.handoff.retryDelivery(actor, id, body.reason);
  }
}
