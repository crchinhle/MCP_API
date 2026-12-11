// Cung cấp API cấu hình tích hợp, tra cứu giao khóa và quản lý thiết bị phía nhà cung cấp.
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

/** Tiếp nhận thao tác tích hợp và giao khóa trong phạm vi nhà cung cấp. */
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
  /** Trả trạng thái kích hoạt của license thuộc phạm vi quản lý. */
  @Post('license-activations')
  @Header('Cache-Control', 'no-store')
  @ApiCreatedResponse({ type: ProviderKeyActivationDto, isArray: true })
  activationStatus(@CurrentUser() actor: AuthPrincipal, @Body() body: ProviderActivationQueryDto) {
    return this.handoff.activationStatus(actor.sub, body.licenseIds);
  }
  /** Trả chi tiết kích hoạt để nhà cung cấp quản lý thiết bị liên quan. */
  @Get('license-activations/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: ProviderKeyActivationDto, isArray: true })
  activationDetail(@CurrentUser() actor: AuthPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.handoff.activationStatus(actor.sub, [id], true);
  }
  /** Chuyển yêu cầu gỡ thiết bị sang hệ thống quản lý của nhà cung cấp. */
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
  /** Trả cấu hình tích hợp cho tài khoản hiện tại. */
  @Get('integration')
  @ApiOkResponse({
    type: ProviderIntegrationViewDto,
    description: 'Masked integration; configVersion is zero until configured',
  })
  get(@CurrentUser() actor: AuthPrincipal) {
    return this.service.get(actor.sub);
  }
  /** Ghi thay đổi cấu hình và thông tin xác thực tích hợp. */
  @Put('integration') @ApiOkResponse({ type: ProviderIntegrationViewDto }) save(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: SaveProviderIntegrationDto,
  ) {
    return this.service.save(actor.sub, body);
  }
  /** Kiểm tra endpoint của phiên bản cấu hình hiện hành. */
  @Post('integration/test')
  @ApiCreatedResponse({ type: ProviderIntegrationViewDto })
  test(@CurrentUser() actor: AuthPrincipal) {
    return this.service.test(actor.sub);
  }
  /** Yêu cầu bật hoặc tắt tích hợp. */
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
  /** Phân trang các lần giao trong phạm vi mà route cho phép. */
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
  /** Gửi yêu cầu thử giao lại kèm lý do để lưu dấu vận hành. */
  @Post('license-deliveries/:id/retry') retry(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RetryProviderDeliveryDto,
  ) {
    return this.handoff.retryDelivery(actor, id, body.reason);
  }
}

/** Cho khách quản lý thiết bị của license được bàn giao nhà cung cấp. */
@ApiTags('licenses')
@ApiBearerAuth()
@Controller('licenses/:id/provider-devices')
@UseGuards(AuthGuard, RolesGuard)
@Roles('CUSTOMER')
export class CustomerProviderDevicesController {
  constructor(private readonly handoff: ProviderHandoffService) {}

  /** Đọc danh sách thiết bị theo quyền sở hữu license. */
  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: ProviderKeyActivationDto, isArray: true })
  list(@CurrentUser() actor: AuthPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.handoff.customerActivationDetail(actor.sub, id);
  }

  /** Chuyển yêu cầu gỡ thiết bị của khách hàng tới hệ thống đích. */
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

/** Cho quản trị viên theo dõi và xử lý các lần bàn giao. */
@ApiTags('provider-integration')
@ApiBearerAuth()
@Controller('operations/license-deliveries')
@UseGuards(AuthGuard, RolesGuard)
export class ProviderDeliveryOperationsController {
  constructor(private readonly handoff: ProviderHandoffService) {}
  /** Phân trang các lần giao trong phạm vi mà route cho phép. */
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
  /** Gửi yêu cầu thử giao lại kèm lý do để lưu dấu vận hành. */
  @Post(':id/retry') @Roles('SYSTEM_ADMIN') retry(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RetryProviderDeliveryDto,
  ) {
    return this.handoff.retryDelivery(actor, id, body.reason);
  }
}
