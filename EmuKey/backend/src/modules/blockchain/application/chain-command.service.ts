import { ConflictException, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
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
  UnverifiedNonceReservationError,
  type ChainCommandRepository,
  type ChainCommandRecord,
} from '../infrastructure/chain-command.repository.js';
import type { ActivationEnvelopeRecoveryService } from './activation-envelope-recovery.service.js';
import type { ProviderHandoffService } from '../../licensing/application/provider-handoff.service.js';

export class ChainCommandService {
  constructor(
    private readonly repository: ChainCommandRepository,
    private readonly relayer: ChainRelayerPort,
    private readonly envelopes: ActivationEnvelopePort,
    private readonly recovery?: ActivationEnvelopeRecoveryService,
    private readonly handoff?: Pick<ProviderHandoffService, 'hasDurableCommandKey'>,
  ) {}

  listOpen(page: number, pageSize: number, licenseId?: string) {
    return this.repository.listOpen(page, pageSize, licenseId);
  }

  readReconciledCommand(commandId: string) {
    return this.repository.readReconciledCommand(commandId);
  }

  async reconcileCommandReceipt<T>(
    commandId: string,
    resolveRegistry: (command: ChainCommandRecord, client: PoolClient) => Promise<T>,
  ) {
    try {
      return await this.repository.withReconciliationClaim(commandId, async (command, client) => {
        if (!command) {
          throw new NotFoundException({ code: 'CHAIN_COMMAND_NOT_FOUND', message: 'Chain command was not found.' });
        }
        if (!['SUBMITTED', 'SUBMITTED_UNKNOWN'].includes(command.status) || !command.transactionHash ||
            command.verifiedHistoricalNonce !== undefined || command.receiptStatus === 'REVERTED') {
          throw new ConflictException({
            code: 'CHAIN_COMMAND_NOT_RECONCILABLE',
            message: 'Receipt reconciliation requires a submitted command with a transaction hash.',
            details: { status: command.status },
          });
        }
        const registry = await resolveRegistry(command, client);
        const transactionHash = command.transactionHash;
        const receipt = await this.relayer.receipt(transactionHash);
        if (receipt && command.receiptStatus !== 'SUCCESS') {
          await this.recordReceipt(commandId, receipt, client);
          if (receipt.status === 'SUCCESS' && command.status === 'SUBMITTED_UNKNOWN') {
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

  async processNext(workerId: string): Promise<string | null> {
    let command = await this.repository.claimNext(workerId);
    if (!command) return null;
    try {
      if (command.status === 'RETRYABLE_FAILED') {
        await this.repository.markPending(command.commandId, workerId);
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
      await this.relayer.broadcast(transaction);
      await this.repository.markSubmitted(command.commandId);
      return command.commandId;
    } catch (error) {
      if (error instanceof ChainSubmissionUnknownError) {
        await this.repository.markUnknown(
          command.commandId,
          error.transactionHash ?? command.transactionHash ?? undefined,
        );
      } else {
        await this.repository.markFailure(
          command.commandId,
          command.attemptCount,
          error instanceof Error ? error.message : 'CHAIN_SUBMIT_FAILED',
        );
      }
      return command.commandId;
    }
  }

  async reconcileUnknown(workerId: string): Promise<string | null> {
    const command = await this.repository.claimUnknown(workerId);
    if (!command) return null;
    try {
      const transaction = this.requirePrepared(command);
      const receipt = await this.relayer.receipt(transaction.transactionHash);
      if (receipt) {
        await this.recordReceipt(command.commandId, receipt);
        if (receipt.status !== 'REVERTED') await this.repository.markSubmitted(command.commandId);
      } else {
        await this.relayer.broadcast(transaction);
        await this.repository.markSubmitted(command.commandId);
      }
      return command.commandId;
    } catch (error) {
      if (error instanceof ChainSubmissionUnknownError) {
        await this.repository.markUnknown(
          command.commandId,
          error.transactionHash ?? command.transactionHash ?? undefined,
        );
        return command.commandId;
      }
      await this.repository.releaseUnknown(command.commandId);
      return command.commandId;
    }
  }

  async reconcileReceipt(workerId: string): Promise<string | null> {
    const command = await this.repository.claimSubmitted(workerId);
    if (!command) return null;
    try {
      const transaction = this.requirePrepared(command);
      const receipt = await this.relayer.receipt(transaction.transactionHash);
      if (!receipt) {
        // A node can drop a submitted transaction. Resend the stored bytes only
        // when the relayer is ready for that nonce, without signing again.
        const context = await this.relayer.getSubmissionContext(this.input(command));
        if (context.pendingNonce === transaction.nonce &&
            context.relayerAddress.toLowerCase() === transaction.relayerAddress.toLowerCase()) {
          await this.relayer.broadcast(transaction);
        }
        await this.repository.releaseSubmitted(command.commandId);
      } else {
        await this.recordReceipt(command.commandId, receipt);
      }
      return command.commandId;
    } catch {
      await this.repository.releaseSubmitted(command.commandId);
      return command.commandId;
    }
  }

  private recordReceipt(commandId: string, receipt: ChainReceipt, client?: PoolClient) {
    if (receipt.status === 'REVERTED') {
      return client
        ? this.repository.markReverted(commandId, receipt, client)
        : this.repository.markReverted(commandId, receipt);
    }
    return client
      ? this.repository.markReceipt(commandId, receipt, client)
      : this.repository.markReceipt(commandId, receipt);
  }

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
    let nonce = command.nonce;
    let relayerAddress = command.relayerAddress;
    if (nonce === null || !relayerAddress) {
      const context = await this.relayer.getSubmissionContext(input);
      relayerAddress = context.relayerAddress;
      nonce = await this.reserveNonce(
        command.commandId,
        relayerAddress,
        context.pendingNonce,
      );
    }
    const transaction = await this.relayer.prepare(input, nonce);
    if (
      transaction.relayerAddress.toLowerCase() !== relayerAddress.toLowerCase()
    ) {
      throw new Error('CHAIN_RELAYER_CHANGED_DURING_PREPARATION');
    }
    return this.toPrepared(
      await this.repository.markPrepared(command.commandId, transaction),
    );
  }

  private async reserveNonce(commandId: string, relayerAddress: string, pendingNonce: number) {
    try {
      return await this.repository.reserveNonce(commandId, relayerAddress, pendingNonce);
    } catch (error) {
      if (!(error instanceof UnverifiedNonceReservationError) ||
          !error.transactionHash || !this.relayer.confirmedTransactionNonce) throw error;
      const nonce = await this.relayer.confirmedTransactionNonce(error.transactionHash, relayerAddress);
      if (nonce === null || nonce >= pendingNonce) throw error;
      return this.repository.reserveNonce(commandId, relayerAddress, pendingNonce, {
        transactionHash: error.transactionHash, nonce,
      });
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
