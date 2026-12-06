import { randomUUID } from 'node:crypto';
import { ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Pool } from 'pg';
import { findChainRpcError } from '../../../platform/blockchain/viem-rpc-transport.js';
import { historicalNonceSchemaMissing } from '../../../platform/observability/error-diagnostics.js';
import type { AuthPrincipal } from '../../identity-access/identity.types.js';
import { ChainCommandService } from './chain-command.service.js';
import type { ReconciliationIndexer } from './rpc-chain-indexer.service.js';
import type { ChainEventRepository } from '../infrastructure/chain-event.repository.js';

const MAX_RECONCILIATION_STEPS = 25;

export class BlockchainReconciliationService {
  constructor(
    private readonly pool: Pool,
    private readonly commands: ChainCommandService,
    private readonly indexer: ReconciliationIndexer,
    private readonly projections: Pick<
      ChainEventRepository,
      'reconcileCanonicalProjections'
      | 'deriveExpiredFromCanonicalChain'
    >,
  ) {}

  async getStatus(actor: AuthPrincipal) {
    if (actor.role !== 'SYSTEM_ADMIN') {
      throw new ForbiddenException();
    }
    return this.readHealth();
  }

  async run(actor: AuthPrincipal) {
    if (actor.role !== 'SYSTEM_ADMIN' && actor.role !== 'SUPPORT_STAFF') {
      throw new ForbiddenException();
    }
    return this.withHttpErrors(() => this.reconcile(`operations:${randomUUID()}`));
  }

  listCommands(actor: AuthPrincipal, page: number, pageSize: number, licenseId?: string) {
    if (actor.role !== 'SYSTEM_ADMIN') throw new ForbiddenException();
    return this.commands.listOpen(page, pageSize, licenseId);
  }

  reconcileCommand(actor: AuthPrincipal, commandId: string) {
    if (actor.role !== 'SYSTEM_ADMIN') throw new ForbiddenException();
    return this.withHttpErrors(async () => {
      const { licenseId, registry } = await this.reconcileCommandOnChain(commandId);
      const canonicalTime = await registry.canonicalTime();
      await this.projections.reconcileCanonicalProjections(1, licenseId, commandId, canonicalTime);
      await this.projections.deriveExpiredFromCanonicalChain(canonicalTime, licenseId);
      return this.commands.readReconciledCommand(commandId);
    });
  }

  reconcileLicense(actor: AuthPrincipal, licenseId: string) {
    if (actor.role !== 'SYSTEM_ADMIN') throw new ForbiddenException();
    return this.withHttpErrors(async () => {
      if (!await this.readLicense(licenseId)) {
        throw new NotFoundException({ code: 'LICENSE_NOT_FOUND', message: 'License was not found.' });
      }
      const result = await this.pool.query<{ id: string }>(
        `SELECT id FROM chain_commands
         WHERE license_id=$1 AND status IN ('SUBMITTED','SUBMITTED_UNKNOWN')
           AND transaction_hash IS NOT NULL AND verified_historical_nonce IS NULL
           AND receipt_status IS DISTINCT FROM 'REVERTED'
         ORDER BY license_command_sequence`,
        [licenseId],
      );
      const reconciledCommandIds: string[] = [];
      for (const { id } of result.rows) {
        await this.reconcileCommandOnChain(id);
        reconciledCommandIds.push(id);
      }
      const canonicalTime = await this.indexer.canonicalTime();
      await this.projections.reconcileCanonicalProjections(1, licenseId, undefined, canonicalTime);
      await this.projections.deriveExpiredFromCanonicalChain(canonicalTime, licenseId);
      return { license: await this.readLicense(licenseId), reconciledCommandIds };
    });
  }

  private async readLicense(licenseId: string) {
    const { rows } = await this.pool.query<{
      licenseId: string; publicLicenseId: string; status: string; expiresAt: Date; lastAppliedChainEventId: string | null;
    }>(`SELECT id AS "licenseId", public_license_id AS "publicLicenseId", status,
               expires_at AS "expiresAt", last_applied_chain_event_id AS "lastAppliedChainEventId"
        FROM licenses WHERE id=$1`, [licenseId]);
    return rows[0];
  }

  private async reconcileCommandOnChain(commandId: string) {
    const { licenseId, transactionHash, registry, receipt } = await this.commands.reconcileCommandReceipt(commandId, async (target, client) => {
      const indexer = await this.indexer.registry(target, client);
      if (!indexer) {
        throw new ConflictException({
          code: 'CHAIN_COMMAND_REGISTRY_UNSUPPORTED', message: 'The command registry is not configured.',
        });
      }
      return indexer;
    });
    if (receipt?.status !== 'REVERTED') {
      await registry.indexCommand(commandId, transactionHash, receipt?.blockNumber);
    }
    return { licenseId, registry };
  }

  private async withHttpErrors<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (historicalNonceSchemaMissing(error)) {
        throw new ServiceUnavailableException({
          code: 'CHAIN_DB_MIGRATION_REQUIRED', message: 'Blockchain database migration required.',
        }, { cause: error });
      }
      const rpc = findChainRpcError(error);
      if (rpc || (error instanceof Error && error.message === 'CHAIN_FINALIZED_HEAD_UNAVAILABLE')) {
        const response = rpc?.quotaExceeded ? {
          code: 'CHAIN_RPC_QUOTA_EXCEEDED', message: 'Blockchain RPC providers have exhausted their quota.',
        } : {
          code: 'CHAIN_RPC_UNAVAILABLE', message: 'Blockchain RPC unavailable.',
        };
        throw new ServiceUnavailableException(response, { cause: error });
      }
      throw error;
    }
  }

  runAutomatic(workerId: string) {
    return this.reconcile(workerId);
  }

  async recoverDeadLetter(
    actor: AuthPrincipal,
    commandId: string,
    request: {
      evidence?: Record<string, unknown>;
      mode: 'REQUEUE_NO_SUBMISSION' | 'RECONCILE_SAME_RAW' | 'ABANDON_REVERTED' | 'ABANDON_NO_EFFECT';
      reason: string;
    },
  ) {
    if (actor.role !== 'SYSTEM_ADMIN') {
      throw new ForbiddenException();
    }
    try {
      return await this.commands.recoverDeadLetter(
        commandId,
        request.mode,
        request.reason,
        request.evidence,
      );
    } catch (error) {
      const code = error instanceof Error ? error.message : 'CHAIN_COMMAND_RECOVERY_FAILED';
      if (code === 'CHAIN_COMMAND_NOT_FOUND') throw new NotFoundException({ code, message: 'Chain command was not found.' });
      throw new ConflictException({ code, message: 'The dead-letter command cannot be recovered in its current state.' });
    }
  }

  private async reconcile(workerId: string) {
    const reconciledCommandIds: string[] = [];
    let indexedEvents = 0;
    for (let index = 0; index < MAX_RECONCILIATION_STEPS; index += 1) {
      const commandId = await this.commands.reconcileUnknown(workerId);
      if (!commandId) break;
      reconciledCommandIds.push(commandId);
    }
    for (let index = 0; index < MAX_RECONCILIATION_STEPS; index += 1) {
      const commandId = await this.commands.reconcileReceipt(workerId);
      if (!commandId) break;
      reconciledCommandIds.push(commandId);
    }
    for (let index = 0; index < MAX_RECONCILIATION_STEPS; index += 1) {
      const count = await this.indexer.poll(workerId);
      if (count === null) break;
      indexedEvents += count;
    }
    const canonicalTime = await this.indexer.canonicalTime();
    const { expiredLicenseIds: repairedExpiries, ...projection } =
      await this.projections.reconcileCanonicalProjections(undefined, undefined, undefined, canonicalTime);
    const expiredLicenseIds = [...repairedExpiries, ...await this.projections.deriveExpiredFromCanonicalChain(canonicalTime)];
    const health = await this.readHealth();
    const processed =
      reconciledCommandIds.length > 0 ||
      indexedEvents > 0 ||
      projection.commandRepairs > 0 ||
      projection.licenseRepairs > 0 ||
      expiredLicenseIds.length > 0;
    return {
      health,
      indexedEvents,
      canonicalTime: canonicalTime.toISOString(),
      expiredLicenseIds,
      processed,
      projection,
      reconciledCommandIds,
    };
  }

  private async readHealth() {
    const health = await this.pool.query<{
      active_without_finality: number;
      pending_events: number;
      reorged_events: number;
      unknown_commands: number;
    }>(
      `SELECT
        (SELECT count(*)::int FROM chain_commands WHERE status='SUBMITTED_UNKNOWN') AS unknown_commands,
        (SELECT count(*)::int FROM chain_events WHERE finality_status='PENDING'
          AND observed_at < now() - interval '5 minutes') AS pending_events,
        (SELECT count(*)::int FROM chain_events WHERE finality_status='REORGED') AS reorged_events,
        (SELECT count(*)::int FROM licenses l LEFT JOIN chain_events e
          ON e.id=l.last_applied_chain_event_id AND e.finality_status='CONFIRMED'
      WHERE l.status IN ('ACTIVE','SUSPENDED','REVOKED') AND e.id IS NULL) AS active_without_finality`,
    );
    return health.rows[0];
  }
}
