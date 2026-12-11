// Điều phối chuẩn bị, gửi và đối soát lệnh blockchain.
import { ConflictException, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { findChainRpcError } from '../../../platform/blockchain/viem-rpc-transport.js';
import type { ActivationEnvelopePort } from './ports/activation-envelope.port.js';
import {
  ChainSubmissionUnknownError,
  type ChainCommandInput,
  type ChainReceipt,
  type ChainRelayerPort,
  type PreparedChainTransaction,
} from './ports/chain-relayer.port.js';
import {
  ChainCommandBusyError,
  ChainCommandClaimLostError,
  UnverifiedNonceReservationError,
  type ChainCommandClaim,
  type ChainCommandRepository,
  type ChainCommandRecord,
} from '../infrastructure/chain-command.repository.js';
import type { ActivationEnvelopeRecoveryService } from './activation-envelope-recovery.service.js';
import type { ProviderHandoffService } from '../../licensing/application/provider-handoff.service.js';

const RPC_RETRY_SECONDS = 2;
const RPC_QUOTA_RETRY_SECONDS = 15;

/** Quản lý các bước chuyển lệnh từ hàng đợi sang transaction đã được đối soát. */
export class ChainCommandService {
  constructor(
    private readonly repository: ChainCommandRepository,
    private readonly relayer: ChainRelayerPort,
    private readonly envelopes: ActivationEnvelopePort,
    private readonly recovery?: ActivationEnvelopeRecoveryService,
    private readonly handoff?: Pick<ProviderHandoffService, 'hasDurableCommandKey'>,
  ) {}

  /** Liệt kê lệnh còn mở thuộc phạm vi vận hành. */
  listOpen(page: number, pageSize: number, licenseId?: string) {
    return this.repository.listOpen(page, pageSize, licenseId);
  }

  /** Đọc trạng thái lệnh sau khi đã thực hiện đối soát. */
  readReconciledCommand(commandId: string) {
    return this.repository.readReconciledCommand(commandId);
  }

  /** Kiểm tra có công việc receipt cần worker quét nhanh. */
  hasFastReceiptWork(): Promise<boolean> {
    return this.repository.hasFastReceiptWork();
  }

  /** Kiểm tra receipt của một lệnh dưới quyền đối soát tương ứng. */
  async reconcileCommandReceipt<T>(
    commandId: string,
    resolveRegistry: (command: Pick<ChainCommandRecord, 'network' | 'chainId' | 'contractAddress'>) => Promise<T>,
  ) {
    try {
      const target = await this.repository.readReceiptTarget(commandId);
      if (!target) throw this.commandNotFound();
      if (target.leaseActive) throw new ChainCommandBusyError();
      if (!this.isReceiptTarget(target.status, target.transactionHash, target.hasHistoricalNonce, target.receiptStatus)) {
        throw this.notReconciliable(target.status);
      }
      const registry = await resolveRegistry(target);
      const transactionHash = target.transactionHash!;
      const receipt = await this.relayer.receipt(transactionHash);
      return await this.repository.withReconciliationClaim(commandId, async (command, client) => {
        if (!command) throw this.commandNotFound();
        if (!this.isReceiptTarget(command.status, command.transactionHash, command.verifiedHistoricalNonce !== undefined, command.receiptStatus)) {
          throw this.notReconciliable(command.status);
        }
        if (command.status !== target.status || command.transactionHash !== transactionHash) throw new ChainCommandBusyError();
        if (receipt && command.receiptStatus !== 'SUCCESS') {
          await this.recordReceipt(commandId, receipt, client);
          if (receipt.status === 'SUCCESS' && command.status === 'SUBMITTED_UNKNOWN' && !command.basisReorged) {
            await this.repository.markSubmitted(commandId, client);
          }
        }
        return { licenseId: command.licenseId, transactionHash, registry, receipt };
      });
    } catch (error) {
      if (error instanceof ChainCommandBusyError) {
        throw new ConflictException({ code: error.message, message: 'Chain command is being processed.' });
      }
      throw error;
    }
  }

  private isReceiptTarget(status: string, hash: string | null, historical: boolean, receipt: string | null) {
    return (status === 'SUBMITTED' || status === 'SUBMITTED_UNKNOWN') && Boolean(hash) && !historical && receipt !== 'REVERTED';
  }

  private commandNotFound() {
    return new NotFoundException({ code: 'CHAIN_COMMAND_NOT_FOUND', message: 'Chain command was not found.' });
  }

  private notReconciliable(status: string) {
    return new ConflictException({
      code: 'CHAIN_COMMAND_NOT_RECONCILABLE',
      message: 'Receipt reconciliation requires a submitted command with a transaction hash.',
      details: { status },
    });
  }

  /** Nhận lease, chuẩn bị transaction và ghi lại kết quả dispatch. */
  async processNext(workerId: string): Promise<string | null> {
    const claimed = await this.repository.claimNext(workerId);
    if (!claimed) return null;
    let command = claimed;
    try {
      if (command.status === 'RETRYABLE_FAILED') {
        await this.repository.markPending(command.commandId, workerId, ...this.claimArgs(command.claim));
        command = { ...command, status: 'PENDING', ...(command.claim ? { claim: { ...command.claim, status: 'PENDING' } } : {}) };
      }
      if (command.commandType === 'ISSUE_LICENSE' || command.commandType === 'ROTATE_KEY') {
        const hasDurableKey = await this.handoff?.hasDurableCommandKey(command) ?? false;
        if (!hasDurableKey && this.recovery) command = await this.recovery.ensure(command);
        const [envelope, durable] = await Promise.all([
          hasDurableKey ? null : this.envelopes.read(command.commandId),
          command.commandType === 'ISSUE_LICENSE'
            ? this.repository.getLicenseCommitment(command.licenseId)
            : this.repository.getRotationCommitment(command.licenseId),
        ]);
        if (
          !durable ||
          command.payload.activationCommitment !== durable.commitment ||
          command.payload.keyVersion !== durable.keyVersion ||
          (!hasDurableKey && (
            !envelope ||
            envelope.licenseId !== command.licenseId ||
            envelope.commitment !== durable.commitment ||
            envelope.keyVersion !== durable.keyVersion
          ))
        ) {
          throw new Error('ACTIVATION_ENVELOPE_PRECONDITION_FAILED');
        }
      }
      const transaction = await this.prepareTransaction(command);
      if (command.claim) {
        // Persist possible submission before RPC. A crash after sending leaves
        // a hash to reconcile, and reorg invalidation can still revoke this lease.
        await this.repository.beginBroadcast(command.commandId, transaction, command.claim);
        command = { ...command, status: 'SUBMITTED', claim: { ...command.claim, status: 'SUBMITTED' } };
      }
      await this.broadcast(command, transaction);
      await this.repository.markSubmitted(command.commandId, ...this.claimArgs(command.claim));
      return command.commandId;
    } catch (error) {
      await this.onWorkerFailure(error, () => {
        if (command.status === 'SUBMITTED' || error instanceof ChainSubmissionUnknownError) {
          return this.repository.markUnknown(command.commandId,
            error instanceof ChainSubmissionUnknownError ? error.transactionHash : undefined, ...this.claimArgs(command.claim));
        }
        const rpc = findChainRpcError(error);
        if (rpc?.code) {
          const delay = rpc.quotaExceeded ? RPC_QUOTA_RETRY_SECONDS : RPC_RETRY_SECONDS;
          return this.repository.markFailure(command.commandId, command.attemptCount, rpc.code, command.claim, delay);
        }
        return this.repository.markFailure(command.commandId, command.attemptCount,
          error instanceof Error ? error.message : 'CHAIN_SUBMIT_FAILED', ...this.claimArgs(command.claim));
      });
      return command.commandId;
    }
  }

  /** Kiểm tra lệnh chưa rõ kết quả gửi dựa trên transaction đã chuẩn bị. */
  async reconcileUnknown(
    workerId: string,
    indexReceipt?: (command: ChainCommandRecord, receipt: ChainReceipt) => Promise<void>,
    freshOnly = false,
  ): Promise<string | null> {
    const command = await this.repository.claimUnknown(workerId, freshOnly);
    if (!command) return null;
    try {
      const transaction = this.requirePrepared(command);
      const receipt = await this.relayer.receipt(transaction.transactionHash);
      if (command.receiptStatus === 'SUCCESS') {
        // A prior receipt is immutable. Confirm against canonical logs from
        // the current receipt, or replay the same bytes if the hash was dropped.
        if (receipt?.status === 'SUCCESS') await indexReceipt?.(command, receipt);
        if (!receipt) await this.broadcast(command, transaction);
        await this.repository.releaseUnknown(command.commandId, ...this.claimArgs(command.claim));
      } else if (receipt) {
        await this.recordReceipt(command.commandId, receipt, command.claim);
      } else {
        await this.broadcast(command, transaction);
        if (command.basisReorged) await this.repository.releaseUnknown(command.commandId, ...this.claimArgs(command.claim));
        else await this.repository.markSubmitted(command.commandId, ...this.claimArgs(command.claim));
      }
      return command.commandId;
    } catch (error) {
      await this.onWorkerFailure(error, () => error instanceof ChainSubmissionUnknownError &&
          command.receiptStatus !== 'SUCCESS' && !command.basisReorged
        ? this.repository.markUnknown(command.commandId, error.transactionHash ?? command.transactionHash ?? undefined, ...this.claimArgs(command.claim))
        : this.repository.releaseUnknown(command.commandId, ...this.claimArgs(command.claim)));
      // A lost rebroadcast response is already recorded as SUBMITTED_UNKNOWN and retried next tick.
      if (freshOnly && !(error instanceof ChainCommandClaimLostError) && !(error instanceof ChainSubmissionUnknownError)) throw error;
      return command.commandId;
    }
  }

  /** Đọc receipt và cập nhật tiến độ lệnh theo bằng chứng quan sát được. */
  async reconcileReceipt(workerId: string, freshOnly = false): Promise<string | null> {
    const command = await this.repository.claimSubmitted(workerId, freshOnly);
    if (!command) return null;
    try {
      const transaction = this.requirePrepared(command);
      const receipt = await this.relayer.receipt(transaction.transactionHash);
      if (!receipt) {
        // A node can drop a submitted transaction. Resend the stored bytes only
        // when the relayer is ready for that nonce, without signing again.
        // pendingNonce is only a rebroadcast hint. The DB still owns the nonce.
        const context = await this.relayer.getSubmissionContext(this.input(command));
        if (context.pendingNonce === transaction.nonce &&
            context.relayerAddress.toLowerCase() === transaction.relayerAddress.toLowerCase()) {
          await this.broadcast(command, transaction);
        }
        await this.repository.releaseSubmitted(command.commandId, ...this.claimArgs(command.claim));
      } else {
        await this.recordReceipt(command.commandId, receipt, command.claim);
      }
      return command.commandId;
    } catch (error) {
      await this.onWorkerFailure(error, () => this.repository.releaseSubmitted(command.commandId, ...this.claimArgs(command.claim)));
      return command.commandId;
    }
  }

  private async onWorkerFailure(error: unknown, update: () => Promise<void>): Promise<void> {
    if (error instanceof ChainCommandClaimLostError) return;
    try {
      await update();
    } catch (failure) {
      if (!(failure instanceof ChainCommandClaimLostError)) throw failure;
    }
  }

  private broadcast(command: ChainCommandRecord, transaction: PreparedChainTransaction): Promise<void> {
    const send = () => this.relayer.broadcast(transaction);
    return command.claim
      ? this.repository.withBroadcastClaim(command.commandId, transaction, command.claim, send)
      : send();
  }

  private claimArgs(claim?: ChainCommandClaim): [] | [ChainCommandClaim] {
    return claim ? [claim] : [];
  }

  private recordReceipt(commandId: string, receipt: ChainReceipt, owner?: PoolClient | ChainCommandClaim) {
    if (receipt.status === 'REVERTED') {
      return owner
        ? this.repository.markReverted(commandId, receipt, owner)
        : this.repository.markReverted(commandId, receipt);
    }
    return owner
      ? this.repository.markReceipt(commandId, receipt, owner)
      : this.repository.markReceipt(commandId, receipt);
  }

  /** Thực hiện phục hồi lệnh với điều kiện và dữ liệu an toàn để gửi lại. */
  recoverDeadLetter(
    commandId: string,
    mode: 'REQUEUE_NO_SUBMISSION' | 'RECONCILE_SAME_RAW' | 'ABANDON_REVERTED' | 'ABANDON_NO_EFFECT',
    reason: string,
    evidence?: Record<string, unknown>,
  ) {
    return this.repository.recoverDeadLetter(commandId, mode, reason, evidence);
  }

  private input(command: ChainCommandRecord): ChainCommandInput {
    return {
      chainId: command.chainId,
      commandId: command.commandId,
      commandType: command.commandType,
      contractAddress: command.contractAddress,
      network: command.network,
      payload: command.payload,
      payloadHash: command.payloadHash,
    };
  }

  private async prepareTransaction(
    command: ChainCommandRecord,
  ): Promise<PreparedChainTransaction> {
    if (command.signedTransaction || command.transactionHash) {
      return this.requirePrepared(command);
    }
    const input = this.input(command);
    const estimate = await this.relayer.estimate(input);
    const context = command.nonce === null || !command.relayerAddress
      ? await this.relayer.getSubmissionContext(input)
      : undefined;
    const relayerAddress = context?.relayerAddress ?? command.relayerAddress!;
    if (estimate.relayerAddress.toLowerCase() !== relayerAddress.toLowerCase()) {
      throw new Error('CHAIN_RELAYER_CHANGED_DURING_PREPARATION');
    }
    const nonce = context
      ? await this.reserveNonce(
        command.commandId,
        relayerAddress,
        context.pendingNonce,
        command.claim,
      )
      : command.nonce!;
    const transaction = await this.relayer.prepare(estimate, nonce);
    if (
      transaction.relayerAddress.toLowerCase() !== relayerAddress.toLowerCase()
    ) {
      throw new Error('CHAIN_RELAYER_CHANGED_DURING_PREPARATION');
    }
    return this.toPrepared(
      await this.repository.markPrepared(command.commandId, transaction, ...this.claimArgs(command.claim)),
    );
  }

  private async reserveNonce(commandId: string, relayerAddress: string, pendingNonce: number, claim?: ChainCommandClaim) {
    try {
      return await (claim
        ? this.repository.reserveNonce(commandId, relayerAddress, pendingNonce, undefined, claim)
        : this.repository.reserveNonce(commandId, relayerAddress, pendingNonce));
    } catch (error) {
      if (!(error instanceof UnverifiedNonceReservationError) ||
          !error.transactionHash || !this.relayer.confirmedTransactionNonce) throw error;
      const nonce = await this.relayer.confirmedTransactionNonce(error.transactionHash, relayerAddress);
      if (nonce === null || nonce >= pendingNonce) throw error;
      return this.repository.reserveNonce(commandId, relayerAddress, pendingNonce, {
        transactionHash: error.transactionHash, nonce,
      }, ...this.claimArgs(claim));
    }
  }

  private requirePrepared(
    command: ChainCommandRecord,
  ): PreparedChainTransaction {
    if (command.verifiedHistoricalNonce !== undefined)
      throw new Error('CHAIN_HISTORICAL_NONCE_MISMATCH');
    if (
      command.nonce === null ||
      !command.relayerAddress ||
      !command.signedTransaction ||
      !command.transactionHash
    ) {
      throw new Error('CHAIN_TRANSACTION_NOT_PREPARED');
    }
    return this.toPrepared(command);
  }

  private toPrepared(command: ChainCommandRecord): PreparedChainTransaction {
    return {
      network: command.network,
      nonce: command.nonce!,
      rawTransaction: command.signedTransaction!,
      relayerAddress: command.relayerAddress!,
      transactionHash: command.transactionHash!,
    };
  }
}
