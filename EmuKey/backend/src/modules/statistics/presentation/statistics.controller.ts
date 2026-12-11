// Cung cấp báo cáo theo khoảng ngày cho nhà cung cấp và quản trị viên.
import { applyDecorators, Controller, Get, Query, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiBearerAuth, ApiForbiddenResponse, ApiOkResponse, ApiQuery, ApiTags,
} from '@nestjs/swagger';

import { CurrentUser, Roles } from '../../identity-access/security.decorators.js';
import { AuthGuard, RolesGuard } from '../../identity-access/security.guards.js';
import type { AuthPrincipal } from '../../identity-access/identity.types.js';
import { StatisticsService } from '../application/statistics.service.js';
import { AdminStatisticsDto, ProviderStatisticsDto } from './statistics.dto.js';

function ApiStatisticsRange() {
  const date = { type: 'string', format: 'date' } as const;
  return applyDecorators(
    ApiQuery({ name: 'from', required: false, schema: date, description: 'Inclusive Vietnam date, defaults to 29 days before to' }),
    ApiQuery({ name: 'to', required: false, schema: date, description: 'Inclusive Vietnam date, defaults to today' }),
    ApiBadRequestResponse({ description: 'INVALID_RANGE. Expected an inclusive range of at most 366 days.' }),
  );
}

/** Cung cấp báo cáo theo khoảng ngày cho nhà cung cấp và quản trị viên. */
@Controller()
@UseGuards(AuthGuard, RolesGuard)
@ApiBearerAuth()
@ApiForbiddenResponse()
export class StatisticsController {
  constructor(private readonly service: StatisticsService) {}

  /** Lấy báo cáo bán hàng giới hạn theo nhà cung cấp và khoảng ngày. */
  @Get('provider/statistics')
  @Roles('PROVIDER_ADMIN')
  @ApiTags('provider')
  @ApiStatisticsRange()
  @ApiOkResponse({ type: ProviderStatisticsDto })
  provider(
    @CurrentUser() actor: AuthPrincipal,
    @Query('from') from: unknown,
    @Query('to') to: unknown,
  ): Promise<ProviderStatisticsDto> {
    return this.service.provider(actor.sub, from, to);
  }

  /** Lấy báo cáo toàn hệ thống trong khoảng ngày được yêu cầu. */
  @Get('admin/statistics')
  @Roles('SYSTEM_ADMIN')
  @ApiTags('admin')
  @ApiStatisticsRange()
  @ApiOkResponse({ type: AdminStatisticsDto })
  admin(@Query('from') from: unknown, @Query('to') to: unknown): Promise<AdminStatisticsDto> {
    return this.service.admin(from, to);
  }
}
