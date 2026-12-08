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
  blockHash(blockNumber: number): Promise<Hex>;
  blockTimestamp(blockNumber: number): Promise<Date>;
  blockMetadata?(blockNumber: number): Promise<{ hash: Hex; timestamp: Date }>;
  contractEvents(
    fromBlock: number,
    toBlock: number,
  ): Promise<RpcContractEvent[]>;
  latestBlock(): Promise<number>;
}

export interface ViemChainEventSourceOptions {
  chainId: number;
  contractAddress: Address;
  fallbackRpcUrl?: string;
  network: string;
  rpcUrl: string;
}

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

  async latestBlock(): Promise<number> {
    try {
      return Number(await this.client.getBlockNumber());
    } catch (error) {
      throw new ChainRpcError('CHAIN_RPC_LATEST_BLOCK_FAILED', error);
    }
  }

  async blockHash(blockNumber: number): Promise<Hex> {
    try {
      return (await this.blockMetadata(blockNumber)).hash;
    } catch (error) {
      throw new ChainRpcError('CHAIN_RPC_BLOCK_HASH_FAILED', error);
    }
  }

  async blockTimestamp(blockNumber: number): Promise<Date> {
    try {
      return (await this.blockMetadata(blockNumber)).timestamp;
    } catch (error) {
      throw new ChainRpcError('CHAIN_RPC_BLOCK_TIMESTAMP_FAILED', error);
    }
  }

  blockMetadata(blockNumber: number): Promise<{ hash: Hex; timestamp: Date }> {
    const key = `${this.options.network.toLowerCase()}:${this.options.chainId}:${blockNumber}`;
    const pending = ViemChainEventSource.blockReads.get(key);
    if (pending) return pending;
    const read = this.client.getBlock({ blockNumber: BigInt(blockNumber) }).then((block) => {
      if (!block.hash) throw new Error('CHAIN_BLOCK_HASH_UNAVAILABLE');
      return { hash: block.hash, timestamp: new Date(Number(block.timestamp) * 1_000) };
    }).catch((error: unknown) => {
      throw new ChainRpcError('CHAIN_RPC_BLOCK_METADATA_FAILED', error);
    }).finally(() => {
      ViemChainEventSource.blockReads.delete(key);
    });
    ViemChainEventSource.blockReads.set(key, read);
    return read;
  }

  async contractEvents(
    fromBlock: number,
    toBlock: number,
  ): Promise<RpcContractEvent[]> {
    try {
      const logs = await this.client.getContractEvents({
        abi: licenseRegistryAbi,
        address: getAddress(this.options.contractAddress),
        fromBlock: BigInt(fromBlock),
        strict: true,
        toBlock: BigInt(toBlock),
      });
      return logs
        .filter(
          (log) =>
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
