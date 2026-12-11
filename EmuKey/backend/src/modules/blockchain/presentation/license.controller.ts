// Cung cấp API tra cứu license, nhận khóa kích hoạt và xác minh công khai.
import {
  Controller,
  Body,
  Header,
  Get,
  Ip,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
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
import { parseLicensingPagination } from '../../licensing/licensing-pagination.js';
import { LicenseQueryService } from '../application/license-query.service.js';
import {
  ActivationKeyDto,
  LicenseProjectionDto,
  LicenseDeviceDto,
  PublicLicenseVerificationDto,
  RetrieveActivationKeyDto,
  AcknowledgeActivationKeyDto,
} from './license.dto.js';

/** Áp dụng xác thực và phạm vi sở hữu cho truy vấn license và thao tác giao khóa. */
@ApiTags('licenses')
@Controller('licenses')
export class LicenseController {
  constructor(private readonly service: LicenseQueryService) {}

  /** Trả danh sách license đã phân trang theo vai trò của người gọi. */
  @Get()
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('CUSTOMER', 'PROVIDER_ADMIN')
  @ApiBearerAuth()
  @ApiCursorPagination({ type: LicenseProjectionDto, isArray: true })
  async list(
    @CurrentUser() actor: AuthPrincipal,
    @Query('cursor') cursor: unknown,
    @Query('limit') limit: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { items, nextCursor } = await this.service.list(actor, parseLicensingPagination({ cursor, limit }));
    setNextCursorHeader(response, nextCursor);
    return items;
  }

  /** Trả chi tiết projection trong phạm vi được phép đọc. */
  @Get(':id')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('CUSTOMER', 'PROVIDER_ADMIN')
  @ApiBearerAuth()
  @ApiOkResponse({ type: LicenseProjectionDto })
  find(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.find(actor, id);
  }

  /** Liệt kê thiết bị của license khách hàng đang quản lý. */
  @Get(':id/devices')
  @UseGuards(AuthGuard, RolesGuard)
  @ApiBearerAuth()
  @Roles('CUSTOMER')
  @ApiOkResponse({ type: LicenseDeviceDto, isArray: true })
  listDevices(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.listDevices(actor, id);
  }

  /** Yêu cầu nhận khóa kích hoạt với delivery ID phục vụ retry. */
  @Post(':id/activation-key/retrieve')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('CUSTOMER')
  @ApiBearerAuth()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Claim one confirmed key delivery with bounded idempotent retries' })
  @ApiCreatedResponse({ type: ActivationKeyDto })
  retrieve(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RetrieveActivationKeyDto,
  ) {
    return this.service.retrieveActivation(actor, id, dto.deliveryId);
  }

  /** Xác nhận đã nhận khóa để kết thúc cửa sổ giao. */
  @Post(':id/activation-key/ack')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('CUSTOMER')
  @Header('Cache-Control', 'no-store')
  acknowledge(@CurrentUser() actor: AuthPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AcknowledgeActivationKeyDto) {
    return this.service.acknowledgeActivation(actor,id,dto.deliveryId,dto.keyVersion);
  }
}

/** Cung cấp endpoint xác minh license công khai theo mã. */
@ApiTags('public')
@Controller('public/licenses')
export class PublicLicenseController {
  constructor(private readonly service: LicenseQueryService) {}

  /** Trả bằng chứng xác minh và trạng thái lịch sử cho mã license công khai. */
  @Get(':publicId/verify')
  @ApiOperation({ summary: 'Verify an allowlisted public license projection' })
  @ApiOkResponse({ type: PublicLicenseVerificationDto })
  verify(@Param('publicId') publicId: string, @Ip() requester: string) {
    return this.service.verify(publicId, requester);
  }
}
