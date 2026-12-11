// Mã hóa lệnh registry, ký transaction và theo dõi gửi qua RPC EVM.
import {
  BaseError,
  createPublicClient,
  defineChain,
  encodeFunctionData,
  getAddress,
  keccak256,
  parseSignature,
  serializeTransaction,
  type Address,
  type Hex,
  type Transaction,
  type TransactionReceipt,
} from 'viem';

import { uuidToBytes16 } from '../../../platform/crypto/license-crypto.js';
import {
  ChainSubmissionUnknownError,
  type ChainCommandInput,
  type ChainReceipt,
  type ChainRelayerPort,
  type ChainTransactionEstimate,
  type PreparedChainTransaction,
} from '../application/ports/chain-relayer.port.js';
import { licenseRegistryAbi } from './license-registry-contract.js';
import { ChainRpcError, createViemRpcTransport, findChainRpcError } from '../../../platform/blockchain/viem-rpc-transport.js';

const PRIORITY_FEE_BUMP_PERCENT = 20n;

export interface ChainDigestSigner {
  publicAddress(): Promise<Address>;
  sign(digest: Hex): Promise<Hex>;
}

export interface ViemRelayerRpc {
  getChainId(): Promise<number>;
  estimateFeesPerGas(): Promise<{
    maxFeePerGas: bigint;
    maxPriorityFeePerGas: bigint;
  }>;
  estimateGas(input: {
    account: Address;
    data: Hex;
    to: Address;
  }): Promise<bigint>;
  getTransactionCount(input: {
    address: Address;
    blockTag: 'pending';
  }): Promise<number>;
  getTransactionReceipt(input: { hash: Hex }): Promise<TransactionReceipt>;
  getTransaction?(input: { hash: Hex }): Promise<Transaction>;
  sendRawTransaction(input: { serializedTransaction: Hex }): Promise<Hex>;
}

export interface ViemChainRelayerOptions {
  chainId: number;
  fallbackRpcUrl?: string;
  network: string;
  rpc?: ViemRelayerRpc;
  rpcUrl: string;
  signer: ChainDigestSigner;
  namespaceContractAddress?: string;
  namespaceRegistryAddresses?: () => Promise<readonly string[]>;
}

function requiredString(
  payload: Record<string, unknown>,
  name: string,
): string {
  const value = payload[name];
  if (typeof value !== 'string' || value === '') {
    throw new Error(`CHAIN_PAYLOAD_${name.toUpperCase()}_REQUIRED`);
  }
  return value;
}

function requiredInteger(
  payload: Record<string, unknown>,
  name: string,
  minimum = 1,
): bigint {
  const value = payload[name];
  if (!Number.isSafeInteger(value) || Number(value) < minimum) {
    throw new Error(`CHAIN_PAYLOAD_${name.toUpperCase()}_INVALID`);
  }
  return BigInt(Number(value));
}

function timestamp(value: string): bigint {
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds))
    throw new Error('CHAIN_PAYLOAD_DATE_INVALID');
  return BigInt(Math.floor(milliseconds / 1_000));
}

function bytes32(value: string, name: string): Hex {
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error(`CHAIN_PAYLOAD_${name.toUpperCase()}_INVALID`);
  }
  return value as Hex;
}

/** Chọn lời gọi hợp đồng và kiểm tra trường payload trước khi mã hóa. */
export function encodeChainCommand(input: ChainCommandInput): Hex {
  const payload = input.payload;
  const commandId = uuidToBytes16(input.commandId);
  const licenseId = uuidToBytes16(requiredString(payload, 'licenseId'));
  const namespaceIssuance = input.commandType === 'ISSUE_LICENSE' && payload.providerNamespace !== undefined;
  if (namespaceIssuance && payload.providerAddress !== undefined) throw new Error('CHAIN_PAYLOAD_PROVIDER_IDENTITY_AMBIGUOUS');
  if (input.commandType === 'ISSUE_LICENSE' && (namespaceIssuance !== (payload.protocolVersion === 3))) throw new Error('CHAIN_PAYLOAD_PROVIDER_PROTOCOL_INVALID');
  const providerIdentity = namespaceIssuance
    ? bytes32(requiredString(payload, 'providerNamespace'), 'providerNamespace')
    : undefined;
  if (providerIdentity && /^0x0{64}$/.test(providerIdentity)) throw new Error('CHAIN_PAYLOAD_PROVIDERNAMESPACE_INVALID');
  switch (input.commandType) {
    case 'ISSUE_LICENSE':
      return encodeFunctionData({
        abi: licenseRegistryAbi,
        functionName: namespaceIssuance ? 'issueLicenseForProvider' : 'issueLicense',
        args: [
          commandId,
          licenseId,
          providerIdentity ?? getAddress(requiredString(payload, 'providerAddress')),
          uuidToBytes16(requiredString(payload, 'productId')),
          uuidToBytes16(requiredString(payload, 'planId')),
          requiredInteger(payload, 'planVersion'),
          bytes32(requiredString(payload, 'planCommitment'), 'planCommitment'),
          bytes32(
            requiredString(payload, 'activationCommitment'),
            'activationCommitment',
          ),
          requiredInteger(payload, 'keyVersion'),
          requiredInteger(payload, 'maxActiveDevices'),
          timestamp(requiredString(payload, 'expiresAt')),
        ],
      });
    case 'RENEW_LICENSE':
      return encodeFunctionData({
        abi: licenseRegistryAbi,
        functionName: 'renewLicense',
        args: [
          commandId,
          licenseId,
          timestamp(requiredString(payload, 'expiresAt')),
        ],
      });
    case 'SUSPEND_LICENSE':
    case 'RESUME_LICENSE':
    case 'REVOKE_LICENSE':
      return encodeFunctionData({
        abi: licenseRegistryAbi,
        functionName:
          input.commandType === 'SUSPEND_LICENSE'
            ? 'suspendLicense'
            : input.commandType === 'RESUME_LICENSE'
              ? 'resumeLicense'
              : 'revokeLicense',
        args: [commandId, licenseId],
      });
    case 'ROTATE_KEY':
      return encodeFunctionData({
        abi: licenseRegistryAbi,
        functionName: 'rotateActivationKey',
        args: [
          commandId,
          licenseId,
          bytes32(
            requiredString(payload, 'activationCommitment'),
            'activationCommitment',
          ),
          requiredInteger(payload, 'keyVersion'),
        ],
      });
    case 'SYNC_DEVICE_COUNT':
      return encodeFunctionData({
        abi: licenseRegistryAbi,
        functionName: 'syncActiveDeviceCount',
        args: [
          commandId,
          licenseId,
          requiredInteger(payload, 'activeDeviceCount', 0),
          requiredInteger(payload, 'deviceStateVersion'),
        ],
      });
    default:
      throw new Error(`CHAIN_COMMAND_${input.commandType}_UNSUPPORTED`);
  }
}

/** Chuẩn bị transaction có thể gửi lại và phân biệt lỗi RPC với kết quả on-chain. */
export class ViemChainRelayer implements ChainRelayerPort {
  private readonly rpc: ViemRelayerRpc;
  private readonly historyFallback?: Pick<ViemRelayerRpc, 'getTransaction' | 'getTransactionReceipt'>;
  private verifiedChainId?: number;

  constructor(private readonly options: ViemChainRelayerOptions) {
    if (options.rpc) {
      this.rpc = options.rpc;
      return;
    }
    const chain = defineChain({
      id: options.chainId,
      name: options.network,
      nativeCurrency: { decimals: 18, name: 'Ether', symbol: 'ETH' },
      rpcUrls: { default: { http: [options.rpcUrl] } },
      testnet: options.network !== 'mainnet',
    });
    const client = createPublicClient({
      chain,
      transport: createViemRpcTransport(options.rpcUrl, options.fallbackRpcUrl),
    });
    this.rpc = {
      getChainId: () => client.getChainId(),
      estimateFeesPerGas: () => client.estimateFeesPerGas({ type: 'eip1559' }),
      estimateGas: (input) => client.estimateGas(input),
      getTransactionCount: (input) => client.getTransactionCount(input),
      getTransactionReceipt: (input) => client.getTransactionReceipt(input),
      getTransaction: (input) => client.getTransaction(input),
      sendRawTransaction: (input) => client.sendRawTransaction(input),
    };
    if (options.fallbackRpcUrl && options.fallbackRpcUrl !== options.rpcUrl) {
      const fallback = createPublicClient({
        chain,
        transport: createViemRpcTransport(options.fallbackRpcUrl),
      });
      this.historyFallback = {
        getTransaction: (input) => fallback.getTransaction(input),
        getTransactionReceipt: (input) => fallback.getTransactionReceipt(input),
      };
    }
  }

  /** Kiểm tra chain ID và lấy ngữ cảnh nonce cho signer. */
  async getSubmissionContext(input: ChainCommandInput) {
    const relayerAddress = await this.getRelayerAddress(input);
    return {
      pendingNonce: await this.rpc.getTransactionCount({
        address: relayerAddress,
        blockTag: 'pending',
      }),
      relayerAddress,
    };
  }

  /** Ước lượng gas và phí cho lời gọi registry. */
  async estimate(input: ChainCommandInput): Promise<ChainTransactionEstimate> {
    const relayerAddress = await this.getRelayerAddress(input);
    const to = getAddress(input.contractAddress);
    const data = encodeChainCommand(input);
    const [fees, estimatedGas] = await Promise.all([
      this.rpc.estimateFeesPerGas(),
      this.rpc.estimateGas({ account: relayerAddress, data, to }),
    ]);
    const priorityFeeDelta = fees.maxPriorityFeePerGas * PRIORITY_FEE_BUMP_PERCENT / 100n;
    return {
      network: input.network,
      relayerAddress,
      data,
      gas: (estimatedGas * 120n) / 100n,
      maxFeePerGas: fees.maxFeePerGas + priorityFeeDelta,
      maxPriorityFeePerGas: fees.maxPriorityFeePerGas + priorityFeeDelta,
      to,
    };
  }

  private async getRelayerAddress(input: ChainCommandInput): Promise<Address> {
    await this.assertInputNetwork(input);
    const [signerAddress, rpcChainId] = await Promise.all([
      this.options.signer.publicAddress(),
      this.verifiedChainId ?? this.rpc.getChainId(),
    ]);
    if (rpcChainId !== this.options.chainId) {
      throw new Error('CHAIN_RPC_CHAIN_ID_MISMATCH');
    }
    this.verifiedChainId = rpcChainId;
    return signerAddress.toLowerCase() as Address;
  }

  /** Ký transaction với nonce xác định và tính hash trước khi gửi. */
  async prepare(estimate: ChainTransactionEstimate, nonce: number): Promise<PreparedChainTransaction> {
    const { network, relayerAddress, ...estimated } = estimate;
    const transaction = {
      ...estimated,
      chainId: this.options.chainId,
      nonce,
      type: 'eip1559' as const,
      value: 0n,
    };
    const digest = keccak256(serializeTransaction(transaction));
    const signature = parseSignature(await this.options.signer.sign(digest));
    const rawTransaction = serializeTransaction(transaction, signature);
    return {
      network,
      nonce,
      rawTransaction,
      relayerAddress,
      transactionHash: keccak256(rawTransaction),
    };
  }

  /** Gửi bytes đã ký và nhận diện trường hợp RPC đã biết transaction. */
  async broadcast(transaction: PreparedChainTransaction): Promise<void> {
    try {
      const hash = await this.rpc.sendRawTransaction({
        serializedTransaction: transaction.rawTransaction as Hex,
      });
      if (hash.toLowerCase() !== transaction.transactionHash.toLowerCase()) {
        throw new Error('CHAIN_RPC_TRANSACTION_HASH_MISMATCH');
      }
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === 'CHAIN_RPC_TRANSACTION_HASH_MISMATCH'
      ) {
        throw error;
      }
      const detail = error instanceof BaseError ? error.details : error instanceof Error ? error.message : '';
      // The providers receive the same signed bytes, so a duplicate response
      // acknowledges the locally computed hash. A used nonce alone proves nothing about that hash.
      if (/\b(?:already known|known transaction)\b/i.test(detail) &&
          keccak256(transaction.rawTransaction as Hex).toLowerCase() === transaction.transactionHash.toLowerCase()) return;
      if (/\bnonce too low\b/i.test(detail) && await this.hasTransaction(transaction.transactionHash as Hex)) return;
      throw new ChainSubmissionUnknownError(transaction.transactionHash);
    }
  }

  private async hasTransaction(hash: Hex): Promise<boolean> {
    for (const rpc of [this.rpc, this.historyFallback]) {
      if (!rpc?.getTransaction) continue;
      try {
        const transaction = await rpc.getTransaction({ hash });
        if (transaction.hash.toLowerCase() === hash.toLowerCase()) return true;
      } catch {
        // The other provider may already have seen the transaction.
      }
    }
    return false;
  }

  /** Tìm bằng chứng xác nhận nonce gắn với transaction trên chain. */
  async confirmedTransactionNonce(transactionHash: string, relayerAddress: string): Promise<number | null> {
    const hash = transactionHash as Hex;
    let rpcFailure: ChainRpcError | undefined;
    for (const rpc of [this.rpc, this.historyFallback]) {
      if (!rpc?.getTransaction) continue;
      try {
        const [transaction, receipt] = await Promise.all([
          rpc.getTransaction({ hash }),
          rpc.getTransactionReceipt({ hash }),
        ]);
        if (transaction.blockHash && receipt.status === 'success' &&
            receipt.blockHash === transaction.blockHash &&
            receipt.blockNumber === transaction.blockNumber &&
            transaction.hash.toLowerCase() === hash.toLowerCase() &&
            receipt.transactionHash.toLowerCase() === hash.toLowerCase() &&
            transaction.from.toLowerCase() === relayerAddress.toLowerCase() &&
            transaction.chainId === this.options.chainId) return transaction.nonce;
      } catch (error) {
        // An RPC can be missing historical data that another endpoint retains.
        const failure = findChainRpcError(error);
        if (failure?.code) rpcFailure = failure;
      }
    }
    if (rpcFailure) throw rpcFailure;
    return null;
  }

  /** Đọc và chuẩn hóa receipt theo hash transaction. */
  async receipt(transactionHash: string): Promise<ChainReceipt | null> {
    try {
      const receipt = await this.rpc.getTransactionReceipt({
        hash: transactionHash as Hex,
      });
      return {
        blockHash: receipt.blockHash,
        blockNumber: Number(receipt.blockNumber),
        status: receipt.status === 'success' ? 'SUCCESS' : 'REVERTED',
        transactionHash: receipt.transactionHash,
      };
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      const message = error instanceof Error ? error.message : String(error);
      if (
        /TransactionReceiptNotFound|transaction receipt.*could not be found|receipt not found/i.test(
          `${name} ${message}`,
        )
      ) {
        return null;
      }
      throw new ChainRpcError('CHAIN_RPC_RECEIPT_FAILED', error);
    }
  }

  private async assertInputNetwork(input: ChainCommandInput): Promise<void> {
    if (
      input.chainId !== this.options.chainId ||
      input.network !== this.options.network
    ) {
      throw new Error('CHAIN_COMMAND_NETWORK_MISMATCH');
    }
    if (input.commandType === 'ISSUE_LICENSE' && input.payload.providerNamespace !== undefined &&
      (!this.options.namespaceContractAddress || input.contractAddress.toLowerCase() !== this.options.namespaceContractAddress.toLowerCase())) {
      const historical = await this.options.namespaceRegistryAddresses?.() ?? [];
      if (!historical.some((address) => address.toLowerCase() === input.contractAddress.toLowerCase())) throw new Error('PROVIDER_NAMESPACE_CAPABILITY_NOT_CONFIGURED');
    }
  }
}
