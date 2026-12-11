import { ForbiddenException } from '@nestjs/common';

import { BlockchainReconciliationService } from '../../../../EmuKey/backend/src/modules/blockchain/application/blockchain-reconciliation.service.js';

function fixture() {
  const client = {
    query: vi.fn().mockResolvedValue({ rows: [] }),
    release: vi.fn(),
  };
  const pool = {
    connect: vi.fn().mockResolvedValue(client),
    query: vi.fn().mockResolvedValue({
      rows: [
        {
          active_without_finality: 0,
          pending_events: 0,
          reorged_events: 1,
          unknown_commands: 0,
        },
      ],
    }),
  };
  const commands = {
    hasFastReceiptWork: vi.fn().mockResolvedValue(true),
    recoverDeadLetter: vi.fn().mockResolvedValue({ commandId: 'command', status: 'PENDING' }),
    reconcileReceipt: vi.fn().mockResolvedValue(null),
    reconcileUnknown: vi
      .fn()
      .mockResolvedValueOnce('00000000-0000-4000-8000-000000000901')
      .mockResolvedValue(null),
  };
  const indexer = {
    latestBlock: vi.fn().mockResolvedValue(100),
    registry: vi.fn(),
    canonicalTime: vi.fn().mockResolvedValue(new Date('2026-09-17T00:00:00.000Z')),
    poll: vi.fn().mockResolvedValueOnce(2).mockResolvedValue(null),
    pollReceiptBlocks: vi.fn().mockResolvedValue(0),
  };
  const projections = {
    deriveExpiredFromCanonicalChain: vi.fn().mockResolvedValue([]),
    reconcileCanonicalProjections: vi.fn().mockResolvedValue({
      commandRepairs: 1,
      expiredLicenseIds: [],
      licenseIds: ['00000000-0000-4000-8000-000000000401'],
      licenseRepairs: 1,
      remainingMismatches: 0,
    }),
  };
  return {

    client,
    commands,
    indexer,
    pool,
    projections,
    service: new BlockchainReconciliationService(
      pool as never,
      commands as never,
      indexer,
      projections,

    ),
  };
}

describe('BlockchainReconciliationService', () => {
  it('returns after the work probe without any RPC when the fast queue is idle', async () => {
    const { service, commands, indexer } = fixture();
    commands.hasFastReceiptWork.mockResolvedValue(false);
    await service.runFast('worker');
    expect(commands.hasFastReceiptWork).toHaveBeenCalledOnce();
    expect(indexer.latestBlock).not.toHaveBeenCalled();
    expect(commands.reconcileUnknown).not.toHaveBeenCalled();
    expect(commands.reconcileReceipt).not.toHaveBeenCalled();
    expect(indexer.pollReceiptBlocks).not.toHaveBeenCalled();
  });

  it('checks only fresh receipts and bounds how many it claims in one fast tick', async () => {
    const { service, commands, indexer, projections } = fixture();
    commands.reconcileReceipt.mockResolvedValue('command');
    const command = { commandId: 'unknown' };
    const receipt = { transactionHash: '0x01' };
    const indexCommand = vi.fn().mockResolvedValue(undefined);
    indexer.registry.mockResolvedValue({ indexCommand });
    commands.reconcileUnknown.mockReset().mockImplementation(async (_worker, indexReceipt) => {
      await indexReceipt(command, receipt);
      return command.commandId;
    });
    await service.runFast('worker');
    expect(commands.reconcileReceipt).toHaveBeenCalledTimes(5);
    expect(commands.reconcileReceipt).toHaveBeenCalledWith('worker', true);
    expect(commands.reconcileUnknown).toHaveBeenCalledTimes(2);
    expect(commands.reconcileUnknown).toHaveBeenCalledWith('worker', expect.any(Function), true);
    expect(indexer.registry).toHaveBeenCalledWith(command);
    expect(indexCommand).toHaveBeenCalledWith(command.commandId, receipt.transactionHash, receipt);
    expect(indexer.poll).not.toHaveBeenCalled();
    expect(indexer.pollReceiptBlocks).toHaveBeenCalledExactlyOnceWith(100);
    expect(projections.reconcileCanonicalProjections).not.toHaveBeenCalled();
  });

  it('finishes receipt work and indexing before reporting an unknown reconciliation failure', async () => {
    const { service, commands, indexer } = fixture();
    const error = new Error('receipt RPC failed');
    commands.reconcileUnknown.mockReset().mockRejectedValue(error);
    await expect(service.runFast('worker')).rejects.toBe(error);
    expect(commands.reconcileReceipt).toHaveBeenCalledExactlyOnceWith('worker', true);
    expect(indexer.pollReceiptBlocks).toHaveBeenCalledExactlyOnceWith(100);
  });

  it('checks and indexes on head advances or after three seconds at the same head', async () => {
    const { service, commands, indexer, projections } = fixture();
    commands.reconcileUnknown.mockReset().mockResolvedValue(null);
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    try {
      await service.runFast('worker');
      now.mockReturnValue(1_000);
      await service.runFast('worker');
      expect(commands.reconcileReceipt).toHaveBeenCalledOnce();
      expect(commands.reconcileUnknown).toHaveBeenCalledOnce();
      indexer.latestBlock.mockResolvedValue(101);
      await service.runFast('worker');
      now.mockReturnValue(3_999);
      await service.runFast('worker');
      now.mockReturnValue(4_000);
      await service.runFast('worker');
      expect(indexer.latestBlock).toHaveBeenCalledTimes(5);
      expect(commands.reconcileReceipt).toHaveBeenCalledTimes(3);
      expect(commands.reconcileUnknown).toHaveBeenCalledTimes(3);
      expect(indexer.pollReceiptBlocks.mock.calls).toEqual([[100], [101], [101]]);
      expect(indexer.poll).not.toHaveBeenCalled();
      expect(indexer.canonicalTime).not.toHaveBeenCalled();
      expect(projections.reconcileCanonicalProjections).not.toHaveBeenCalled();
    } finally {
      now.mockRestore();
    }
  });
  it.each(['SUPPORT_STAFF', 'CUSTOMER', 'PROVIDER_ADMIN'] as const)('rejects %s before manual dead-letter recovery', async (role) => {
    const setup = fixture();
    await expect(setup.service.recoverDeadLetter({ role, sessionVersion: 1, sub: 'actor' }, 'command', {
      mode: 'REQUEUE_NO_SUBMISSION', reason: 'Investigated command',
    })).rejects.toBeInstanceOf(ForbiddenException);
    expect(setup.commands.recoverDeadLetter).not.toHaveBeenCalled();
  });
  it('indexes real RPC ranges, reconciles durable commands and repairs canonical projections', async () => {
    const setup = fixture();

    await expect(
      setup.service.run({
        role: 'SYSTEM_ADMIN',
        sessionVersion: 1,
        sub: '00000000-0000-4000-8000-000000000001',
      }),
    ).resolves.toMatchObject({
      indexedEvents: 2,
      processed: true,
      projection: {
        commandRepairs: 1,
        licenseRepairs: 1,
        remainingMismatches: 0,
      },
      reconciledCommandIds: [
        '00000000-0000-4000-8000-000000000901',
      ],
    });

    expect(setup.indexer.poll).toHaveBeenCalledTimes(2);
    expect(setup.projections.reconcileCanonicalProjections).toHaveBeenCalled();
    expect(setup.projections.deriveExpiredFromCanonicalChain).toHaveBeenCalledWith(
      new Date('2026-09-17T00:00:00.000Z'),
    );
  });

  it('rejects non-operations roles before touching chain state', async () => {
    const setup = fixture();

    await expect(
      setup.service.run({
        role: 'CUSTOMER',
        sessionVersion: 1,
        sub: '00000000-0000-4000-8000-000000000004',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(setup.commands.reconcileUnknown).not.toHaveBeenCalled();
    expect(setup.indexer.poll).not.toHaveBeenCalled();
  });

  it('returns idle without opening an extra transaction', async () => {
    const setup = fixture();
    setup.commands.reconcileUnknown.mockReset().mockResolvedValue(null);
    setup.indexer.poll.mockReset().mockResolvedValue(null);
    setup.projections.reconcileCanonicalProjections.mockResolvedValue({
      commandRepairs: 0,
      expiredLicenseIds: [],
      licenseIds: [],
      licenseRepairs: 0,
      remainingMismatches: 0,
    });

    await expect(setup.service.runAutomatic('worker-idle')).resolves.toMatchObject({
      processed: false,
    });

    expect(setup.pool.connect).not.toHaveBeenCalled();
  });

  it('returns the outcome of automatic reconciliation without opening a separate transaction', async () => {
    const setup = fixture();
    await expect(setup.service.runAutomatic('worker-automatic')).resolves.toMatchObject({
      processed: true, indexedEvents: 2, projection: { licenseRepairs: 1, commandRepairs: 1 },
    });
    expect(setup.pool.connect).not.toHaveBeenCalled();
  });

  it('reads blockchain health status for SYSTEM_ADMIN without executing reconciliation, indexer, or projection writes', async () => {
    const setup = fixture();
    await expect(
      setup.service.getStatus({
        role: 'SYSTEM_ADMIN',
        sessionVersion: 1,
        sub: '00000000-0000-4000-8000-000000000001',
      }),
    ).resolves.toEqual({
      active_without_finality: 0,
      pending_events: 0,
      reorged_events: 1,
      unknown_commands: 0,
    });

    expect(setup.commands.reconcileUnknown).not.toHaveBeenCalled();
    expect(setup.commands.reconcileReceipt).not.toHaveBeenCalled();
    expect(setup.indexer.poll).not.toHaveBeenCalled();
    expect(setup.projections.reconcileCanonicalProjections).not.toHaveBeenCalled();
    expect(setup.projections.deriveExpiredFromCanonicalChain).not.toHaveBeenCalled();
  });

  it('rejects non-SYSTEM_ADMIN roles on getStatus', async () => {
    const setup = fixture();
    for (const role of ['CUSTOMER', 'PROVIDER_ADMIN', 'SUPPORT_STAFF'] as const) {
      await expect(
        setup.service.getStatus({
          role,
          sessionVersion: 1,
          sub: '00000000-0000-4000-8000-000000000002',
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
    expect(setup.pool.query).not.toHaveBeenCalled();
  });
});
