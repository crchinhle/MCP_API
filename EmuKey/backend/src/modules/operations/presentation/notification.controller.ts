// Cung cấp API hộp thư và đăng ký thiết bị nhận push.
import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { NotificationDto, NotificationPageDto } from './notification.dto.js';

import { CurrentUser, Roles } from '../../identity-access/security.decorators.js';
import { AuthGuard, RolesGuard } from '../../identity-access/security.guards.js';
import type { AuthPrincipal } from '../../identity-access/identity.types.js';
import { NotificationService } from '../application/notification.service.js';
import { Body } from '@nestjs/common';
import { RegisterPushTokenDto } from './push-token.dto.js';
import { IsInt, IsOptional, IsString, Max, Min, MaxLength } from 'class-validator';
import { Transform } from 'class-transformer';

class NotificationListQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(512)
  cursor?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value)
  @IsInt()
  @Min(1)
  @Max(50)
  limit = 20;
}

/** Cung cấp API hộp thư và đăng ký thiết bị nhận push. */
@ApiTags('notifications')
@Controller('notifications')
@UseGuards(AuthGuard, RolesGuard)
@Roles('CUSTOMER', 'SUPPORT_STAFF', 'PROVIDER_ADMIN', 'SYSTEM_ADMIN')
@ApiBearerAuth()
export class NotificationController {
  constructor(private readonly service: NotificationService) {}

  /** Phân trang hộp thư của tài khoản hiện tại. */
  @Get()
  @ApiOkResponse({ type: NotificationPageDto })
  list(@CurrentUser() actor: AuthPrincipal, @Query() query: NotificationListQueryDto) {
    return this.service.list(actor, query.cursor, query.limit);
  }

  /** Đánh dấu đã đọc cho thông báo thuộc người dùng hiện tại. */
  @Post(':notificationId/read')
  @HttpCode(200)
  @ApiOkResponse({ type: NotificationDto })
  markRead(@CurrentUser() actor: AuthPrincipal, @Param('notificationId', ParseUUIDPipe) notificationId: string) { return this.service.markRead(actor, notificationId); }

  /** Mở chi tiết thông báo thuộc hộp thư hiện tại. */
  @Get(':notificationId') @ApiOkResponse({type:NotificationDto})
  find(@CurrentUser() actor:AuthPrincipal,@Param('notificationId',ParseUUIDPipe) id:string) { return this.service.find(actor,id); }

  /** Gắn token nhận push với tài khoản hiện tại. */
  @Post('push-tokens')
  registerPushToken(@CurrentUser() actor: AuthPrincipal, @Body() dto: RegisterPushTokenDto) { return this.service.registerPushToken(actor, dto.token, dto.provider); }

  /** Hủy đăng ký token push trong phạm vi tài khoản hiện tại. */
  @Post('push-tokens/remove')
  unregisterPushToken(@CurrentUser() actor: AuthPrincipal, @Body() dto: Pick<RegisterPushTokenDto, 'token'>) { return this.service.unregisterPushToken(actor, dto.token); }
}
