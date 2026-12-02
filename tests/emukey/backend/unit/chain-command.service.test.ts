import type { Mocked } from 'vitest';

import { ChainCommandService } from '../../../../EmuKey/backend/src/modules/blockchain/application/chain-command.service.js';
import type { ActivationEnvelopePort } from '../../../../EmuKey/backend/src/modules/blockchain/application/ports/activation-envelope.port.js';
import {
  ChainSubmissionUnknownError,
  type ChainRelayerPort,
  type PreparedChainTransaction,
} from '../../../../EmuKey/backend/src/modules/blockchain/application/ports/chain-relayer.port.js';
import { UnverifiedNonceReservationError, type ChainCommandRepository } from '../../../../EmuKey/backend/src/modules/blockchain/infrastructure/chain-command.repository.js';

const transaction: PreparedChainTransaction = {
  network: 'sepolia',
  nonce: 7,
  rawTransaction: `0x${'ab'.repeat(80)}`,
  relayerAddress: '0x0000000000000000000000000000000000001337',
  transactionHash: `0x${'22'.repeat(32)}`,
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
    expect(repository.markPrepared.mock.invocationCallOrder[0]).toBeLessThan(
      relayer.broadcast.mock.invocationCallOrder[0]!,
    );
    expect(relayer.broadcast.mock.calls).toEqual([[transaction]]);
    expect(repository.markSubmitted.mock.calls).toEqual([[command.commandId]]);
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
      prepare: vi.fn(),
      receipt: vi.fn().mockResolvedValue(null),
    } satisfies Mocked<ChainRelayerPort>;
    const service = new ChainCommandService(
      repository,
      relayer,
      {} as Mocked<ActivationEnvelopePort>,
    );

    await service.reconcileUnknown('replacement-worker');

    expect(relayer.prepare.mock.calls).toHaveLength(0);
    expect(relayer.broadcast.mock.calls).toEqual([[transaction]]);
    expect(repository.markSubmitted.mock.calls).toEqual([[command.commandId]]);
  });

  it('keeps an uncertain transaction for another lookup when RPC fails again', async () => {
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
      prepare: vi.fn(),
      receipt: vi.fn().mockResolvedValue(null),
    } satisfies Mocked<ChainRelayerPort>;
    const service = new ChainCommandService(
      repository,
      relayer,
      {} as Mocked<ActivationEnvelopePort>,
    );

    await service.reconcileUnknown('reconciliation-worker');

    expect(repository.markUnknown.mock.calls).toEqual([
      [command.commandId, transaction.transactionHash],
    ]);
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
      prepare: vi.fn(),
      receipt: vi.fn().mockResolvedValue(null),
    } satisfies Mocked<ChainRelayerPort>;
    const service = new ChainCommandService(repository, relayer, {} as Mocked<ActivationEnvelopePort>);

    await service.reconcileReceipt('receipt-worker');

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
