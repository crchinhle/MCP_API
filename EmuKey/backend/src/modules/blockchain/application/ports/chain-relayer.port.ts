// Định nghĩa dữ liệu giao dịch và giao diện chuyển lệnh đến blockchain.
export const CHAIN_RELAYER = Symbol('CHAIN_RELAYER');

export interface ChainCommandInput {
  commandId: string;
  commandType: string;
  contractAddress: string;
  chainId: number;
  network: string;
  payload: Record<string, unknown>;
  payloadHash: string;
}

export interface PreparedChainTransaction {
  network: string;
  nonce: number;
  rawTransaction: string;
  relayerAddress: string;
  transactionHash: string;
}

export interface ChainTransactionEstimate {
  network: string;
  relayerAddress: string;
  to: `0x${string}`;
  data: `0x${string}`;
  gas: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}

export type ChainReceiptStatus = 'PENDING' | 'REVERTED' | 'SUCCESS';

export interface ChainReceipt {
  blockHash?: string;
  blockNumber?: number;
  status: ChainReceiptStatus;
  transactionHash: string;
}

/** Giới hạn các thao tác RPC và ký mà dịch vụ lệnh cần sử dụng. */
export interface ChainRelayerPort {
  /** Gửi transaction đã ký bằng chính payload đã chuẩn bị. */
  broadcast(transaction: PreparedChainTransaction): Promise<void>;
  /** Đọc thông tin mạng và nonce phục vụ chuẩn bị lệnh. */
  getSubmissionContext(input: ChainCommandInput): Promise<{
    pendingNonce: number;
    relayerAddress: string;
  }>;
  /** Ước lượng dữ liệu cần thiết trước khi ký transaction. */
  estimate(input: ChainCommandInput): Promise<ChainTransactionEstimate>;
  /** Tạo transaction đã ký với nonce đã cấp. */
  prepare(
    estimate: ChainTransactionEstimate,
    nonce: number,
  ): Promise<PreparedChainTransaction>;
  /** Đọc kết quả của transaction theo hash đã lưu. */
  receipt(transactionHash: string): Promise<ChainReceipt | null>;
  /** Kiểm tra nonce theo bằng chứng transaction đã xác nhận. */
  confirmedTransactionNonce?(transactionHash: string, relayerAddress: string): Promise<number | null>;
}

/** Biểu diễn trường hợp cần đối soát vì kết quả gửi chưa xác định. */
export class ChainSubmissionUnknownError extends Error {
  constructor(public readonly transactionHash?: string) {
    super('CHAIN_SUBMISSION_UNKNOWN');
  }
}
