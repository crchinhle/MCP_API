// Cung cấp API kích hoạt, quản lý thiết bị và các thao tác vòng đời license.
import {
  Body,
  Controller,
  Param,
  ParseUUIDPipe,
  Post,
  Patch,
  Get,
  HttpCode,
  Req,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiBadRequestResponse, ApiBearerAuth, ApiCreatedResponse, ApiForbiddenResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiParam, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';

import { ApiErrorEnvelopeDto } from '../../platform/http/api-error.dto.js';
import { ApiCursorPagination, setNextCursorHeader } from '../../platform/http/cursor-pagination.js';
import { CurrentUser, Roles } from '../identity-access/security.decorators.js';
import { AuthGuard, OptionalAuthGuard, RolesGuard } from '../identity-access/security.guards.js';
import type { AuthPrincipal } from '../identity-access/identity.types.js';
import {
  ActivateDeviceDto,
  ActivationChallengeDto,
  DeviceChallengeDto,
  EntitlementDto,
  EntitlementRefreshDto,
  EntitlementValidationDto,
  EntitlementVerifyDto,
  LicenseLifecycleDto,
  LicenseLifecycleHistoryItemDto,
  Phase6CommandDto,
  Phase6CommandStatusDto,
  RevokeDeviceDto,
  RemoteRevokeDeviceDto,
  ActivationKeyRecoveryDto,
  RotateActivationKeyDto,
  LicensingActionVerificationDto,
  ResolveLicensingActionDto,
  LicensingActionResolutionDto,
} from './licensing.dto.js';
import { UpdateDeviceMetadataDto } from './licensing.dto.js';
import { LicensingService } from './licensing.service.js';
import { parseLicensingPagination } from './licensing-pagination.js';
import { LicenseDeviceDto } from '../blockchain/presentation/license.dto.js';

/** Áp dụng ràng buộc HTTP và chuyển yêu cầu license tới dịch vụ nghiệp vụ. */
@ApiTags('licensing')
@Controller()
@ApiBearerAuth()
export class LicensingController {
  constructor(private readonly service: LicensingService) {}

  /** Cập nhật thông tin hiển thị của thiết bị theo quyền sở hữu. */
  @Patch('licenses/:licenseId/devices/:deviceId')
  @UseGuards(AuthGuard, RolesGuard) @Roles('CUSTOMER')
  @ApiOkResponse({ type: LicenseDeviceDto })
  updateDevice(@CurrentUser() actor: AuthPrincipal, @Param('licenseId',ParseUUIDPipe) licenseId:string,
    @Param('deviceId',ParseUUIDPipe) deviceId:string,@Body() dto:UpdateDeviceMetadataDto) {
    return this.service.updateDeviceMetadata(actor,licenseId,deviceId,dto);
  }

  /** Khởi tạo challenge cho thiết bị trước bước kích hoạt. */
  @Post('activations/challenge')
  @UseGuards(OptionalAuthGuard)
  @ApiOperation({ summary: 'Create a device challenge; activation challenges resolve the license from the bearer activation key and require no purchaser login' })
  @ApiCreatedResponse({ type: DeviceChallengeDto })
  async challenge(@CurrentUser() actor: AuthPrincipal | undefined, @Body() dto: ActivationChallengeDto, @Req() request: Request) {
    await this.service.limitPublicActivation(request.ip ?? request.socket.remoteAddress ?? 'unknown');
    return this.service.challenge(actor ?? null, dto);
  }

  /** Gửi bằng chứng kích hoạt để tạo hoặc tiếp tục liên kết thiết bị. */
  @Post('activations')
  @UseGuards(OptionalAuthGuard)
  @ApiOperation({ summary: 'Activate a device with a bearer activation key and device proof; no purchaser session is required' })
  @ApiCreatedResponse({ type: LicenseDeviceDto })
  async activate(@CurrentUser() actor: AuthPrincipal | undefined, @Body() dto: ActivateDeviceDto, @Req() request: Request) {
    await this.service.limitPublicActivation(request.ip ?? request.socket.remoteAddress ?? 'unknown');
    return this.service.activate(actor ?? null, dto);
  }

  /** Khởi tạo xác minh bổ sung cho thao tác nhạy cảm. */
  @Post('licenses/action-verification')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('CUSTOMER')
  requestActionVerification(@CurrentUser() actor: AuthPrincipal, @Body() dto: LicensingActionVerificationDto) {
    return this.service.requestActionVerification(actor, dto);
  }

  /** Đổi bằng chứng xác minh lấy token thao tác có phạm vi. */
  @Post('licenses/action-verification/resolve')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('CUSTOMER')
  @ApiOperation({ summary: 'Resolve the licensing action an email token authorizes without consuming it' })
  @HttpCode(200)
  @ApiOkResponse({ type: LicensingActionResolutionDto })
  @ApiForbiddenResponse()
  @ApiUnauthorizedResponse()
  resolveActionVerification(@CurrentUser() actor: AuthPrincipal, @Body() dto: ResolveLicensingActionDto) {
    return this.service.resolveActionVerification(actor, dto.actionToken);
  }

  /** Tra cứu trạng thái thực thi lệnh license theo quyền truy cập. */
  @Get('commands/:commandId')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('CUSTOMER', 'PROVIDER_ADMIN')
  @ApiOkResponse({ type: Phase6CommandStatusDto })
  commandStatus(@CurrentUser() actor: AuthPrincipal, @Param('commandId', ParseUUIDPipe) commandId: string) {
    return this.service.commandStatus(actor, commandId);
  }

  /** Yêu cầu thu hồi liên kết thiết bị bằng dữ liệu xác minh. */
  @Post('licenses/:licenseId/devices/:deviceId/revoke')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('CUSTOMER')
  @ApiCreatedResponse({ type: LicenseDeviceDto })
  revokeDevice(
    @CurrentUser() actor: AuthPrincipal,
    @Param('licenseId', ParseUUIDPipe) licenseId: string,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
    @Body() dto: RevokeDeviceDto,
  ) {
    return this.service.revokeDevice(actor, licenseId, deviceId, dto);
  }

  /** Yêu cầu thu hồi thiết bị từ xa theo quy trình xác thực. */
  @Post('licenses/:licenseId/devices/:deviceId/remote-revoke')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('CUSTOMER')
  @ApiCreatedResponse({ type: LicenseDeviceDto })
  remoteRevokeDevice(
    @CurrentUser() actor: AuthPrincipal,
    @Param('licenseId', ParseUUIDPipe) licenseId: string,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
    @Body() dto: RemoteRevokeDeviceDto,
  ) {
    return this.service.remoteRevokeDevice(actor, licenseId, deviceId, dto);
  }

  /** Yêu cầu thay phiên bản khóa kích hoạt. */
  @Post('licenses/:licenseId/activation-key/rotate')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('CUSTOMER')
  @ApiCreatedResponse({ type: Phase6CommandDto })
  rotate(
    @CurrentUser() actor: AuthPrincipal,
    @Param('licenseId', ParseUUIDPipe) licenseId: string,
    @Body() dto: RotateActivationKeyDto,
  ) {
    return this.service.rotate(actor, licenseId, dto);
  }

  /** Khôi phục khả năng nhận khóa sau khi xác minh danh tính. */
  @Post('licenses/:licenseId/activation-key/recover')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('CUSTOMER')
  @ApiCreatedResponse({ type: Phase6CommandDto })
  recoverActivationKey(
    @CurrentUser() actor: AuthPrincipal,
    @Param('licenseId', ParseUUIDPipe) licenseId: string,
    @Body() dto: ActivationKeyRecoveryDto,
  ) {
    return this.service.recoverActivationKey(actor, licenseId, dto);
  }

  /** Gửi thao tác thay đổi trạng thái license theo quyền được cấp. */
  @Post('licenses/:licenseId/lifecycle')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PROVIDER_ADMIN')
  @ApiParam({ name: 'licenseId', schema: { type: 'string', format: 'uuid' } })
  @ApiCreatedResponse({ type: Phase6CommandDto })
  @ApiBadRequestResponse({
    type: ApiErrorEnvelopeDto,
    description: 'Invalid request. REASON_REQUIRED indicates an invalid reason. CONFIRMATION_REQUIRED indicates that confirmed was not the boolean true.',
  })
  lifecycle(
    @CurrentUser() actor: AuthPrincipal,
    @Param('licenseId', ParseUUIDPipe) licenseId: string,
    @Body() dto: LicenseLifecycleDto,
  ) {
    return this.service.lifecycle(actor, licenseId, dto);
  }

  /** Phân trang lịch sử thay đổi trạng thái license. */
  @Get('licenses/:licenseId/lifecycle-history')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PROVIDER_ADMIN', 'CUSTOMER')
  @ApiOperation({ summary: 'List lifecycle commands for a license owned by the caller, newest first' })
  @ApiParam({ name: 'licenseId', schema: { type: 'string', format: 'uuid' } })
  @ApiCursorPagination({ type: LicenseLifecycleHistoryItemDto, isArray: true })
  @ApiBadRequestResponse({ type: ApiErrorEnvelopeDto, description: 'The license ID or pagination is invalid.' })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto, description: 'The license was not found for the caller.' })
  async lifecycleHistory(
    @CurrentUser() actor: AuthPrincipal,
    @Param('licenseId', ParseUUIDPipe) licenseId: string,
    @Query('cursor') cursor: unknown,
    @Query('limit') limit: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const page = parseLicensingPagination({ cursor, limit }, true);
    const { items, nextCursor } = await this.service.lifecycleHistory(actor, licenseId, page);
    setNextCursorHeader(response, nextCursor);
    return items;
  }

  /** Cấp quyền sử dụng cho thiết bị qua luồng entitlement. */
  @Post('entitlements/issue')
  @UseGuards(OptionalAuthGuard)
  @ApiCreatedResponse({ type: EntitlementDto })
  issueEntitlement(@CurrentUser() actor: AuthPrincipal | undefined, @Body() dto: EntitlementRefreshDto) {
    return this.service.issueEntitlement(actor ?? null, dto);
  }

  /** Làm mới quyền sử dụng khi có bằng chứng hợp lệ. */
  @Post('entitlements/refresh')
  @UseGuards(OptionalAuthGuard)
  @ApiCreatedResponse({ type: EntitlementDto })
  refreshEntitlement(@CurrentUser() actor: AuthPrincipal | undefined, @Body() dto: EntitlementRefreshDto) {
    return this.service.refreshEntitlement(actor ?? null, dto);
  }

  /** Trả kết quả kiểm tra entitlement do client gửi. */
  @Post('entitlements/verify')
  @HttpCode(200)
  @UseGuards(OptionalAuthGuard)
  @ApiOkResponse({ type: EntitlementValidationDto })
  verifyEntitlement(@CurrentUser() actor: AuthPrincipal | undefined, @Body() dto: EntitlementVerifyDto) {
    return this.service.verifyEntitlement(actor ?? null, dto);
  }
}
