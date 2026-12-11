// Cung cấp số liệu tổng quan qua API quản trị.
import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';

import { Roles } from '../../identity-access/security.decorators.js';
import { AuthGuard, RolesGuard } from '../../identity-access/security.guards.js';
import { AdminOverviewRepository } from '../infrastructure/admin-overview.repository.js';
import { AdminOverviewCountsDto } from './admin-overview.dto.js';

/** Cung cấp số liệu tổng quan qua API quản trị. */
@ApiTags('admin')
@Controller('admin')
export class AdminOverviewController {
  constructor(private readonly repository: AdminOverviewRepository) {}

  /** Tổng hợp số đếm cho màn hình tổng quan quản trị. */
  @Get('overview-counts')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('SYSTEM_ADMIN')
  @ApiBearerAuth()
  @ApiForbiddenResponse()
  @ApiOkResponse({ type: AdminOverviewCountsDto })
  counts(): Promise<AdminOverviewCountsDto> {
    return this.repository.counts();
  }
}
