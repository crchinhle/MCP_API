import type { Mocked } from 'vitest';
import { EstimateGasExecutionError, ExecutionRevertedError, HttpRequestError, TimeoutError } from 'viem';

import { ChainCommandService } from '../../../../EmuKey/backend/src/modules/blockchain/application/chain-command.service.js';
import { ChainCommandProcessor } from '../../../../EmuKey/backend/src/modules/blockchain/worker/chain-command.processor.js';
import type { ActivationEnvelopePort } from '../../../../EmuKey/backend/src/modules/blockchain/application/ports/activation-envelope.port.js';
import {
  ChainSubmissionUnknownError,
  type ChainRelayerPort,
  type ChainTransactionEstimate,
  type PreparedChainTransaction,
} from '../../../../EmuKey/backend/src/modules/blockchain/application/ports/chain-relayer.port.js';
import { ChainCommandClaimLostError, UnverifiedNonceReservationError, type ChainCommandRepository } from '../../../../EmuKey/backend/src/modules/blockchain/infrastructure/chain-command.repository.js';

const transaction: PreparedChainTransaction = {
  network: 'sepolia',
  nonce: 7,
  rawTransaction: `0x${'ab'.repeat(80)}`,
  relayerAddress: '0x0000000000000000000000000000000000001337',
  transactionHash: `0x${'22'.repeat(32)}`,
};

const estimate: ChainTransactionEstimate = {
  network: transaction.network, relayerAddress: transaction.relayerAddress,
  to: '0x1234', data: '0x1234', gas: 120_000n, maxFeePerGas: 3n, maxPriorityFeePerGas: 1n,
};

const command = {
  attemptCount: 1,
  chainId: 11_155_111,
  commandId: '00000000-0000-4000-8000-000000000901',
  commandType: 'RENEW_LICENSE',
  contractAddress: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
  licenseId: '00000000-0000-4000-8000-000000000401',
  network: 'sepolia',
  nonce: null,
  payload: { expiresAt: '2028-01-01T00:00:00.000Z' },
  payloadHash: `0x${'11'.repeat(32)}`,
  receiptStatus: null,
  relayerAddress: null,
  signedTransaction: null,
  status: 'PENDING' as const,
  transactionHash: null,
};

const preparedCommand = {
  ...command,
  nonce: transaction.nonce,
  relayerAddress: transaction.relayerAddress,
  signedTransaction: transaction.rawTransaction,
  transactionHash: transaction.transactionHash,
};

describe('ChainCommandService durable submission handling', () => {
  it.each([
    ['503', new HttpRequestError({ status: 503, url: 'http://rpc.test' }), 'CHAIN_RPC_UNAVAILABLE', 2],
    ['timeout', new TimeoutError({ url: 'http://rpc.test' }), 'CHAIN_RPC_UNAVAILABLE', 2],
    ['socket closed', new HttpRequestError({ cause: new Error('socket closed'), url: 'http://rpc.test' }), 'CHAIN_RPC_UNAVAILABLE', 2],
    ['quota', new HttpRequestError({ status: 429, url: 'http://rpc.test' }), 'CHAIN_RPC_QUOTA_EXCEEDED', 15],
    ['revert', new ExecutionRevertedError({ message: 'License already issued' }), undefined, undefined],
  ] as const)('records an estimate failure before reserving a nonce (%s)', async (_kind, cause, code, retryDelay) => {
    const claim = { workerId: 'worker', claimedAt: 'claim-time', status: 'PENDING' } as const;
    const error = new EstimateGasExecutionError(cause, {});
    const repository = {
      claimNext: vi.fn().mockResolvedValue({ ...command, attemptCount: 6, claim }),
      reserveNonce: vi.fn(),
      markFailure: vi.fn(),
    };
    const relayer = {
      getSubmissionContext: vi.fn().mockResolvedValue({ pendingNonce: 7, relayerAddress: transaction.relayerAddress }),
      estimate: vi.fn().mockRejectedValue(error),
      prepare: vi.fn(),
      broadcast: vi.fn(),
      receipt: vi.fn(),
    };
    const service = new ChainCommandService(repository as unknown as ChainCommandRepository, relayer, {} as ActivationEnvelopePort);
    await expect(service.processNext('worker')).resolves.toBe(command.commandId);
    expect(relayer.getSubmissionContext).not.toHaveBeenCalled();
    expect(repository.reserveNonce).not.toHaveBeenCalled();
    expect(relayer.prepare).not.toHaveBeenCalled();
    expect(relayer.broadcast).not.toHaveBeenCalled();
    expect(repository.markFailure).toHaveBeenCalledExactlyOnceWith(
      command.commandId, 6, code ?? error.message, claim, ...(retryDelay ? [retryDelay] : []),
    );
  });

  it('drains through a lost claim and a recorded failure without sending either command', async () => {
    const lost = { ...command, claim: { workerId: 'bullmq:dispatch:job', claimedAt: 'first', status: 'PENDING' } };
    const failed = { ...command, commandId: 'failed' };
    const prepared = { ...preparedCommand, commandId: 'prepared' };
    const repository = {
      claimNext: vi.fn().mockResolvedValueOnce(lost).mockResolvedValueOnce(failed).mockResolvedValueOnce(prepared).mockResolvedValue(null),
      reserveNonce: vi.fn().mockRejectedValueOnce(new ChainCommandClaimLostError()).mockRejectedValueOnce(new Error('RPC_FAILED')),
      markFailure: vi.fn().mockResolvedValue(undefined),
      markSubmitted: vi.fn().mockResolvedValue(undefined),
    };
    const relayer = {
      getSubmissionContext: vi.fn().mockResolvedValue({ pendingNonce: 7, relayerAddress: transaction.relayerAddress }),
      broadcast: vi.fn().mockResolvedValue(undefined),
      estimate: vi.fn().mockResolvedValue(estimate),
      prepare: vi.fn(),
      receipt: vi.fn(),
    };
    const service = new ChainCommandService(repository as unknown as ChainCommandRepository, relayer, {} as ActivationEnvelopePort);
    await new ChainCommandProcessor(service).process({ id: 'job', name: 'poll-postgres' } as never);
    expect(repository.claimNext).toHaveBeenCalledTimes(4);
    expect(repository.markFailure).toHaveBeenCalledExactlyOnceWith('failed', 1, 'RPC_FAILED');
    expect(repository.markSubmitted).toHaveBeenCalledExactlyOnceWith('prepared');
    expect(relayer.broadcast).toHaveBeenCalledExactlyOnceWith(transaction);
  });
  it.each([50, 68, null])('checks historical nonce evidence and only signs with the RPC nonce when verified: %s', async (historicalNonce) => {
    const oldHash = `0x${'44'.repeat(32)}`;
    const current = { ...transaction, nonce: 68 };
    const repository = {
      claimNext: vi.fn().mockResolvedValue(command),
      reserveNonce: vi.fn().mockRejectedValueOnce(new UnverifiedNonceReservationError(oldHash)).mockResolvedValueOnce(68),
      markPrepared: vi.fn().mockResolvedValue({ ...preparedCommand, nonce: 68 }),
      markSubmitted: vi.fn(),
      markFailure: vi.fn(),
    };
    const relayer = {
      getSubmissionContext: vi.fn().mockResolvedValue({ pendingNonce: 68, relayerAddress: current.relayerAddress }),
      confirmedTransactionNonce: vi.fn().mockResolvedValue(historicalNonce),
      estimate: vi.fn().mockResolvedValue(estimate),
      prepare: vi.fn().mockResolvedValue(current), broadcast: vi.fn(), receipt: vi.fn(),
    };
    const service = new ChainCommandService(repository as unknown as ChainCommandRepository, relayer, {} as ActivationEnvelopePort);
    await service.processNext('worker');
    expect(relayer.confirmedTransactionNonce).toHaveBeenCalledWith(oldHash, current.relayerAddress);
    if (historicalNonce === 50) {
      expect(repository.reserveNonce).toHaveBeenLastCalledWith(command.commandId, current.relayerAddress, 68, { transactionHash: oldHash, nonce: 50 });
      expect(relayer.broadcast).toHaveBeenCalledWith(current);
      expect(repository.markFailure).not.toHaveBeenCalled();
    } else {
      expect(repository.reserveNonce).toHaveBeenCalledTimes(1);
      expect(relayer.prepare).not.toHaveBeenCalled();
      expect(relayer.broadcast).not.toHaveBeenCalled();
      expect(repository.markFailure).toHaveBeenCalledWith(command.commandId, 1, 'CHAIN_NONCE_RESERVATION_UNVERIFIED');
    }
  });

  it.each(['ISSUE_LICENSE', 'ROTATE_KEY'])('submits %s from validated durable provider material without Redis', async (commandType) => {
    const key = { commitment: `0x${'44'.repeat(32)}`, keyVersion: 1 };
    const issued = { ...command, commandType, payload: { activationCommitment: key.commitment, keyVersion: key.keyVersion } };
    const repository = {
      claimNext: vi.fn().mockResolvedValue(issued),
      getLicenseCommitment: vi.fn().mockResolvedValue(key),
      getRotationCommitment: vi.fn().mockResolvedValue(key),
      reserveNonce: vi.fn().mockResolvedValue(7),
      markPrepared: vi.fn().mockResolvedValue({ ...issued, ...preparedCommand, commandType }),
      markSubmitted: vi.fn(), markFailure: vi.fn(),
    } as unknown as Mocked<ChainCommandRepository>;
    const envelopes = { read: vi.fn().mockRejectedValue(new Error('Redis offline')) };
    const relayer = {
      getSubmissionContext: vi.fn().mockResolvedValue({ pendingNonce: 7, relayerAddress: transaction.relayerAddress }),
      estimate: vi.fn().mockResolvedValue(estimate),
      prepare: vi.fn().mockResolvedValue(transaction), broadcast: vi.fn(), receipt: vi.fn(),
    };
    const handoff = { hasDurableCommandKey: vi.fn().mockResolvedValue(true) };
    const service = new ChainCommandService(repository, relayer, envelopes as never, undefined, handoff);
    await service.processNext('durable-key-worker');
    expect(relayer.broadcast).toHaveBeenCalledWith(transaction);
    expect(envelopes.read).not.toHaveBeenCalled();
    expect(repository.markFailure).not.toHaveBeenCalled();
  });

  it('rejects a provider command whose payload differs from the license commitment', async () => {
    const issued = { ...command, commandType: 'ISSUE_LICENSE', payload: { activationCommitment: `0x${'44'.repeat(32)}`, keyVersion: 1 } };
    const repository = {
      claimNext: vi.fn().mockResolvedValue(issued),
      getLicenseCommitment: vi.fn().mockResolvedValue({ commitment: `0x${'55'.repeat(32)}`, keyVersion: 1 }),
      markFailure: vi.fn(),
    } as unknown as Mocked<ChainCommandRepository>;
    const relayer = { broadcast: vi.fn() };
    const service = new ChainCommandService(repository, relayer as never, {} as never, undefined, { hasDurableCommandKey: vi.fn().mockResolvedValue(true) });
    await service.processNext('mismatched-key-worker');
    expect(relayer.broadcast).not.toHaveBeenCalled();
    expect(repository.markFailure).toHaveBeenCalledWith(issued.commandId, 1, 'ACTIVATION_ENVELOPE_PRECONDITION_FAILED');
  });

  it('reopens a retryable command before submitting it', async () => {
    const retryable = { ...command, status: 'RETRYABLE_FAILED' as const };
    const repository = {
      claimNext: vi.fn().mockResolvedValue(retryable),
      markPending: vi.fn().mockResolvedValue(undefined),
      markPrepared: vi.fn().mockResolvedValue(preparedCommand),
      markSubmitted: vi.fn().mockResolvedValue(undefined),
      reserveNonce: vi.fn().mockResolvedValue(7),
    } as unknown as Mocked<ChainCommandRepository>;
    const relayer = {
      broadcast: vi.fn().mockResolvedValue(undefined),
      getSubmissionContext: vi.fn().mockResolvedValue({ pendingNonce: 5, relayerAddress: transaction.relayerAddress }),
      estimate: vi.fn().mockResolvedValue(estimate),
      prepare: vi.fn().mockResolvedValue(transaction),
      receipt: vi.fn(),
    } satisfies Mocked<ChainRelayerPort>;
    const service = new ChainCommandService(repository, relayer, {} as Mocked<ActivationEnvelopePort>);

    await service.processNext('worker-retry');

    expect(repository.markPending.mock.calls).toEqual([[command.commandId, 'worker-retry']]);
    expect(repository.markPrepared.mock.calls.length).toBeGreaterThan(0);
  });

  it('persists nonce and signed transaction before broadcasting', async () => {
    const repository = {
      claimNext: vi.fn().mockResolvedValue(command),
      markPrepared: vi.fn().mockResolvedValue(preparedCommand),
      markSubmitted: vi.fn().mockResolvedValue(undefined),
      reserveNonce: vi.fn().mockResolvedValue(7),
    } as unknown as Mocked<ChainCommandRepository>;
    const relayer = {
      broadcast: vi.fn().mockResolvedValue(undefined),
      getSubmissionContext: vi.fn().mockResolvedValue({
        pendingNonce: 5,
        relayerAddress: transaction.relayerAddress,
      }),
      estimate: vi.fn().mockResolvedValue(estimate),
      prepare: vi.fn().mockResolvedValue(transaction),
      receipt: vi.fn(),
    } satisfies Mocked<ChainRelayerPort>;
    const service = new ChainCommandService(
      repository,
      relayer,
      {} as Mocked<ActivationEnvelopePort>,
    );

    await service.processNext('worker-a');

    expect(repository.reserveNonce.mock.calls[0]).toEqual([
      command.commandId,
      transaction.relayerAddress,
      5,
    ]);
    expect(relayer.estimate).toHaveBeenCalledBefore(relayer.getSubmissionContext);
    expect(relayer.getSubmissionContext).toHaveBeenCalledBefore(repository.reserveNonce);
    expect(repository.reserveNonce).toHaveBeenCalledBefore(relayer.prepare);
    expect(relayer.prepare).toHaveBeenCalledExactlyOnceWith(estimate, transaction.nonce);
    expect(repository.markPrepared).toHaveBeenCalledBefore(relayer.broadcast);
    expect(relayer.broadcast.mock.calls).toEqual([[transaction]]);
    expect(repository.markSubmitted.mock.calls).toEqual([[command.commandId]]);
  });

  it('reuses an existing unsigned reservation when the signer address still matches', async () => {
    const reserved = { ...command, nonce: transaction.nonce, relayerAddress: transaction.relayerAddress };
    const repository = {
      claimNext: vi.fn().mockResolvedValue(reserved),
      reserveNonce: vi.fn(),
      markPrepared: vi.fn().mockResolvedValue(preparedCommand),
      markSubmitted: vi.fn(),
      markFailure: vi.fn(),
    };
    const relayer = {
      broadcast: vi.fn(), getSubmissionContext: vi.fn(),
      estimate: vi.fn().mockResolvedValueOnce(estimate).mockResolvedValueOnce({ ...estimate, relayerAddress: '0x1234' }),
      prepare: vi.fn().mockResolvedValue(transaction), receipt: vi.fn(),
    };
    const service = new ChainCommandService(repository as unknown as ChainCommandRepository, relayer, {} as ActivationEnvelopePort);
    await service.processNext('worker');
    await service.processNext('worker');
    expect(relayer.getSubmissionContext).not.toHaveBeenCalled();
    expect(repository.reserveNonce).not.toHaveBeenCalled();
    expect(relayer.prepare).toHaveBeenCalledExactlyOnceWith(estimate, transaction.nonce);
    expect(relayer.broadcast).toHaveBeenCalledExactlyOnceWith(transaction);
    expect(repository.markFailure).toHaveBeenCalledExactlyOnceWith(command.commandId, 1, 'CHAIN_RELAYER_CHANGED_DURING_PREPARATION');
  });

  it('rebroadcasts exactly the persisted transaction after an uncertain restart', async () => {
    const unknown = {
      ...preparedCommand,
      status: 'SUBMITTED_UNKNOWN' as const,
    };
    const repository = {
      claimUnknown: vi.fn().mockResolvedValue(unknown),
      markSubmitted: vi.fn().mockResolvedValue(undefined),
    } as unknown as Mocked<ChainCommandRepository>;
    const relayer = {
      broadcast: vi.fn().mockResolvedValue(undefined),
      getSubmissionContext: vi.fn(),
      estimate: vi.fn(),
      prepare: vi.fn(),
      receipt: vi.fn().mockResolvedValue(null),
    } satisfies Mocked<ChainRelayerPort>;
    const service = new ChainCommandService(
      repository,
      relayer,
      {} as Mocked<ActivationEnvelopePort>,
    );

    await service.reconcileUnknown('replacement-worker', undefined, true);

    expect(repository.claimUnknown).toHaveBeenCalledExactlyOnceWith('replacement-worker', true);
    expect(relayer.prepare.mock.calls).toHaveLength(0);
    expect(relayer.broadcast.mock.calls).toEqual([[transaction]]);
    expect(repository.markSubmitted.mock.calls).toEqual([[command.commandId]]);
  });

  it.each([false, true])('keeps an uncertain transaction when RPC fails again (freshOnly=%s)', async (freshOnly) => {
    const unknown = {
      ...preparedCommand,
      status: 'SUBMITTED_UNKNOWN' as const,
    };
    const repository = {
      claimUnknown: vi.fn().mockResolvedValue(unknown),
      markUnknown: vi.fn().mockResolvedValue(undefined),
    } as unknown as Mocked<ChainCommandRepository>;
    const relayer = {
      broadcast: vi
        .fn()
        .mockRejectedValue(
          new ChainSubmissionUnknownError(transaction.transactionHash),
        ),
      getSubmissionContext: vi.fn(),
      estimate: vi.fn(),
      prepare: vi.fn(),
      receipt: vi.fn().mockResolvedValue(null),
    } satisfies Mocked<ChainRelayerPort>;
    const service = new ChainCommandService(
      repository,
      relayer,
      {} as Mocked<ActivationEnvelopePort>,
    );

    await expect(service.reconcileUnknown('reconciliation-worker', undefined, freshOnly))
      .resolves.toBe(command.commandId);

    expect(repository.claimUnknown).toHaveBeenCalledExactlyOnceWith('reconciliation-worker', freshOnly);
    expect(repository.markUnknown.mock.calls).toEqual([
      [command.commandId, transaction.transactionHash],
    ]);
  });

  it('passes a replacement receipt to the indexer without overwriting a prior success', async () => {
    const unknown = { ...preparedCommand, signedTransaction: transaction.rawTransaction,
      status: 'SUBMITTED_UNKNOWN' as const, receiptStatus: 'SUCCESS' as const };
    const receipt = {
      status: 'SUCCESS' as const, blockNumber: 100, blockHash: `0x${'ff'.repeat(32)}`, transactionHash: transaction.transactionHash,
    };
    const repository = {
      claimUnknown: vi.fn().mockResolvedValue(unknown),
      markReceipt: vi.fn(),
      releaseUnknown: vi.fn(),
    };
    const relayer = {
      broadcast: vi.fn(), getSubmissionContext: vi.fn(), estimate: vi.fn(), prepare: vi.fn(), receipt: vi.fn().mockResolvedValue(receipt),
    };
    const indexReceipt = vi.fn();
    const service = new ChainCommandService(repository as unknown as ChainCommandRepository, relayer, {} as ActivationEnvelopePort);
    await service.reconcileUnknown('worker', indexReceipt);
    expect(indexReceipt).toHaveBeenCalledExactlyOnceWith(unknown, receipt);
    expect(repository.releaseUnknown).toHaveBeenCalledExactlyOnceWith(unknown.commandId);
    expect(repository.markReceipt).not.toHaveBeenCalled();
    expect(relayer.broadcast).not.toHaveBeenCalled();
  });

  it.each([
    ['waiting for a lower nonce', transaction.nonce - 1, transaction.relayerAddress, false],
    ['ready at the RPC nonce', transaction.nonce, transaction.relayerAddress, true],
    ['the RPC already sees a later nonce', transaction.nonce + 1, transaction.relayerAddress, false],
    ['the relayer was changed', transaction.nonce, '0x0000000000000000000000000000000000002000', false],
  ])('only resends a submitted transaction with no receipt when eligible: %s', async (_case, pendingNonce, relayerAddress, shouldBroadcast) => {
    const repository = {
      claimSubmitted: vi.fn().mockResolvedValue({ ...preparedCommand, status: 'SUBMITTED' }),
      releaseSubmitted: vi.fn().mockResolvedValue(undefined),
    } as unknown as Mocked<ChainCommandRepository>;
    const relayer = {
      broadcast: vi.fn().mockResolvedValue(undefined),
      getSubmissionContext: vi.fn().mockResolvedValue({ pendingNonce, relayerAddress }),
      estimate: vi.fn(),
      prepare: vi.fn(),
      receipt: vi.fn().mockResolvedValue(null),
    } satisfies Mocked<ChainRelayerPort>;
    const service = new ChainCommandService(repository, relayer, {} as Mocked<ActivationEnvelopePort>);

    await service.reconcileReceipt('receipt-worker', true);

    expect(repository.claimSubmitted).toHaveBeenCalledExactlyOnceWith('receipt-worker', true);
    expect(relayer.broadcast.mock.calls).toEqual(shouldBroadcast ? [[transaction]] : []);
    expect(relayer.prepare.mock.calls).toHaveLength(0);
    expect(repository.releaseSubmitted).toHaveBeenCalledExactlyOnceWith(command.commandId);
  });

  it('dead-letters a reverted receipt without issuing another transaction', async () => {
    const submitted = { ...preparedCommand, status: 'SUBMITTED' as const };
    const receipt = {
      blockHash: `0x${'33'.repeat(32)}`,
      blockNumber: 99,
      status: 'REVERTED' as const,
      transactionHash: transaction.transactionHash,
    };
    const repository = {
      claimSubmitted: vi.fn().mockResolvedValue(submitted),
      markReverted: vi.fn().mockResolvedValue(undefined),
    } as unknown as Mocked<ChainCommandRepository>;
    const relayer = {
      broadcast: vi.fn(),
      getSubmissionContext: vi.fn(),
      estimate: vi.fn(),
      prepare: vi.fn(),
      receipt: vi.fn().mockResolvedValue(receipt),
    } satisfies Mocked<ChainRelayerPort>;
    const service = new ChainCommandService(
      repository,
      relayer,
      {} as Mocked<ActivationEnvelopePort>,
    );

    await service.reconcileReceipt('receipt-worker');

    expect(repository.markReverted.mock.calls).toEqual([
      [command.commandId, receipt],
    ]);
    expect(relayer.broadcast.mock.calls).toHaveLength(0);
  });

  it('delegates an operator dead-letter recovery without preparing a replacement transaction', async () => {
    const repository = {
      recoverDeadLetter: vi.fn().mockResolvedValue({ ...preparedCommand, status: 'SUBMITTED_UNKNOWN' as const }),
    } as unknown as Mocked<ChainCommandRepository>;
    const service = new ChainCommandService(
      repository,
      {} as Mocked<ChainRelayerPort>,
      {} as Mocked<ActivationEnvelopePort>,
    );

    await expect(service.recoverDeadLetter(
      command.commandId,
      'RECONCILE_SAME_RAW',
      'RPC timeout requires same-raw reconciliation',
    )).resolves.toMatchObject({ status: 'SUBMITTED_UNKNOWN' });
    expect(repository.recoverDeadLetter.mock.calls).toEqual([[
      command.commandId,
      'RECONCILE_SAME_RAW',
      'RPC timeout requires same-raw reconciliation',
      undefined,
    ]]);
  });
});
