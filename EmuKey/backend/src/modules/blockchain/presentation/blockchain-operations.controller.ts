// Cung cấp API vận hành để kiểm tra tình trạng và đối soát dữ liệu blockchain.
import { Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Body, Query, UseGuards } from '@nestjs/common';
import { ApiBadRequestResponse, ApiBearerAuth, ApiConflictResponse, ApiNotFoundResponse, ApiOkResponse, ApiParam, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import { ApiErrorEnvelopeDto } from '../../../platform/http/api-error.dto.js';

import { Roles } from '../../identity-access/security.decorators.js';
import { CurrentUser } from '../../identity-access/security.decorators.js';
import {
  AuthGuard,
  RolesGuard,
} from '../../identity-access/security.guards.js';
import type { AuthPrincipal } from '../../identity-access/identity.types.js';
import { BlockchainReconciliationService } from '../application/blockchain-reconciliation.service.js';
import {
  BlockchainHealthDto, BlockchainReconciliationDto, ChainCommandListQueryDto,
  ChainCommandReconciliationDto, DeadLetterRecoveryDto, LicenseReconciliationDto, OperationsChainCommandPageDto,
} from './blockchain-reconciliation.dto.js';
import { Phase6CommandDto } from '../../licensing/licensing.dto.js';

/** Ánh xạ thao tác quản trị blockchain sang dịch vụ đối soát. */
@ApiTags('operations')
@Controller('operations/blockchain')
@UseGuards(AuthGuard, RolesGuard)
@Roles('SYSTEM_ADMIN')
@ApiBearerAuth()
export class BlockchainOperationsController {
  constructor(
    private readonly reconciliation: BlockchainReconciliationService,
  ) {}

  /** Trả số liệu sức khỏe của dữ liệu chain. */
  @Get('status')
  @ApiOkResponse({ type: BlockchainHealthDto })
  status(@CurrentUser() actor: AuthPrincipal) {
    return this.reconciliation.getStatus(actor);
  }

  /** Chạy đối soát theo yêu cầu của người vận hành. */
  @Post('reconcile')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: BlockchainReconciliationDto })
  @ApiServiceUnavailableResponse({ type: ApiErrorEnvelopeDto, description: 'CHAIN_DB_MIGRATION_REQUIRED, CHAIN_RPC_UNAVAILABLE, or CHAIN_RPC_QUOTA_EXCEEDED' })
  reconcile(@CurrentUser() actor: AuthPrincipal) {
    return this.reconciliation.run(actor);
  }

  /** Liệt kê lệnh còn cần theo dõi hoặc can thiệp. */
  @Get('commands')
  @ApiOkResponse({ type: OperationsChainCommandPageDto })
  @ApiBadRequestResponse({ type: ApiErrorEnvelopeDto })
  listCommands(@CurrentUser() actor: AuthPrincipal, @Query() query: ChainCommandListQueryDto) {
    return this.reconciliation.listCommands(actor, query.page, query.pageSize, query.licenseId);
  }

  /** Đối soát riêng receipt và log của một lệnh. */
  @Post('commands/:commandId/reconcile')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'commandId', format: 'uuid' })
  @ApiOkResponse({ type: ChainCommandReconciliationDto })
  @ApiBadRequestResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto, description: 'CHAIN_COMMAND_NOT_FOUND' })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto, description: 'CHAIN_COMMAND_NOT_RECONCILABLE, CHAIN_COMMAND_RECONCILIATION_BUSY or CHAIN_COMMAND_REGISTRY_UNSUPPORTED' })
  @ApiServiceUnavailableResponse({ type: ApiErrorEnvelopeDto, description: 'CHAIN_DB_MIGRATION_REQUIRED, CHAIN_RPC_UNAVAILABLE, or CHAIN_RPC_QUOTA_EXCEEDED' })
  reconcileCommand(@CurrentUser() actor: AuthPrincipal, @Param('commandId', ParseUUIDPipe) commandId: string) {
    return this.reconciliation.reconcileCommand(actor, commandId);
  }

  /** Đối soát dữ liệu canonical liên quan đến một license. */
  @Post('licenses/:licenseId/reconcile')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'licenseId', format: 'uuid' })
  @ApiOkResponse({ type: LicenseReconciliationDto })
  @ApiBadRequestResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto, description: 'LICENSE_NOT_FOUND' })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  @ApiServiceUnavailableResponse({ type: ApiErrorEnvelopeDto, description: 'CHAIN_DB_MIGRATION_REQUIRED, CHAIN_RPC_UNAVAILABLE, or CHAIN_RPC_QUOTA_EXCEEDED' })
  reconcileLicense(@CurrentUser() actor: AuthPrincipal, @Param('licenseId', ParseUUIDPipe) licenseId: string) {
    return this.reconciliation.reconcileLicense(actor, licenseId);
  }

  /** Yêu cầu kiểm tra và phục hồi một lệnh dead letter. */
  @Post('dead-letters/:commandId/recover')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: Phase6CommandDto })
  async recoverDeadLetter(
    @CurrentUser() actor: AuthPrincipal,
    @Param('commandId', ParseUUIDPipe) commandId: string,
    @Body() dto: DeadLetterRecoveryDto,
  ) {
    const command = await this.reconciliation.recoverDeadLetter(actor, commandId, dto);
    return { commandId: command.commandId, licenseId: command.licenseId, status: command.status, deviceId: null };
  }
}
