import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';

import { ChainCommandService } from '../application/chain-command.service.js';
import { BlockchainReconciliationService } from '../application/blockchain-reconciliation.service.js';
import { findChainRpcError, type ChainRpcError } from '../../../platform/blockchain/viem-rpc-transport.js';
import { errorDiagnostics } from '../../../platform/observability/error-diagnostics.js';

export const CHAIN_COMMAND_QUEUE = 'chain-command-trigger';
export const CHAIN_RECONCILIATION_JOB = 'reconcile-postgres';
const RPC_WARNING_INTERVAL_MS = 60_000;
const RPC_OUTAGE_MS = 5 * RPC_WARNING_INTERVAL_MS;

@Injectable()
export class ChainReconciliationProcessor {
  private readonly logger = new Logger(ChainReconciliationProcessor.name);
  private readonly rpcWarnings = new Map<string, { nextWarningAt: number; repeatCount: number }>();
  private rpcOutage: { startedAt: number; escalated: boolean; failureCount: number } | undefined;

  constructor(private readonly reconciliation: BlockchainReconciliationService) {}

  async process(job: Job): Promise<void> {
    const workerId = `bullmq:reconcile:${job.id ?? 'scheduled'}`;
    try {
      await this.reconciliation.runAutomatic(workerId);
      this.rpcOutage = undefined;
    } catch (error) {
      const context = { event: 'blockchain.reconciliation.failed', jobId: job.id };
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

  private logRpcFailure(context: { event: string; jobId: Job['id'] }, error: ChainRpcError): void {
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

@Processor(CHAIN_COMMAND_QUEUE, { concurrency: 1 })
export class ChainCommandProcessor extends WorkerHost {
  constructor(
    private readonly commands: ChainCommandService,
    private readonly reconciliation: ChainReconciliationProcessor,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === CHAIN_RECONCILIATION_JOB) return this.reconciliation.process(job);
    await this.commands.processNext(`bullmq:dispatch:${job.id ?? 'scheduled'}`);
  }
}
