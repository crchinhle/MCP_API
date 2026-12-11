// Kết nối queue blockchain với các dịch vụ gửi lệnh và đối soát.
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';

import { ChainCommandService } from '../application/chain-command.service.js';
import { BlockchainReconciliationService } from '../application/blockchain-reconciliation.service.js';
import { findChainRpcError, type ChainRpcError } from '../../../platform/blockchain/viem-rpc-transport.js';
import { errorDiagnostics } from '../../../platform/observability/error-diagnostics.js';

export const CHAIN_COMMAND_QUEUE = 'chain-command-trigger';
export const CHAIN_RECONCILIATION_QUEUE = 'chain-reconciliation';
export const CHAIN_FAST_QUEUE = 'chain-fast';
export const CHAIN_COMMAND_JOB = 'poll-postgres';
export const CHAIN_RECONCILIATION_JOB = 'reconcile-postgres';
export const CHAIN_FAST_JOB = 'reconcile-receipts';
const DISPATCH_BATCH_SIZE = 20;
const DISPATCH_BUDGET_MS = 5_000;
const RPC_WARNING_INTERVAL_MS = 60_000;
const RPC_OUTAGE_MS = 5 * RPC_WARNING_INTERVAL_MS;

/** Chia sẻ cơ chế điều khiển vòng chạy cho hai luồng đối soát. */
abstract class ReconciliationProcessor extends WorkerHost {
  private readonly logger = new Logger(this.constructor.name);
  private readonly rpcWarnings = new Map<string, { nextWarningAt: number; repeatCount: number }>();
  private rpcOutage: { startedAt: number; escalated: boolean; failureCount: number } | undefined;

  constructor(protected readonly reconciliation: BlockchainReconciliationService) { super(); }

  protected async run(job: Job, work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
      this.rpcOutage = undefined;
    } catch (error) {
      const context = { event: 'blockchain.reconciliation.failed', jobId: job.id, jobName: job.name };
      const rpc = findChainRpcError(error);
      if (rpc?.code) {
        this.logRpcFailure(context, rpc);
      } else if (rpc) {
        this.logger.error({ ...context, ...this.rpcDiagnostics(rpc), operation: rpc.operation, cause: rpc.failure });
      } else {
        const diagnostics = errorDiagnostics(error);
        const cause = 'cause' in diagnostics ? diagnostics.cause : undefined;
        this.logger.error({ ...context, ...diagnostics,
          cause: cause ?? ('errorMessage' in diagnostics ? diagnostics.errorMessage : 'Error message redacted') });
      }
      throw error;
    }
  }

  private logRpcFailure(context: { event: string; jobId: Job['id']; jobName: string }, error: ChainRpcError): void {
    const now = Date.now();
    const { operation, code, failure } = error;
    const warningKey = failure.reason === 'lag' ? `lag:${failure.rpcCode}` : operation;
    const previous = this.rpcWarnings.get(warningKey);
    const repeatCount = previous ? ++previous.repeatCount : 0;
    const log = { ...context, failureCode: code, operation, ...failure, repeatCount };
    if (failure.reason !== 'lag') {
      const outage = this.rpcOutage ??= { startedAt: now, escalated: false, failureCount: 0 };
      outage.failureCount++;
      const outageMs = now - outage.startedAt;
      if (!outage.escalated && outageMs >= RPC_OUTAGE_MS) {
        outage.escalated = true;
        this.logger.error({ ...this.rpcDiagnostics(error), ...log, cause: failure, outageMs, failureCount: outage.failureCount });
        return;
      }
    }
    if (!previous || now >= previous.nextWarningAt) {
      this.rpcWarnings.set(warningKey, { nextWarningAt: now + RPC_WARNING_INTERVAL_MS, repeatCount: 0 });
      this.logger.warn(log);
    }
  }

  private rpcDiagnostics(error: ChainRpcError) {
    // Keep sanitized frames. Provider messages may contain credentials even
    // when the entire message looks like a machine code.
    const diagnostics = errorDiagnostics(error);
    const frames = 'errorStack' in diagnostics && typeof diagnostics.errorStack === 'string'
      ? diagnostics.errorStack.split('\n').slice(1) : [];
    return { errorMessage: error.operation, errorStack: [`Error: ${error.operation}`, ...frames].join('\n') };
  }
}

/** Thực thi job đối soát định kỳ. */
@Processor(CHAIN_RECONCILIATION_QUEUE, { concurrency: 1 })
export class ChainReconciliationProcessor extends ReconciliationProcessor {
  constructor(reconciliation: BlockchainReconciliationService) { super(reconciliation); }

  /** Điều phối lần đối soát tự động từ job BullMQ. */
  async process(job: Job): Promise<void> {
    if (job.name !== CHAIN_RECONCILIATION_JOB) return;
    await this.run(job, () => this.reconciliation.runAutomatic(`bullmq:reconcile:${job.id ?? 'scheduled'}`));
  }
}

/** Thực thi job xử lý receipt cần đối soát nhanh. */
@Processor(CHAIN_FAST_QUEUE, { concurrency: 1 })
export class ChainFastProcessor extends ReconciliationProcessor {
  constructor(reconciliation: BlockchainReconciliationService) { super(reconciliation); }

  /** Kích hoạt nhánh đối soát receipt nhanh. */
  async process(job: Job): Promise<void> {
    if (job.name !== CHAIN_FAST_JOB) return;
    await this.run(job, () => this.reconciliation.runFast(`bullmq:fast:${job.id ?? 'scheduled'}`));
  }
}

/** Thực thi job lấy và dispatch lệnh blockchain. */
@Processor(CHAIN_COMMAND_QUEUE, { concurrency: 1 })
export class ChainCommandProcessor extends WorkerHost {
  constructor(private readonly commands: ChainCommandService) {
    super();
  }

  /** Gọi dịch vụ xử lý công việc gửi lệnh theo trạng thái hàng đợi. */
  async process(job: Job): Promise<void> {
    if (job.name !== CHAIN_COMMAND_JOB) return;
    const workerId = `bullmq:dispatch:${job.id ?? 'scheduled'}`;
    const deadline = performance.now() + DISPATCH_BUDGET_MS;
    for (let index = 0; index < DISPATCH_BATCH_SIZE && performance.now() < deadline; index += 1) {
      if (await this.commands.processNext(workerId) === null) break;
    }
  }
}
