// Đọc block, log và receipt qua viem để indexer đối chiếu dữ liệu blockchain.
import {
  createPublicClient,
  defineChain,
  getAddress,
  type Address,
  type Hex,
} from 'viem';

import { licenseRegistryAbi } from './license-registry-contract.js';
import { ChainRpcError, createViemRpcTransport } from '../../../platform/blockchain/viem-rpc-transport.js';

const INDEXED_EVENT_NAMES = new Set([
  'ActivationKeyRotated',
  'ActiveDeviceCountSynced',
  'LicenseIssued',
  'LicenseIssuedForProvider',
  'LicenseRenewed',
  'LicenseStatusChanged',
]);

export interface RpcContractEvent {
  args: Record<string, unknown>;
  blockHash: Hex;
  blockNumber: bigint;
  eventName: string;
  logIndex: number;
  transactionHash: Hex;
}

export interface ChainEventRpcPort {
  /** Đọc hash của block để nhận diện thay đổi canonical. */
  blockHash(blockNumber: number): Promise<Hex>;
  /** Đọc thời gian block dùng trong đối soát finality. */
  blockTimestamp(blockNumber: number): Promise<Date>;
  /** Đọc hash và thời gian của cùng block qua RPC. */
  blockMetadata?(blockNumber: number): Promise<{ hash: Hex; timestamp: Date }>;
  /** Đọc event hợp đồng trong phạm vi block được yêu cầu. */
  contractEvents(
    fromBlock: number,
    toBlock: number,
  ): Promise<RpcContractEvent[]>;
  /** Đọc log phục vụ đối soát event của các transaction trong block receipt. */
  receiptBlockEvents(blockNumber: number, blockHash: Hex): Promise<RpcContractEvent[] | null>;
  /** Lấy chiều cao mới nhất để xác định biên quét. */
  latestBlock(): Promise<number>;
}

export interface ViemChainEventSourceOptions {
  chainId: number;
  contractAddress: Address;
  fallbackRpcUrl?: string;
  network: string;
  rpcUrl: string;
}

/** Chuẩn hóa dữ liệu RPC cho các bước quét và xác nhận canonical. */
export class ViemChainEventSource implements ChainEventRpcPort {
  private static readonly blockReads = new Map<string, Promise<{ hash: Hex; timestamp: Date }>>();
  private readonly client;

  constructor(private readonly options: ViemChainEventSourceOptions) {
    const chain = defineChain({
      id: options.chainId,
      name: options.network,
      nativeCurrency: { decimals: 18, name: 'Ether', symbol: 'ETH' },
      rpcUrls: { default: { http: [options.rpcUrl] } },
      testnet: options.network !== 'mainnet',
    });
    this.client = createPublicClient({
      cacheTime: 0,
      chain,
      transport: createViemRpcTransport(options.rpcUrl, options.fallbackRpcUrl),
    });
  }

  /** Lấy chiều cao mới nhất để xác định biên quét. */
  async latestBlock(): Promise<number> {
    try {
      return Number(await this.client.getBlockNumber());
    } catch (error) {
      throw new ChainRpcError('CHAIN_RPC_LATEST_BLOCK_FAILED', error);
    }
  }

  /** Đọc hash của block để nhận diện thay đổi canonical. */
  async blockHash(blockNumber: number): Promise<Hex> {
    try {
      return (await this.blockMetadata(blockNumber)).hash;
    } catch (error) {
      throw new ChainRpcError('CHAIN_RPC_BLOCK_HASH_FAILED', error);
    }
  }

  /** Đọc thời gian block dùng trong đối soát finality. */
  async blockTimestamp(blockNumber: number): Promise<Date> {
    try {
      return (await this.blockMetadata(blockNumber)).timestamp;
    } catch (error) {
      throw new ChainRpcError('CHAIN_RPC_BLOCK_TIMESTAMP_FAILED', error);
    }
  }

  /** Đọc hash và thời gian của cùng block qua RPC. */
  blockMetadata(blockNumber: number): Promise<{ hash: Hex; timestamp: Date }> {
    const key = `${this.options.network.toLowerCase()}:${this.options.chainId}:${blockNumber}`;
    const pending = ViemChainEventSource.blockReads.get(key);
    if (pending) return pending;
    const read = this.readBlockMetadata(blockNumber).finally(() => {
      ViemChainEventSource.blockReads.delete(key);
    });
    ViemChainEventSource.blockReads.set(key, read);
    return read;
  }

  private async readBlockMetadata(blockNumber: number): Promise<{ hash: Hex; timestamp: Date }> {
    try {
      const block = await this.client.getBlock({ blockNumber: BigInt(blockNumber) });
      if (!block.hash) throw new Error('CHAIN_BLOCK_HASH_UNAVAILABLE');
      return { hash: block.hash, timestamp: new Date(Number(block.timestamp) * 1_000) };
    } catch (error) {
      throw new ChainRpcError('CHAIN_RPC_BLOCK_METADATA_FAILED', error);
    }
  }

  /** Đọc event hợp đồng trong phạm vi block được yêu cầu. */
  contractEvents(
    fromBlock: number,
    toBlock: number,
  ): Promise<RpcContractEvent[]> {
    return this.readContractEvents({ fromBlock: BigInt(fromBlock), toBlock: BigInt(toBlock) });
  }

  /** Đọc log phục vụ đối soát event của các transaction trong block receipt. */
  async receiptBlockEvents(blockNumber: number, blockHash: Hex): Promise<RpcContractEvent[] | null> {
    // Use a fresh numbered read under this tick's deadline, independent of
    // checkpoint reads. Even an orphan's hash may still be served by getLogs.
    const [canonical, logs] = await Promise.allSettled([
      this.readBlockMetadata(blockNumber),
      this.readContractEvents({ blockHash }),
    ]);
    if (canonical.status === 'rejected') throw canonical.reason;
    if (canonical.value.hash.toLowerCase() !== blockHash.toLowerCase()) return null;
    if (logs.status === 'rejected') throw logs.reason;
    return logs.value;
  }

  private async readContractEvents(filter: { fromBlock: bigint; toBlock: bigint } | { blockHash: Hex }): Promise<RpcContractEvent[]> {
    try {
      const address = getAddress(this.options.contractAddress);
      const logs = await this.client.getContractEvents({
        abi: licenseRegistryAbi,
        address,
        ...filter,
        strict: true,
      });
      return logs
        .filter(
          (log) =>
            (!('blockHash' in filter) || (!log.removed && log.address.toLowerCase() === address.toLowerCase())) &&
            'eventName' in log &&
            INDEXED_EVENT_NAMES.has(String(log.eventName)),
        )
        .map((log) => {
          if (
            !log.blockHash ||
            log.blockNumber === null ||
            log.logIndex === null ||
            !log.transactionHash ||
            !('eventName' in log) ||
            !('args' in log)
          ) {
            throw new Error('CHAIN_EVENT_INCOMPLETE');
          }
          return {
            args: log.args as Record<string, unknown>,
            blockHash: log.blockHash,
            blockNumber: log.blockNumber,
            eventName: String(log.eventName),
            logIndex: log.logIndex,
            transactionHash: log.transactionHash,
          };
        });
    } catch (error) {
      throw new ChainRpcError('CHAIN_RPC_GET_EVENTS_FAILED', error);
    }
  }
}
