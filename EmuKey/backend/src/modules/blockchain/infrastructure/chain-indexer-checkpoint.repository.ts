// Lưu checkpoint quét block, lease và dữ liệu định danh event cho indexer.
import { Pool } from 'pg';
import type { Hex } from 'viem';

export interface ClaimedBlockRange {
  fromBlock: number;
  toBlock: number;
}

export interface IndexedEventIdentity {
  blockHash: string;
  blockNumber: number;
  finalityStatus: 'PENDING' | 'CONFIRMED';
  id: string;
  logIndex: number;
  transactionHash: string;
}

export interface ChainCommandEventContext {
  commandId: string;
  licenseDeviceId?: string;
  licenseId: string;
  providerUserId: string;
}

export interface CheckpointOwner {
  chainId: number;
  contractAddress: string;
  network: string;
}

export interface ReceiptEventTarget {
  commandId: string;
  transactionHash: string;
}

export interface PendingReceiptBlock {
  blockNumber: number;
  blockHash: Hex;
  targets: ReceiptEventTarget[];
}

const SUBMITTED_RECEIPT_BLOCK = "status='SUBMITTED' AND receipt_status='SUCCESS' AND receipt_block_number IS NOT NULL";
const REGISTRY_RECEIPT_WORK = `network=$1 AND chain_id=$2 AND contract_address=lower($3) AND ${SUBMITTED_RECEIPT_BLOCK}`;

/** Chia phạm vi quét theo registry và kiểm soát tiến độ giữa các worker. */
export class ChainIndexerCheckpointRepository {
  constructor(private readonly pool: Pool) {}

  /** Tìm registry có receipt đang chờ đối chiếu event. */
  async pendingReceiptRegistries(
    chain: Pick<CheckpointOwner, 'network' | 'chainId'>,
    contractAddresses: string[],
  ): Promise<string[]> {
    const result = await this.pool.query<{ address: string }>(
      `SELECT registry.address FROM unnest($3::text[]) AS registry(address)
       WHERE EXISTS (
         SELECT 1 FROM chain_commands
         WHERE network=$1 AND chain_id=$2 AND contract_address=registry.address
           AND ${SUBMITTED_RECEIPT_BLOCK}
       )`,
      [chain.network, chain.chainId, contractAddresses],
    );
    return result.rows.map(({ address }) => address);
  }

  /** Liệt kê block receipt cần được kiểm tra lại. */
  async pendingReceiptBlocks(
    owner: CheckpointOwner,
    deploymentBlock: number,
    finalizedHead: number,
    afterBlock: number,
    limit: number,
  ): Promise<PendingReceiptBlock[]> {
    const result = await this.pool.query<{ receipt_block_number: string; receipt_block_hash: Hex; targets: ReceiptEventTarget[] }>(
      // Chọn nhóm block cần đối soát receipt để giới hạn phạm vi truy vấn mỗi lượt.
      `WITH blocks AS (
         SELECT DISTINCT receipt_block_number FROM chain_commands
         WHERE ${REGISTRY_RECEIPT_WORK}
           AND receipt_block_number BETWEEN $4 AND $5 AND receipt_block_number > $6
         ORDER BY receipt_block_number LIMIT $7
       )
       SELECT receipt_block_number, receipt_block_hash,
              json_agg(json_build_object('commandId', id, 'transactionHash', transaction_hash)) AS targets
       FROM chain_commands JOIN blocks USING (receipt_block_number)
       WHERE ${REGISTRY_RECEIPT_WORK}
       GROUP BY receipt_block_number, receipt_block_hash ORDER BY receipt_block_number, receipt_block_hash`,
      [owner.network, owner.chainId, owner.contractAddress, deploymentBlock, finalizedHead, afterBlock, limit],
    );
    return result.rows.map((row) => ({
      blockNumber: Number(row.receipt_block_number), blockHash: row.receipt_block_hash, targets: row.targets,
    }));
  }

  /** Đặt lại thông tin kiểm tra của nhóm receipt theo block. */
  async recheckReceiptBlock(owner: CheckpointOwner, blockNumber: number, blockHash: Hex): Promise<void> {
    // The receipt is immutable. Reuse the existing same-hash reconciliation
    // path for a canonical mismatch, without taking over an active claim.
    await this.pool.query(
      // Đưa lệnh trong block lệch về trạng thái chưa rõ để worker truy vấn receipt lại.
      `WITH candidates AS (
         SELECT id FROM chain_commands WHERE ${REGISTRY_RECEIPT_WORK}
           AND receipt_block_number=$4 AND receipt_block_hash=$5
           AND verified_historical_nonce IS NULL
           AND (locked_at IS NULL OR locked_at < now() - interval '2 minutes')
         FOR UPDATE SKIP LOCKED
       )
       UPDATE chain_commands command
       SET status='SUBMITTED_UNKNOWN', locked_at=NULL, locked_by=NULL, updated_at=now()
       FROM candidates WHERE command.id=candidates.id`,
      [owner.network, owner.chainId, owner.contractAddress, blockNumber, blockHash],
    );
  }

  /** Đọc thông tin block gốc của các registry trong namespace. */
  async namespaceRegistryOrigins(
    chain: Pick<CheckpointOwner, 'network' | 'chainId'>,
  ): Promise<CheckpointOwner[]> {
    const result = await this.pool.query<{ contract_address: string }>(
      `SELECT DISTINCT contract_address FROM chain_commands
       WHERE network=$1 AND chain_id=$2 AND command_type='ISSUE_LICENSE'
         AND payload->>'protocolVersion'='3'
         AND payload->>'providerNamespace' ~ '^0x[0-9a-f]{64}$'`,
      [chain.network.toLowerCase(), chain.chainId],
    );
    return result.rows.map((row) => ({ network: chain.network.toLowerCase(), chainId: chain.chainId, contractAddress: row.contract_address }));
  }

  /** Giữ lease phạm vi block để tránh hai worker cập nhật cùng checkpoint. */
  async claimRange(
    owner: CheckpointOwner,
    workerId: string,
    deploymentBlock: number,
    latestBlock: number,
    batchSize: number,
    overlap: number,
  ): Promise<ClaimedBlockRange | null> {
    await this.pool.query(
      `INSERT INTO chain_indexer_checkpoints
         (network, chain_id, contract_address, next_block)
       VALUES ($1, $2, lower($3), $4)
       ON CONFLICT DO NOTHING`,
      [owner.network, owner.chainId, owner.contractAddress, deploymentBlock],
    );
    const result = await this.pool.query<{ next_block: string }>(
      `UPDATE chain_indexer_checkpoints
       SET locked_by=$4, locked_at=now(), updated_at=now()
       WHERE network=$1 AND chain_id=$2 AND contract_address=lower($3)
         AND (locked_at IS NULL OR locked_at < now() - interval '2 minutes')
       RETURNING next_block`,
      [owner.network, owner.chainId, owner.contractAddress, workerId],
    );
    const row = result.rows[0];
    if (!row) return null;
    const nextBlock = Number(row.next_block);
    const fromBlock = Math.max(deploymentBlock, nextBlock - overlap);
    return {
      fromBlock,
      toBlock: Math.min(latestBlock, fromBlock + batchSize - 1),
    };
  }

  /** Tiến checkpoint khi phạm vi đã xử lý vẫn thuộc lease hiện tại. */
  async completeRange(
    owner: CheckpointOwner,
    workerId: string,
    range: ClaimedBlockRange,
    blockHash: string,
    keepClaim = false,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE chain_indexer_checkpoints
       SET next_block=GREATEST(next_block,$5), last_scanned_block=$6,
           last_scanned_block_hash=$7, locked_by=CASE WHEN $8 THEN locked_by END,
           locked_at=CASE WHEN $8 THEN locked_at END,
           updated_at=now()
       WHERE network=$1 AND chain_id=$2 AND contract_address=lower($3)
         AND locked_by=$4`,
      [
        owner.network,
        owner.chainId,
        owner.contractAddress,
        workerId,
        range.toBlock + 1,
        range.toBlock,
        blockHash,
        keepClaim,
      ],
    );
  }

  /** Trả lease để worker có thể nhận lại phạm vi quét. */
  async release(owner: CheckpointOwner, workerId: string): Promise<void> {
    await this.pool.query(
      `UPDATE chain_indexer_checkpoints SET locked_by=NULL, locked_at=NULL,
         updated_at=now()
       WHERE network=$1 AND chain_id=$2 AND contract_address=lower($3)
         AND locked_by=$4`,
      [owner.network, owner.chainId, owner.contractAddress, workerId],
    );
  }

  /** Đọc định danh log đã lưu để so với dữ liệu RPC. */
  async eventIdentities(
    owner: CheckpointOwner,
    fromBlock: number,
    toBlock: number,
    commandId?: string,
  ): Promise<IndexedEventIdentity[]> {
    const range = `SELECT id, block_hash, block_number, transaction_hash, log_index, finality_status
       FROM chain_events
       WHERE network=$1 AND chain_id=$2 AND contract_address=lower($3)
         AND finality_status IN ('PENDING','CONFIRMED') AND block_number BETWEEN $4 AND $5`;
    const values = [owner.network, owner.chainId, owner.contractAddress, fromBlock, toBlock];
    const result = await this.pool.query<{
      block_hash: string;
      block_number: string;
      finality_status: IndexedEventIdentity['finalityStatus'];
      id: string;
      log_index: number;
      transaction_hash: string;
    }>(
      commandId === undefined ? range : `${range} AND chain_command_id=$6`,
      commandId === undefined ? values : [...values, commandId],
    );
    return result.rows.map((row) => ({
      blockHash: row.block_hash,
      blockNumber: Number(row.block_number),
      finalityStatus: row.finality_status,
      id: row.id,
      logIndex: Number(row.log_index),
      transactionHash: row.transaction_hash,
    }));
  }

  /** Tìm các block có log đang gắn với lệnh. */
  async commandEventBlocks(owner: CheckpointOwner, commandId: string): Promise<number[]> {
    const result = await this.pool.query<{ block_number: string }>(
      `SELECT DISTINCT block_number FROM chain_events
       WHERE chain_command_id=$1 AND network=$2 AND chain_id=$3
         AND lower(contract_address)=lower($4) AND finality_status <> 'REORGED'`,
      [commandId, owner.network, owner.chainId, owner.contractAddress],
    );
    return result.rows.map(({ block_number }) => Number(block_number));
  }

  /** Đọc ngữ cảnh registry và lệnh cần đối chiếu event. */
  async commandContext(
    commandId: string,
  ): Promise<ChainCommandEventContext | null> {
    const result = await this.pool.query<{
      id: string;
      license_device_id: string | null;
      license_id: string;
      provider_user_id: string;
    }>(
      `SELECT id, provider_user_id, license_id, license_device_id
       FROM chain_commands WHERE id=$1`,
      [commandId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      commandId: row.id,
      ...(row.license_device_id
        ? { licenseDeviceId: row.license_device_id }
        : {}),
      licenseId: row.license_id,
      providerUserId: row.provider_user_id,
    };
  }
}
