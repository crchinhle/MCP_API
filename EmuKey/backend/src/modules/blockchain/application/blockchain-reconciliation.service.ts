// Điều phối đối soát receipt, event và projection giữa PostgreSQL và blockchain.
import { randomUUID } from 'node:crypto';
import { ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Pool } from 'pg';
import { chainRpcDeadline, findChainRpcError } from '../../../platform/blockchain/viem-rpc-transport.js';
import { historicalNonceSchemaMissing } from '../../../platform/observability/error-diagnostics.js';
import type { AuthPrincipal } from '../../identity-access/identity.types.js';
import { ChainCommandService } from './chain-command.service.js';
import type { ReconciliationIndexer } from './rpc-chain-indexer.service.js';
import type { ChainEventRepository } from '../infrastructure/chain-event.repository.js';

const MAX_RECONCILIATION_STEPS = 25;
const AUTOMATIC_BATCH_SIZE = 100;
const AUTOMATIC_BUDGET_MS = 20_000;
const FAST_HEAD_BUDGET_MS = 1_000;
const FAST_RECEIPT_CHECK_BUDGET_MS = 1_000;
const FAST_RECEIPT_INDEX_BUDGET_MS = 2_000;
const FAST_RECEIPT_CHECK_BATCH_SIZE = 5;
const FAST_UNKNOWN_CHECK_BATCH_SIZE = 2;
const FAST_RECHECK_INTERVAL_MS = 3_000;

/** Kết hợp các bước đối soát cho vận hành thủ công và worker định kỳ. */
export class BlockchainReconciliationService {
  private nextAutomaticPhase = 0;
  private lastFastHead: number | undefined;
  private lastFastCheckAt = -Infinity;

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

  /** Tổng hợp số liệu sức khỏe của dữ liệu blockchain lưu cục bộ. */
  async getStatus(actor: AuthPrincipal) {
    if (actor.role !== 'SYSTEM_ADMIN') {
      throw new ForbiddenException();
    }
    return this.readHealth();
  }

  /** Chạy đối soát và trả báo cáo cho thao tác vận hành. */
  async run(actor: AuthPrincipal) {
    if (actor.role !== 'SYSTEM_ADMIN' && actor.role !== 'SUPPORT_STAFF') {
      throw new ForbiddenException();
    }
    return this.withHttpErrors(async () => ({
      ...await this.reconcile(`operations:${randomUUID()}`),
      health: await this.readHealth(),
    }));
  }

  /** Đọc danh sách lệnh đang cần theo dõi. */
  listCommands(actor: AuthPrincipal, page: number, pageSize: number, licenseId?: string) {
    if (actor.role !== 'SYSTEM_ADMIN') throw new ForbiddenException();
    return this.commands.listOpen(page, pageSize, licenseId);
  }

  /** Đối soát receipt và dữ liệu index liên quan đến lệnh được chọn. */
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

  /** Kiểm tra lịch sử một license và cập nhật projection theo dữ liệu canonical. */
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
    const { licenseId, transactionHash, registry, receipt } = await this.commands.reconcileCommandReceipt(commandId, async (target) => {
      const indexer = await this.indexer.registry(target);
      if (!indexer) {
        throw new ConflictException({
          code: 'CHAIN_COMMAND_REGISTRY_UNSUPPORTED', message: 'The command registry is not configured.',
        });
      }
      return indexer;
    });
    if (receipt?.status !== 'REVERTED') {
      await registry.indexCommand(commandId, transactionHash, receipt ?? undefined);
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

  /** Chạy đối soát định kỳ cho công việc blockchain còn tồn. */
  runAutomatic(workerId: string, deadline = AbortSignal.timeout(AUTOMATIC_BUDGET_MS)) {
    return chainRpcDeadline.run(deadline, () => this.reconcile(workerId, deadline));
  }

  /** Ưu tiên đối soát công việc receipt cần xử lý nhanh. */
  async runFast(workerId: string): Promise<void> {
    if (!await this.commands.hasFastReceiptWork()) return;
    const latestBlock = await chainRpcDeadline.run(
      AbortSignal.timeout(FAST_HEAD_BUDGET_MS), () => this.indexer.latestBlock(),
    );
    const previousHead = this.lastFastHead;
    this.lastFastHead = latestBlock;
    const now = performance.now();
    if (previousHead !== undefined && latestBlock <= previousHead && now - this.lastFastCheckAt < FAST_RECHECK_INTERVAL_MS) return;
    this.lastFastCheckAt = now;

    const receiptDeadline = AbortSignal.timeout(FAST_RECEIPT_CHECK_BUDGET_MS);
    const unknownDeadline = AbortSignal.timeout(FAST_RECEIPT_CHECK_BUDGET_MS);
    const checks = await Promise.allSettled([
      chainRpcDeadline.run(receiptDeadline, () => this.reconcileCommands(
        () => this.commands.reconcileReceipt(workerId, true), [], receiptDeadline, FAST_RECEIPT_CHECK_BATCH_SIZE,
      )),
      chainRpcDeadline.run(unknownDeadline, () => this.reconcileCommands(
        () => this.reconcileUnknown(workerId, true), [], unknownDeadline, FAST_UNKNOWN_CHECK_BATCH_SIZE,
      )),
    ]);
    const failures = checks.flatMap((check) => check.status === 'rejected' ? [check.reason as unknown] : []);
    // Event confirmation applies the license projection in the same transaction.
    try {
      await chainRpcDeadline.run(
        AbortSignal.timeout(FAST_RECEIPT_INDEX_BUDGET_MS), () => this.indexer.pollReceiptBlocks(latestBlock),
      );
    } catch (error) {
      failures.push(error);
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new AggregateError(failures, 'CHAIN_FAST_RECONCILIATION_FAILED', {
        cause: failures.find((error) => findChainRpcError(error)) ?? failures[0],
      });
    }
  }

  /** Yêu cầu đưa lệnh dead letter hợp lệ trở lại xử lý. */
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

  private async reconcile(workerId: string, deadline?: AbortSignal) {
    const reconciledCommandIds: string[] = [];
    let indexedEvents = 0;
    let repaired: Awaited<ReturnType<BlockchainReconciliationService['repairProjections']>> | undefined;
    const phases = [
      () => this.reconcileCommands(() => this.reconcileUnknown(workerId), reconciledCommandIds, deadline),
      () => this.reconcileCommands(() => this.commands.reconcileReceipt(workerId), reconciledCommandIds, deadline),
      async () => {
        for (let index = 0; index < MAX_RECONCILIATION_STEPS && !deadline?.aborted; index += 1) {
          const count = await this.indexer.poll(workerId);
          if (count === null) break;
          indexedEvents += count;
        }
      },
      async () => { repaired = await this.repairProjections(deadline); },
    ];
    // Give every phase a turn at the start of a tick when another phase keeps exhausting the budget.
    const start = deadline ? this.nextAutomaticPhase : 0;
    if (deadline) this.nextAutomaticPhase = (start + 1) % phases.length;
    for (let offset = 0; offset < phases.length; offset++) {
      deadline?.throwIfAborted();
      await phases[(start + offset) % phases.length]!();
    }
    const { canonicalTime, expiredLicenseIds, projection } = repaired!;
    return {
      indexedEvents,
      canonicalTime: canonicalTime.toISOString(),
      expiredLicenseIds,
      processed: reconciledCommandIds.length > 0 || indexedEvents > 0 || projection.commandRepairs > 0 ||
        projection.licenseRepairs > 0 || expiredLicenseIds.length > 0,
      projection,
      reconciledCommandIds,
    };
  }

  private reconcileUnknown(workerId: string, freshOnly = false) {
    return this.commands.reconcileUnknown(workerId, async (command, receipt) => {
      const registry = await this.indexer.registry(command);
      await registry?.indexCommand(command.commandId, receipt.transactionHash, receipt);
    }, freshOnly);
  }

  private async reconcileCommands(
    reconcileOne: () => Promise<string | null>, ids: string[], deadline?: AbortSignal,
    limit = MAX_RECONCILIATION_STEPS,
  ) {
    for (let index = 0; index < limit && !deadline?.aborted; index += 1) {
      const commandId = await reconcileOne();
      if (!commandId) break;
      ids.push(commandId);
    }
  }

  private async repairProjections(deadline?: AbortSignal) {
    deadline?.throwIfAborted();
    const canonicalTime = await this.indexer.canonicalTime();
    deadline?.throwIfAborted();
    const { expiredLicenseIds: repairedExpiries, ...projection } = deadline
      ? await this.projections.reconcileCanonicalProjections(AUTOMATIC_BATCH_SIZE, undefined, undefined, canonicalTime, true)
      : await this.projections.reconcileCanonicalProjections(undefined, undefined, undefined, canonicalTime);
    const derivedExpiries = deadline
      ? (deadline.aborted ? [] : await this.projections.deriveExpiredFromCanonicalChain(canonicalTime, undefined, AUTOMATIC_BATCH_SIZE))
      : await this.projections.deriveExpiredFromCanonicalChain(canonicalTime);
    return { canonicalTime, expiredLicenseIds: [...repairedExpiries, ...derivedExpiries], projection };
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
