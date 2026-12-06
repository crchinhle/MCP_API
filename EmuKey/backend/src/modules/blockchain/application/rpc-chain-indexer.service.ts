import type { PoolClient } from 'pg';
import type {
  ChainCommandEventContext,
  ChainIndexerCheckpointRepository,
  CheckpointOwner,
} from '../infrastructure/chain-indexer-checkpoint.repository.js';
import type {
  ChainEventRpcPort,
  RpcContractEvent,
} from '../infrastructure/viem-chain-event-source.js';
import type { ChainIndexerService } from './chain-indexer.service.js';
import type { ChainEventType } from '../infrastructure/chain-event.repository.js';

export const CHAIN_RPC_INDEXER = Symbol('CHAIN_RPC_INDEXER');
const LOG_SCAN_SAFETY_BLOCKS = 2;

export interface ChainRpcIndexerPort {
  canonicalTime(): Promise<Date>;
  poll(workerId: string): Promise<number | null>;
}

export interface RegistryChainIndexer extends ChainRpcIndexerPort {
  indexCommand(commandId: string, transactionHash: string, receiptBlock?: number): Promise<void>;
}

export interface ReconciliationIndexer extends ChainRpcIndexerPort {
  registry(owner: CheckpointOwner, client?: PoolClient): Promise<RegistryChainIndexer | undefined>;
}

export interface RegistryIndexerRegistration {
  owner: CheckpointOwner;
  indexer: RegistryChainIndexer;
}

export class CompositeChainRpcIndexer implements ReconciliationIndexer {
  private readonly indexers = new Map<string, RegistryChainIndexer>();

  constructor(
    private readonly configured: readonly [RegistryIndexerRegistration, ...RegistryIndexerRegistration[]],
    private readonly discovery?: {
      knownRegistries(client?: PoolClient): Promise<CheckpointOwner[]>;
      createIndexer(owner: CheckpointOwner): RegistryChainIndexer;
    },
  ) {
    for (const entry of configured) this.indexers.set(this.key(entry.owner), entry.indexer);
  }

  canonicalTime(): Promise<Date> { return this.configured[0].indexer.canonicalTime(); }

  async registry(owner: CheckpointOwner, client?: PoolClient): Promise<RegistryChainIndexer | undefined> {
    const key = this.key(owner);
    if (!this.indexers.has(key)) await this.discoverRegistries(client);
    return this.indexers.get(key);
  }

  private async discoverRegistries(client?: PoolClient) {
    if (this.discovery) {
      for (const owner of await this.discovery.knownRegistries(client)) {
        const key = this.key(owner);
        if (!this.indexers.has(key)) this.indexers.set(key, this.discovery.createIndexer(owner));
      }
    }
  }

  async poll(workerId: string): Promise<number | null> {
    await this.discoverRegistries();
    // Give every registry a chance to progress even when another RPC scan fails.
    const results = await Promise.allSettled([...this.indexers.values()].map((indexer) => indexer.poll(workerId)));
    const failure = results.find((result) => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
    let count: number | null = null;
    for (const result of results) {
      if (result.status === 'fulfilled' && result.value !== null) count = (count ?? 0) + result.value;
    }
    return count;
  }

  private key(owner: CheckpointOwner): string {
    return `${owner.network.toLowerCase()}:${owner.chainId}:${owner.contractAddress.toLowerCase()}`;
  }
}

export interface RpcChainIndexerOptions extends CheckpointOwner {
  batchSize: number;
  deploymentBlock: number;
  maxBatchSize?: number;
  requiredConfirmations: number;
}

function bytes16ToUuid(value: unknown, name: string): string {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{32}$/.test(value)) {
    throw new Error(`CHAIN_EVENT_${name.toUpperCase()}_INVALID`);
  }
  const hex = value.slice(2).toLowerCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function eventType(log: RpcContractEvent): ChainEventType {
  switch (log.eventName) {
    case 'LicenseIssued':
    case 'LicenseIssuedForProvider':
      return 'LICENSE_ISSUED';
    case 'LicenseRenewed':
      return 'LICENSE_RENEWED';
    case 'ActivationKeyRotated':
      return 'KEY_ROTATED';
    case 'ActiveDeviceCountSynced':
      return 'ACTIVE_DEVICE_COUNT_SYNCED';
    case 'LicenseStatusChanged': {
      const status = Number(log.args.status);
      if (status === 1) return 'LICENSE_RESUMED';
      if (status === 2) return 'LICENSE_SUSPENDED';
      if (status === 3) return 'LICENSE_REVOKED';
      throw new Error('CHAIN_EVENT_LICENSE_STATUS_UNSUPPORTED');
    }
    default:
      throw new Error(`CHAIN_EVENT_${log.eventName}_UNSUPPORTED`);
  }
}

function eventPayload(log: RpcContractEvent): Record<string, unknown> {
  if (log.eventName === 'LicenseIssued' || log.eventName === 'LicenseIssuedForProvider') {
    return {
      activationCommitment: log.args.activationCommitment,
      expiresAt: new Date(Number(log.args.expiresAt) * 1_000).toISOString(),
      keyVersion: Number(log.args.activationKeyVersion),
      planCommitment: log.args.planCommitment,
      ...(log.eventName === 'LicenseIssuedForProvider' ? { providerNamespace: log.args.providerNamespace } : { provider: log.args.provider }),
    };
  }
  if (log.eventName === 'LicenseRenewed') {
    return {
      expiresAt: new Date(Number(log.args.expiresAt) * 1_000).toISOString(),
    };
  }
  if (log.eventName === 'ActivationKeyRotated') {
    return {
      activationCommitment: log.args.activationCommitment,
      keyVersion: Number(log.args.activationKeyVersion),
    };
  }
  if (log.eventName === 'ActiveDeviceCountSynced') {
    return {
      activeDeviceCount: Number(log.args.activeDeviceCount),
      deviceStateVersion: Number(log.args.deviceStateVersion),
    };
  }
  return {};
}

function identity(transactionHash: string, logIndex: number): string {
  return `${transactionHash.toLowerCase()}:${logIndex}`;
}

export class RpcChainIndexerService implements RegistryChainIndexer {
  private lastCompletedBlock: number | undefined;
  private rpcBlockRangeLimit: number | undefined;
  private batchSize: number;

  constructor(
    private readonly checkpoints: Pick<
      ChainIndexerCheckpointRepository,
      | 'claimRange'
      | 'commandContext'
      | 'commandEventBlocks'
      | 'completeRange'
      | 'eventIdentities'
      | 'release'
    > & Partial<Pick<ChainIndexerCheckpointRepository, 'pendingReceiptBlocks'>>,
    private readonly indexer: Pick<
      ChainIndexerService,
      'ingest' | 'markReorged'
    >,
    private readonly rpc: ChainEventRpcPort,
    private readonly options: RpcChainIndexerOptions,
  ) {
    this.batchSize = Math.min(options.batchSize, options.maxBatchSize ?? options.batchSize);
  }

  async indexCommand(commandId: string, transactionHash: string, receiptBlock?: number): Promise<void> {
    const [latestBlock, observedBlocks] = await Promise.all([
      this.rpc.latestBlock(),
      this.checkpoints.commandEventBlocks(this.options, commandId),
    ]);
    const scanHead = this.finalizedBlock(latestBlock) - LOG_SCAN_SAFETY_BLOCKS;
    // Revisit old observations before ingesting a receipt from a different block.
    const blocks = new Set(observedBlocks);
    if (receiptBlock !== undefined) {
      blocks.delete(receiptBlock);
      blocks.add(receiptBlock);
    }
    for (const block of blocks) {
      if (block >= this.options.deploymentBlock && block <= scanHead) {
        await this.indexRange(block, block, latestBlock, { commandId, transactionHash });
      }
    }
  }

  async canonicalTime(): Promise<Date> {
    const finalizedBlock = this.finalizedBlock(await this.rpc.latestBlock());
    if (finalizedBlock < this.options.deploymentBlock) {
      throw new Error('CHAIN_FINALIZED_HEAD_UNAVAILABLE');
    }
    return this.rpc.blockTimestamp(finalizedBlock);
  }

  async poll(workerId: string): Promise<number | null> {
    const latestBlock = await this.rpc.latestBlock();
    const scanHead = this.finalizedBlock(latestBlock) - LOG_SCAN_SAFETY_BLOCKS;
    if (scanHead < this.options.deploymentBlock) return null;
    // Receipt lookup proves a submitted transaction's block without skipping
    // any historical range. Read its canonical logs through the same ingestion
    // path so a long offline backfill cannot delay already-paid purchases.
    let receiptEvents = 0;
    const receiptBlocks = await this.checkpoints.pendingReceiptBlocks?.(this.options) ?? [];
    for (const block of receiptBlocks) {
      if (block >= this.options.deploymentBlock && block <= scanHead) {
        receiptEvents += await this.indexRange(block, block, latestBlock);
      }
    }
    if (
      this.lastCompletedBlock !== undefined &&
      scanHead <= this.lastCompletedBlock
    ) {
      return receiptEvents > 0 ? receiptEvents : null;
    }
    const overlap = this.options.requiredConfirmations + 1;
    // A provider limit smaller than the overlap still needs a claim that advances the cursor.
    const claimSize = Math.max(overlap + 1, Math.min(this.batchSize, this.rpcBlockRangeLimit ?? this.batchSize));
    const range = await this.checkpoints.claimRange(
      this.options,
      workerId,
      this.options.deploymentBlock,
      scanHead,
      claimSize,
      overlap,
    );
    if (!range) return receiptEvents > 0 ? receiptEvents : null;
    if (range.fromBlock > range.toBlock) {
      await this.checkpoints.release(this.options, workerId);
      return receiptEvents > 0 ? receiptEvents : null;
    }
    try {
      const count = await this.indexRange(range.fromBlock, range.toBlock, latestBlock);
      await this.checkpoints.completeRange(
        this.options,
        workerId,
        range,
        await this.rpc.blockHash(range.toBlock),
      );
      this.lastCompletedBlock = range.toBlock;
      const batchLimit = Math.min(this.options.maxBatchSize ?? this.options.batchSize, this.rpcBlockRangeLimit ?? Infinity);
      if (scanHead - range.toBlock >= claimSize && range.toBlock - range.fromBlock + 1 === claimSize) {
        this.batchSize = Math.min(claimSize * 2, batchLimit);
      }
      return receiptEvents + count;
    } catch (error) {
      await this.checkpoints.release(this.options, workerId);
      throw error;
    }
  }

  private finalizedBlock(latestBlock: number): number {
    return latestBlock - this.options.requiredConfirmations + 1;
  }

  private async indexRange(
    fromBlock: number, toBlock: number, latestBlock: number,
    target?: { commandId: string; transactionHash: string },
  ): Promise<number> {
    const [blockLogs, existing] = await Promise.all([
      this.contractEvents(fromBlock, toBlock),
      target
        ? this.checkpoints.eventIdentities(this.options, fromBlock, toBlock, target.commandId)
        : this.checkpoints.eventIdentities(this.options, fromBlock, toBlock),
    ]);
    const logs = target ? blockLogs.filter((log) =>
      log.transactionHash.toLowerCase() === target.transactionHash.toLowerCase() &&
      bytes16ToUuid(log.args.commandId, 'commandId') === target.commandId) : blockLogs;
    const canonical = new Map(logs.map((log) => [
      identity(log.transactionHash, log.logIndex), log.blockHash.toLowerCase(),
    ]));
    for (const stored of existing) {
      if (canonical.get(identity(stored.transactionHash, stored.logIndex)) !== stored.blockHash.toLowerCase()) {
        await this.indexer.markReorged(stored.id);
      }
    }
    for (const log of logs) await this.ingest(log, latestBlock);
    return logs.length;
  }

  private async contractEvents(
    fromBlock: number,
    toBlock: number,
  ): Promise<RpcContractEvent[]> {
    const logs: RpcContractEvent[] = [];
    let chunkFrom = fromBlock;
    while (chunkFrom <= toBlock) {
      const size = Math.min(toBlock - chunkFrom + 1, this.options.maxBatchSize ?? Infinity, this.rpcBlockRangeLimit ?? Infinity);
      const chunkTo = chunkFrom + size - 1;
      try {
        for (const log of await this.rpc.contractEvents(chunkFrom, chunkTo)) logs.push(log);
        chunkFrom = chunkTo + 1;
      } catch (error) {
        const limit = this.providerBlockRangeLimit(error);
        if (limit === null || limit >= size) throw error;
        this.rpcBlockRangeLimit = Math.min(this.rpcBlockRangeLimit ?? limit, limit);
      }
    }
    return logs;
  }

  private providerBlockRangeLimit(error: unknown): number | null {
    const message = error instanceof Error ? error.message : String(error);
    const match = /up to (?:a )?(\d+) block range/i.exec(message);
    if (!match) return null;
    const parsed = Number(match[1]);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }

  private async ingest(
    log: RpcContractEvent,
    latestBlock: number,
  ): Promise<void> {
    const commandId = bytes16ToUuid(log.args.commandId, 'commandId');
    const licenseId = bytes16ToUuid(log.args.licenseId, 'licenseId');
    const context = await this.checkpoints.commandContext(commandId);
    // A fresh environment may start at a deployed contract's block after the
    // chain already contains events from another database. Preserve the
    // checkpoint and ignore those unowned historical events; a command that is
    // present but points at another license remains a hard integrity failure.
    if (!context) return;
    this.assertContext(context, licenseId);
    await this.indexer.ingest({
      blockHash: log.blockHash,
      blockNumber: Number(log.blockNumber),
      chainCommandId: context.commandId,
      chainId: this.options.chainId,
      confirmationCount: latestBlock - Number(log.blockNumber) + 1,
      contractAddress: this.options.contractAddress.toLowerCase(),
      eventType: eventType(log),
      ...(context.licenseDeviceId ? { licenseDeviceId: context.licenseDeviceId } : {}),
      licenseId,
      logIndex: log.logIndex,
      network: this.options.network.toLowerCase(),
      payload: eventPayload(log),
      providerUserId: context.providerUserId,
      transactionHash: log.transactionHash,
    });
  }

  private assertContext(
    context: ChainCommandEventContext | null,
    licenseId: string,
  ): asserts context is ChainCommandEventContext {
    if (!context || context.licenseId !== licenseId) {
      throw new Error('CHAIN_EVENT_COMMAND_CONTEXT_MISMATCH');
    }
  }
}
