import { chainRpcDeadline, findChainRpcError } from '../../../platform/blockchain/viem-rpc-transport.js';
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
const REGISTRY_REFRESH_INTERVAL_MS = 60_000;
const AUTOMATIC_CHECKPOINT_CHUNK = 32;
const RECEIPT_SCAN_BUDGET_MS = 4_000;

export interface ChainRpcIndexerPort {
  canonicalTime(): Promise<Date>;
  poll(workerId: string): Promise<number | null>;
}

export interface RegistryChainIndexer extends ChainRpcIndexerPort {
  indexCommand(commandId: string, transactionHash: string, receiptBlock?: number): Promise<void>;
}

export interface ReconciliationIndexer extends ChainRpcIndexerPort {
  initialize?(): Promise<void>;
  registry(owner: CheckpointOwner): Promise<RegistryChainIndexer | undefined>;
}

export interface RegistryIndexerRegistration {
  owner: CheckpointOwner;
  indexer: RegistryChainIndexer;
}

export class CompositeChainRpcIndexer implements ReconciliationIndexer {
  private readonly indexers = new Map<string, RegistryChainIndexer>();
  private nextDiscoveryAt = 0;
  private discoveryInFlight: Promise<void> | undefined;

  constructor(
    private readonly configured: readonly [RegistryIndexerRegistration, ...RegistryIndexerRegistration[]],
    private readonly discovery?: {
      knownRegistries(): Promise<CheckpointOwner[]>;
      createIndexer(owner: CheckpointOwner): RegistryChainIndexer;
    },
  ) {
    for (const entry of configured) this.indexers.set(this.key(entry.owner), entry.indexer);
  }

  canonicalTime(): Promise<Date> { return this.configured[0].indexer.canonicalTime(); }

  async initialize(): Promise<void> {
    await this.discoverRegistries();
  }

  async registry(owner: CheckpointOwner): Promise<RegistryChainIndexer | undefined> {
    const key = this.key(owner);
    if (!this.indexers.has(key)) await this.discoverRegistries();
    return this.indexers.get(key);
  }

  private discoverRegistries(): Promise<void> | undefined {
    const discovery = this.discovery;
    if (!discovery) return;
    return this.discoveryInFlight ??= Promise.resolve().then(async () => {
      for (const owner of await discovery.knownRegistries()) {
        const key = this.key(owner);
        if (!this.indexers.has(key)) this.indexers.set(key, discovery.createIndexer(owner));
      }
    }).finally(() => {
      this.nextDiscoveryAt = performance.now() + REGISTRY_REFRESH_INTERVAL_MS;
      this.discoveryInFlight = undefined;
    });
  }

  async poll(workerId: string): Promise<number | null> {
    if (this.discoveryInFlight || performance.now() >= this.nextDiscoveryAt) await this.discoverRegistries();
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
  private lastReceiptBlock: number | undefined;
  private rpcBlockRangeLimit: number | undefined;
  private batchSize: number;
  private checkpointChunkSize = AUTOMATIC_CHECKPOINT_CHUNK;
  private resumeCheckpointAt: number | undefined;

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
    const deadline = chainRpcDeadline.getStore();
    deadline?.throwIfAborted();
    const latestBlock = await this.rpc.latestBlock();
    const scanHead = this.finalizedBlock(latestBlock) - LOG_SCAN_SAFETY_BLOCKS;
    if (scanHead < this.options.deploymentBlock) return null;
    // Give checkpoint work the first use of the automatic budget. Receipt
    // blocks keep their fast path during backfill, with a shorter RPC budget.
    if (deadline) {
      const checkpointEvents = await this.scanCheckpoint(workerId, latestBlock, scanHead, deadline);
      deadline.throwIfAborted();
      const receiptDeadline = AbortSignal.any([deadline, AbortSignal.timeout(RECEIPT_SCAN_BUDGET_MS)]);
      let receiptEvents = 0;
      try {
        receiptEvents = await chainRpcDeadline.run(receiptDeadline, () => this.scanReceiptBlocks(latestBlock, scanHead));
      } catch (error) {
        if (!receiptDeadline.aborted || deadline.aborted) throw error;
      }
      return checkpointEvents === null && receiptEvents === 0 ? null : (checkpointEvents ?? 0) + receiptEvents;
    }
    const receiptEvents = await this.scanReceiptBlocks(latestBlock, scanHead);
    const checkpointEvents = await this.scanCheckpoint(workerId, latestBlock, scanHead);
    return checkpointEvents === null && receiptEvents === 0 ? null : (checkpointEvents ?? 0) + receiptEvents;
  }

  private async scanReceiptBlocks(latestBlock: number, scanHead: number): Promise<number> {
    const deadline = chainRpcDeadline.getStore();
    // Receipt lookup proves a submitted transaction's block without skipping
    // any historical range. Read its canonical logs through the same ingestion
    // path so a long offline backfill cannot delay already-paid purchases.
    let receiptEvents = 0;
    const floor = this.options.deploymentBlock - 1;
    const afterBlock = this.lastReceiptBlock ?? floor;
    let receiptBlocks = await this.checkpoints.pendingReceiptBlocks?.(
      this.options, this.options.deploymentBlock, scanHead, afterBlock,
    ) ?? [];
    if (receiptBlocks.length === 0 && afterBlock !== floor) {
      this.lastReceiptBlock = undefined;
      receiptBlocks = await this.checkpoints.pendingReceiptBlocks?.(
        this.options, this.options.deploymentBlock, scanHead, floor,
      ) ?? [];
    }
    for (const block of receiptBlocks) {
      deadline?.throwIfAborted();
      if (block >= this.options.deploymentBlock && block <= scanHead) {
        // Advance even if this block fails so one persistent failure cannot starve later blocks.
        this.lastReceiptBlock = block;
        receiptEvents += await this.indexRange(block, block, latestBlock);
      }
    }
    return receiptEvents;
  }

  private async scanCheckpoint(
    workerId: string, latestBlock: number, scanHead: number, deadline?: AbortSignal,
  ): Promise<number | null> {
    if (
      this.lastCompletedBlock !== undefined &&
      scanHead <= this.lastCompletedBlock
    ) {
      return null;
    }
    deadline?.throwIfAborted();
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
    if (!range) return null;
    if (range.fromBlock > range.toBlock) {
      await this.checkpoints.release(this.options, workerId);
      return null;
    }
    const resumeAt = this.resumeCheckpointAt ?? range.fromBlock;
    let fromBlock = deadline && resumeAt <= range.toBlock ? Math.max(range.fromBlock, resumeAt) : range.fromBlock;
    let toBlock = range.toBlock;
    try {
      let count = 0;
      while (fromBlock <= range.toBlock) {
        deadline?.throwIfAborted();
        toBlock = deadline ? Math.min(range.toBlock, fromBlock + this.checkpointChunkSize - 1) : range.toBlock;
        count += await this.indexRange(fromBlock, toBlock, latestBlock, undefined, Boolean(deadline));
        deadline?.throwIfAborted();
        const blockHash = await this.rpc.blockHash(toBlock);
        const keepClaim = toBlock < range.toBlock;
        await this.checkpoints.completeRange(this.options, workerId, { fromBlock, toBlock }, blockHash,
          ...(deadline ? [keepClaim] : []));
        fromBlock = toBlock + 1;
        // next_block durably tracks new blocks. Resume the overlap too when this
        // worker times out, so a dense overlap cannot consume every retry.
        this.resumeCheckpointAt = keepClaim ? fromBlock : undefined;
      }
      this.lastCompletedBlock = range.toBlock;
      const batchLimit = Math.min(this.options.maxBatchSize ?? this.options.batchSize, this.rpcBlockRangeLimit ?? Infinity);
      if (scanHead - range.toBlock >= claimSize && range.toBlock - range.fromBlock + 1 === claimSize) {
        this.batchSize = Math.min(claimSize * 2, batchLimit);
        if (deadline) this.checkpointChunkSize = Math.min(this.checkpointChunkSize * 2, AUTOMATIC_CHECKPOINT_CHUNK);
      }
      return count;
    } catch (error) {
      if (deadline && (deadline.aborted || findChainRpcError(error)?.failure.reason === 'timeout')) {
        const attempted = toBlock - fromBlock + 1;
        this.checkpointChunkSize = Math.max(1, Math.floor(attempted / 2));
        this.batchSize = Math.max(overlap + 1, Math.floor(claimSize / 2));
      }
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
    skipConfirmed = false,
  ): Promise<number> {
    const deadline = chainRpcDeadline.getStore();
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
    const accountedFor = new Set<string>();
    for (const stored of existing) {
      deadline?.throwIfAborted();
      const key = identity(stored.transactionHash, stored.logIndex);
      if (canonical.get(key) !== stored.blockHash.toLowerCase()) {
        await this.indexer.markReorged(stored.id);
      } else if (skipConfirmed && stored.finalityStatus === 'CONFIRMED') {
        accountedFor.add(key);
      }
    }
    for (const log of logs) {
      deadline?.throwIfAborted();
      if (!accountedFor.has(identity(log.transactionHash, log.logIndex))) await this.ingest(log, latestBlock);
    }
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
