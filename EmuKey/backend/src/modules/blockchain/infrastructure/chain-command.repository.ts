// Lưu lệnh, lease xử lý, nonce và bằng chứng gửi transaction trong PostgreSQL.
import { Pool, type PoolClient } from 'pg';
import { postgresErrorCode } from '../../../platform/observability/error-diagnostics.js';
import type {
  ChainReceipt,
  PreparedChainTransaction,
} from '../application/ports/chain-relayer.port.js';

export type ChainCommandStatus =
  | 'PENDING'
  | 'SUBMITTED'
  | 'SUBMITTED_UNKNOWN'
  | 'CONFIRMED'
  | 'RETRYABLE_FAILED'
  | 'DEAD_LETTER'
  | 'ABANDONED'
  | 'SUPERSEDED';

export interface ChainCommandRecord {
  attemptCount: number;
  basisReorged?: boolean;
  chainId: number;
  commandId: string;
  commandType: string;
  contractAddress: string;
  licenseId: string;
  network: string;
  payload: Record<string, unknown>;
  payloadHash: string;
  nonce: number | null;
  receiptStatus: 'PENDING' | 'REVERTED' | 'SUCCESS' | null;
  relayerAddress: string | null;
  signedTransaction: string | null;
  status: ChainCommandStatus;
  transactionHash: string | null;
  verifiedHistoricalNonce?: number;
  claim?: ChainCommandClaim;
}

export interface ChainCommandClaim {
  workerId: string;
  claimedAt: string;
  status: ChainCommandStatus;
}

export const OPEN_CHAIN_COMMAND_STATUSES = [
  'PENDING', 'SUBMITTED', 'SUBMITTED_UNKNOWN', 'RETRYABLE_FAILED', 'DEAD_LETTER',
] as const satisfies readonly ChainCommandStatus[];

export interface OperationsCommandRow {
  commandId: string;
  licenseId: string;
  publicLicenseId: string;
  commandType: string;
  status: ChainCommandStatus;
  attemptCount: number;
  lastError: string | null;
  transactionHash: string | null;
  updatedAt: Date;
}

const RECEIPT_RECHECK_MS = 15_000;
// Leave room for completion time and scheduler jitter on a 3s poll.
const FRESH_RECEIPT_RECHECK_MS = 2_500;
const FRESH_SUBMISSION_WINDOW_MS = 120_000;

const OPERATIONS_COMMAND_COLUMNS = `c.id AS "commandId", c.license_id AS "licenseId",
  l.public_license_id AS "publicLicenseId", c.command_type AS "commandType", c.status,
  c.attempt_count AS "attemptCount", c.last_error AS "lastError",
  c.transaction_hash AS "transactionHash", c.updated_at AS "updatedAt"`;

function operationsCommand(row: OperationsCommandRow): OperationsCommandRow {
  // Older failures can include raw RPC errors and credentials.
  const lastError = row.lastError;
  return {
    ...row,
    lastError: !lastError || /^[A-Z][A-Z0-9_]{2,79}$/.test(lastError) ||
      lastError === 'RPC response unknown' || lastError === 'Confirmed projection has no canonical event'
      ? lastError : 'CHAIN_COMMAND_FAILED',
  };
}

/** Báo lệnh đang bị tiến trình khác giữ quyền xử lý. */
export class ChainCommandBusyError extends Error {
  constructor() { super('CHAIN_COMMAND_RECONCILIATION_BUSY'); }
}

/** Báo quyền ghi đã hết hiệu lực khi lease không còn khớp. */
export class ChainCommandClaimLostError extends Error {
  constructor() { super('CHAIN_COMMAND_CLAIM_LOST'); }
}

function claimPredicate(values: unknown[], claim: ChainCommandClaim | undefined, alias = ''): string {
  if (!claim) return '';
  const next = values.length + 1;
  values.push(claim.workerId, claim.claimedAt, claim.status);
  return `AND ${alias}locked_by=$${next} AND ${alias}locked_at=$${next + 1}::timestamptz AND ${alias}status=$${next + 2}`;
}

function checkClaim(result: { rowCount: number | null }, claim?: ChainCommandClaim): void {
  if (claim && result.rowCount === 0) throw new ChainCommandClaimLostError();
}

/** Báo chưa đủ bằng chứng để quyết định sử dụng lại nonce. */
export class UnverifiedNonceReservationError extends Error {
  constructor(readonly transactionHash: string | null) {
    super('CHAIN_NONCE_RESERVATION_UNVERIFIED');
  }
}

function mapCommand(row: Record<string, unknown>): ChainCommandRecord {
  const hash = row.payload_hash;
  if (!Buffer.isBuffer(hash)) throw new Error('INVALID_COMMAND_HASH');
  return {
    attemptCount: Number(row.attempt_count),
    ...(row.last_error === 'CHAIN_BASIS_REORGED' ? { basisReorged: true } : {}),
    chainId: Number(row.chain_id),
    commandId: String(row.id),
    commandType: String(row.command_type),
    contractAddress: String(row.contract_address),
    licenseId: String(row.license_id),
    network: String(row.network),
    payload: row.payload as Record<string, unknown>,
    payloadHash: `0x${hash.toString('hex')}`,
    nonce: row.nonce === null ? null : Number(row.nonce),
    ...(row.verified_historical_nonce == null ? {} : { verifiedHistoricalNonce: Number(row.verified_historical_nonce) }),
    receiptStatus:
      typeof row.receipt_status === 'string'
        ? (row.receipt_status as ChainCommandRecord['receiptStatus'])
        : null,
    relayerAddress:
      typeof row.relayer_address === 'string' ? row.relayer_address : null,
    signedTransaction:
      typeof row.signed_transaction === 'string'
        ? row.signed_transaction
        : null,
    status: row.status as ChainCommandStatus,
    ...(typeof row.claimed_at === 'string' && typeof row.locked_by === 'string' ? {
      claim: { workerId: row.locked_by, claimedAt: row.claimed_at, status: row.status as ChainCommandStatus },
    } : {}),
    transactionHash:
      typeof row.transaction_hash === 'string' ? row.transaction_hash : null,
  };
}

/** Kiểm soát chuyển trạng thái lệnh và quyền ghi của worker theo lease. */
export class ChainCommandRepository {
  constructor(
    private readonly pool: Pool,
  ) {}

  /** Đọc danh sách lệnh còn cần vận hành theo dõi. */
  async listOpen(page: number, pageSize: number, licenseId?: string) {
    const result = await this.pool.query<OperationsCommandRow>(
      `SELECT ${OPERATIONS_COMMAND_COLUMNS}
       FROM chain_commands c JOIN licenses l ON l.id=c.license_id
       WHERE c.status=ANY($1::varchar[]) AND ($4::uuid IS NULL OR c.license_id=$4)
       ORDER BY c.updated_at DESC, c.id DESC
       LIMIT $2 OFFSET $3`,
      [OPEN_CHAIN_COMMAND_STATUSES, pageSize + 1, (page - 1) * pageSize, licenseId ?? null],
    );
    return {
      items: result.rows.slice(0, pageSize).map(operationsCommand),
      page,
      pageSize,
      hasNextPage: result.rows.length > pageSize,
    };
  }

  /** Ghép lệnh với trạng thái sau đối soát. */
  async readReconciledCommand(commandId: string) {
    const result = await this.pool.query<OperationsCommandRow & {
      licenseStatus: string; expiresAt: Date; lastAppliedChainEventId: string | null;
    }>(
      `SELECT ${OPERATIONS_COMMAND_COLUMNS}, l.status AS "licenseStatus",
              l.expires_at AS "expiresAt", l.last_applied_chain_event_id AS "lastAppliedChainEventId"
       FROM chain_commands c JOIN licenses l ON l.id=c.license_id WHERE c.id=$1`,
      [commandId],
    );
    const row = result.rows[0];
    if (!row) return null;
    const { licenseStatus, expiresAt, lastAppliedChainEventId, ...command } = row;
    return {
      command: operationsCommand(command),
      license: {
        licenseId: command.licenseId, publicLicenseId: command.publicLicenseId,
        status: licenseStatus, expiresAt, lastAppliedChainEventId,
      },
    };
  }

  /** Giữ quyền xử lý lệnh đích trong khi chạy thao tác đối soát. */
  async withReconciliationClaim<T>(
    commandId: string,
    work: (command: ChainCommandRecord | null, client: PoolClient) => Promise<T>,
  ): Promise<T> {
    return this.transaction(async (client) => {
      await this.lockCommandLicense(client, commandId, true);
      const result = await client.query<Record<string, unknown>>(
        `SELECT *, locked_at >= now() - interval '2 minutes' AS lease_active,
                  verified_historical_nonce IS NOT NULL AS has_historical_nonce
         FROM chain_commands WHERE id=$1 FOR NO KEY UPDATE NOWAIT`,
        [commandId],
      ).catch((error: unknown) => {
        if (postgresErrorCode(error) === '55P03') throw new ChainCommandBusyError();
        throw error;
      });
      const row = result.rows[0];
      if (row?.lease_active === true) throw new ChainCommandBusyError();
      return work(row ? mapCommand(row) : null, client);
    });
  }

  /** Đọc các trường cần để đối soát receipt của lệnh. */
  async readReceiptTarget(id: string) {
    const result = await this.pool.query<{
      id: string; transactionHash: string | null; status: ChainCommandStatus; receiptStatus: string | null;
      hasHistoricalNonce: boolean; leaseActive: boolean; network: string; chainId: string; contractAddress: string;
    }>(
      `SELECT id, transaction_hash AS "transactionHash", status, receipt_status AS "receiptStatus",
              verified_historical_nonce IS NOT NULL AS "hasHistoricalNonce",
              locked_at >= now() - interval '2 minutes' AS "leaseActive",
              network, chain_id AS "chainId", contract_address AS "contractAddress"
       FROM chain_commands WHERE id=$1`,
      [id],
    );
    const row = result.rows[0];
    return row && { ...row, chainId: Number(row.chainId) };
  }

  /** Chọn lệnh sẵn sàng bằng khóa bỏ qua dòng do worker khác giữ. */
  async claimNext(workerId: string): Promise<ChainCommandRecord | null> {
    return this.transaction(async (client) => {
      const result = await client.query<Record<string, unknown>>(
        // Nhận lệnh đến hạn và gắn lease trong cùng câu lệnh để hai worker không lấy cùng một việc.
        `WITH candidate AS (
           SELECT id FROM chain_commands
           WHERE status IN ('PENDING', 'RETRYABLE_FAILED')
             AND (next_attempt_at IS NULL OR next_attempt_at <= now())
             AND (locked_at IS NULL OR locked_at < now() - interval '2 minutes')
           ORDER BY created_at, id
           FOR UPDATE SKIP LOCKED LIMIT 1
         )
         UPDATE chain_commands c
         SET locked_by = $1, locked_at = now(), attempt_count = attempt_count + 1,
             updated_at = now()
         FROM candidate WHERE c.id = candidate.id
         RETURNING c.*, c.locked_at::text AS claimed_at`,
        [workerId],
      );
      return result.rows[0] ? mapCommand(result.rows[0]) : null;
    });
  }

  /** Đưa lệnh retry hợp lệ về trạng thái chờ xử lý. */
  async markPending(id: string, workerId: string, claim?: ChainCommandClaim): Promise<void> {
    await this.transaction(async (client) => {
      await this.lockCommandLicense(client, id);
      const values: unknown[] = [id, workerId];
      const result = await client.query(
        `UPDATE chain_commands
         SET status='PENDING', next_attempt_at=NULL,
             last_error=NULL, updated_at=now()
         WHERE id=$1 AND status='RETRYABLE_FAILED' AND locked_by=$2 ${claimPredicate(values, claim)}
         RETURNING id`,
        values,
      );
      if (!result.rows[0]) {
        throw new ChainCommandClaimLostError();
      }
    });
  }

  /** Kiểm tra bằng chứng đã lưu trước khi cho phép phục hồi lệnh. */
  async recoverDeadLetter(
    commandId: string,
    mode: 'REQUEUE_NO_SUBMISSION' | 'RECONCILE_SAME_RAW' | 'ABANDON_REVERTED' | 'ABANDON_NO_EFFECT',
    reason: string,
    evidence?: Record<string, unknown>,
  ): Promise<ChainCommandRecord> {
    return this.transaction(async (client) => {
      await this.lockCommandLicense(client, commandId);
      const locked = await client.query<Record<string, unknown>>(
        `SELECT * FROM chain_commands WHERE id=$1 FOR UPDATE`,
        [commandId],
      );
      const current = locked.rows[0] ? mapCommand(locked.rows[0]) : null;
      if (!current) throw new Error('CHAIN_COMMAND_NOT_FOUND');
      if (current.status !== 'DEAD_LETTER') throw new Error('CHAIN_COMMAND_NOT_DEAD_LETTER');
      const detail = await client.query<Record<string, unknown>>(
        `SELECT receipt_status, signed_transaction, transaction_hash, nonce,
                relayer_address, resolution_evidence_type
         FROM chain_commands WHERE id=$1`,
        [commandId],
      );
      const row = detail.rows[0]!;
      const hasRaw = row.signed_transaction !== null || row.transaction_hash !== null;
      let query: string;
      let values: unknown[];
      if (mode === 'REQUEUE_NO_SUBMISSION') {
        // The failure transition releases unsigned reservations. A remaining
        // legacy reservation can still be reused by prepareTransaction.
        if (hasRaw) throw new Error('DEAD_LETTER_SUBMISSION_EVIDENCE_EXISTS');
        query = `UPDATE chain_commands
                 SET status='PENDING', next_attempt_at=NULL, last_error=NULL,
                     locked_by=NULL, locked_at=NULL, updated_at=now()
                 WHERE id=$1 AND status='DEAD_LETTER' RETURNING *`;
        values = [commandId];
      } else if (mode === 'RECONCILE_SAME_RAW') {
        if (row.signed_transaction === null || row.transaction_hash === null) {
          throw new Error('DEAD_LETTER_RAW_EVIDENCE_REQUIRED');
        }
        if (row.receipt_status === 'REVERTED') throw new Error('DEAD_LETTER_REVERTED_IS_FINAL');
        query = `UPDATE chain_commands
                 SET status='SUBMITTED_UNKNOWN', locked_by=NULL, locked_at=NULL,
                     last_error='MANUAL_SAME_RAW_RECONCILIATION', updated_at=now()
                 WHERE id=$1 AND status='DEAD_LETTER' RETURNING *`;
        values = [commandId];
      } else if (mode === 'ABANDON_REVERTED') {
        if (row.receipt_status !== 'REVERTED') throw new Error('DEAD_LETTER_REVERTED_RECEIPT_REQUIRED');
        query = `UPDATE chain_commands
                 SET status='ABANDONED', resolution_reason=$2,
                     resolution_evidence_type='RECEIPT_REVERTED',
                     resolution_evidence=jsonb_build_object(
                       'rpcSource', $3::text,
                       'checkedAt', to_char(statement_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
                     locked_by=NULL, locked_at=NULL, updated_at=now()
                 WHERE id=$1 AND status='DEAD_LETTER' RETURNING *`;
        values = [commandId, reason, typeof evidence?.rpcSource === 'string' ? evidence.rpcSource : 'manual-operator'];
      } else {
        if (!hasRaw || row.receipt_status !== null) throw new Error('DEAD_LETTER_NO_EFFECT_EVIDENCE_INVALID');
        const noEffect = evidence ?? {};
        for (const key of ['rpcSource', 'finalizedBlockNumber', 'finalizedBlockHash', 'observedNonce', 'consumingTransactionHash']) {
          if (noEffect[key] === undefined) throw new Error('DEAD_LETTER_NO_EFFECT_EVIDENCE_REQUIRED');
        }
        if (noEffect.contractStateNoEffect !== true) throw new Error('DEAD_LETTER_NO_EFFECT_PROOF_REQUIRED');
        query = `UPDATE chain_commands
                 SET status='ABANDONED', resolution_reason=$2,
                     resolution_evidence_type='RAW_TX_IRREVOCABLE_NO_EFFECT',
                     resolution_evidence=$3::jsonb,
                     locked_by=NULL, locked_at=NULL, updated_at=now()
                 WHERE id=$1 AND status='DEAD_LETTER' RETURNING *`;
        values = [
          commandId,
          reason,
          JSON.stringify({ ...noEffect, checkedAt: noEffect.checkedAt ?? new Date().toISOString() }),
        ];
      }
      const updated = await client.query<Record<string, unknown>>(query, values);
      if (!updated.rows[0]) throw new Error('CHAIN_COMMAND_RECOVERY_CONFLICT');
      return mapCommand(updated.rows[0]);
    });
  }

  /** Giữ lease cho lệnh cần xác minh kết quả broadcast. */
  async claimUnknown(workerId: string, freshOnly = false): Promise<ChainCommandRecord | null> {
    return this.claimStatus(workerId, 'SUBMITTED_UNKNOWN', freshOnly);
  }

  /** Kiểm tra còn lệnh đủ điều kiện cho vòng đối soát nhanh. */
  async hasFastReceiptWork(): Promise<boolean> {
    const { rows } = await this.pool.query<{ pending: boolean }>(
      // Kiểm tra cả receipt chưa thành công lẫn lệnh cần quét lại sau khi cơ sở chain thay đổi.
      `SELECT EXISTS (
         SELECT 1 FROM chain_commands
         WHERE status IN ('SUBMITTED', 'SUBMITTED_UNKNOWN') AND verified_historical_nonce IS NULL
           AND receipt_status IS DISTINCT FROM 'SUCCESS'
           AND submitted_at >= now() - $1 * interval '1 millisecond'
           AND (locked_at IS NULL OR locked_at < now() - interval '2 minutes')
         UNION ALL
         SELECT 1 FROM chain_commands
         WHERE status IN ('SUBMITTED', 'SUBMITTED_UNKNOWN')
           AND receipt_status='SUCCESS' AND receipt_block_number IS NOT NULL
           AND (status='SUBMITTED' OR (
             verified_historical_nonce IS NULL
             AND submitted_at >= now() - $1 * interval '1 millisecond'
             AND (locked_at IS NULL OR locked_at < now() - interval '2 minutes')
           ))
       ) AS pending`,
      [FRESH_SUBMISSION_WINDOW_MS],
    );
    return rows[0]?.pending === true;
  }

  /** Giữ lease cho lệnh đã gửi cần đọc receipt. */
  async claimSubmitted(workerId: string, freshOnly = false): Promise<ChainCommandRecord | null> {
    return this.claimStatus(workerId, 'SUBMITTED', freshOnly);
  }

  /** Đọc commitment của license phục vụ chuẩn bị lệnh. */
  async getLicenseCommitment(licenseId: string): Promise<{
    commitment: string;
    keyVersion: number;
  } | null> {
    const result = await this.pool.query<{
      activation_commitment: Buffer;
      activation_key_version: number;
    }>(
      `SELECT activation_commitment, activation_key_version FROM licenses
       WHERE id = $1 AND status = 'PENDING_ONCHAIN'`,
      [licenseId],
    );
    const row = result.rows[0];
    return row
      ? {
          commitment: `0x${row.activation_commitment.toString('hex')}`,
          keyVersion: Number(row.activation_key_version),
        }
      : null;
  }

  /** Đọc commitment tương ứng với dữ liệu xoay khóa. */
  async getRotationCommitment(licenseId: string): Promise<{
    commitment: string;
    keyVersion: number;
  } | null> {
    const result = await this.pool.query<{
      pending_activation_commitment: Buffer | null;
      pending_activation_key_version: number | null;
    }>(
      `SELECT pending_activation_commitment, pending_activation_key_version
       FROM licenses WHERE id = $1`,
      [licenseId],
    );
    const row = result.rows[0];
    return row?.pending_activation_commitment && row.pending_activation_key_version
      ? {
          commitment: `0x${row.pending_activation_commitment.toString('hex')}`,
          keyVersion: Number(row.pending_activation_key_version),
        }
      : null;
  }

  /** Tìm lệnh cấp license còn đủ điều kiện phục hồi dữ liệu khóa. */
  async findRecoverableIssue(
    commandId: string,
    licenseId: string,
  ): Promise<ChainCommandRecord | null> {
    const result = await this.pool.query<Record<string, unknown>>(
      `SELECT * FROM chain_commands
        WHERE id = $1 AND license_id = $2 AND command_type IN ('ISSUE_LICENSE', 'ROTATE_KEY')
          AND status IN ('PENDING', 'RETRYABLE_FAILED', 'DEAD_LETTER')
         AND transaction_hash IS NULL AND signed_transaction IS NULL`,
      [commandId, licenseId],
    );
    return result.rows[0] ? mapCommand(result.rows[0]) : null;
  }

  /** Khóa license và lệnh khi thay dữ liệu kích hoạt chưa gửi. */
  async rotatePendingActivation(
    command: ChainCommandRecord,
    commitment: string,
    keyVersion: number,
    payload: Record<string, unknown>,
    payloadHash: string,
  ): Promise<ChainCommandRecord> {
    return this.transaction(async (client) => {
      await client.query('SELECT id FROM licenses WHERE id=$1 FOR UPDATE', [command.licenseId]);
      const values: unknown[] = [command.commandId, command.licenseId];
      const claim = command.claim;
      const fence = claimPredicate(values, claim);
      const locked = await client.query<Record<string, unknown>>(
        `SELECT * FROM chain_commands
          WHERE id = $1 AND license_id = $2 AND command_type IN ('ISSUE_LICENSE', 'ROTATE_KEY')
           AND status IN ('PENDING', 'RETRYABLE_FAILED', 'DEAD_LETTER')
           AND nonce IS NULL AND transaction_hash IS NULL AND signed_transaction IS NULL
           ${fence || "AND (locked_at IS NULL OR locked_at < now() - interval '2 minutes')"}
         FOR UPDATE`,
        values,
      );
      checkClaim(locked, claim);
      const current = locked.rows[0] ? mapCommand(locked.rows[0]) : null;
      if (!current) throw new Error('ACTIVATION_ROTATION_NOT_ALLOWED');
      if (current.payloadHash !== command.payloadHash) {
        throw new Error('ACTIVATION_RECOVERY_CONFLICT');
      }
      await client.query(
        `UPDATE licenses
          SET activation_commitment = CASE WHEN $4 = 'ISSUE_LICENSE' THEN decode($2, 'hex') ELSE activation_commitment END,
              activation_key_version = CASE WHEN $4 = 'ISSUE_LICENSE' THEN $3 ELSE activation_key_version END,
              pending_activation_commitment = CASE WHEN $4 = 'ROTATE_KEY' THEN decode($2, 'hex') ELSE NULL END,
              pending_activation_key_version = CASE WHEN $4 = 'ROTATE_KEY' THEN $3 ELSE NULL END,
              updated_at = now()
          WHERE id = $1`,
        [command.licenseId, commitment.slice(2), keyVersion, command.commandType],
      );
      const updateValues: unknown[] = [command.commandId, JSON.stringify(payload), payloadHash.slice(2)];
      const updated = await client.query<Record<string, unknown>>(
        `UPDATE chain_commands
         SET payload = $2, payload_hash = decode($3, 'hex'), updated_at = now()
         WHERE id = $1 AND status IN ('PENDING', 'RETRYABLE_FAILED', 'DEAD_LETTER')
           ${claimPredicate(updateValues, claim)}
         RETURNING *, locked_at::text AS claimed_at`,
        updateValues,
      );
      checkClaim(updated, claim);
      return mapCommand(updated.rows[0]!);
    });
  }

  /** Giữ nonce dưới khóa theo signer sau khi kiểm tra lease và bằng chứng lịch sử. */
  async reserveNonce(
    id: string,
    relayerAddress: string,
    suggestedNonce: number,
    evidence?: { transactionHash: string; nonce: number },
    claim?: ChainCommandClaim,
  ): Promise<number> {
    if (!Number.isSafeInteger(suggestedNonce) || suggestedNonce < 0) {
      throw new Error('INVALID_RELAYER_NONCE');
    }
    return this.transaction(async (client) => {
      // Tuần tự hóa cấp nonce theo địa chỉ relayer để các worker không giữ trùng nonce.
      const lockKey = `chain-nonce:${relayerAddress.toLowerCase()}`;
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [lockKey],
      );
      // A historical nonce blocker can be an ancestor of this command.
      await this.lockCommandLicense(client, id);
      const currentValues: unknown[] = [id];
      const current = await client.query<{
        chain_id: string;
        network: string;
        nonce: string | null;
        relayer_address: string | null;
      }>(
        `SELECT network, chain_id, relayer_address, nonce
         FROM chain_commands WHERE id = $1 AND status='PENDING'
           ${claimPredicate(currentValues, claim)} FOR UPDATE`,
        currentValues,
      );
      checkClaim(current, claim);
      const row = current.rows[0];
      if (!row) throw new Error('CHAIN_COMMAND_NOT_FOUND');
      if (
        row.relayer_address &&
        row.relayer_address.toLowerCase() !== relayerAddress.toLowerCase()
      ) {
        throw new Error('CHAIN_RELAYER_CHANGED_AFTER_NONCE_RESERVATION');
      }
      if (row.nonce !== null) return Number(row.nonce);
      const historical = await client.query<{ id: string; transaction_hash: string | null }>(
        `SELECT id, transaction_hash FROM chain_commands
         WHERE network=$1 AND chain_id=$2 AND lower(relayer_address)=lower($3)
           AND nonce=$4 AND status='CONFIRMED' AND verified_historical_nonce IS NULL
         FOR UPDATE`,
        [row.network, row.chain_id, relayerAddress, suggestedNonce],
      );
      const blocker = historical.rows[0];
      // The row may have been reorged while dispatch fetched historical evidence.
      if (evidence && !blocker) throw new UnverifiedNonceReservationError(null);
      if (blocker) {
        if (!evidence || evidence.transactionHash !== blocker.transaction_hash ||
            !Number.isSafeInteger(evidence.nonce) || evidence.nonce < 0 || evidence.nonce >= suggestedNonce) {
          throw new UnverifiedNonceReservationError(blocker.transaction_hash);
        }
        const values: unknown[] = [id, blocker.id, evidence.nonce];
        const fenced = await client.query(
          `UPDATE chain_commands historical SET verified_historical_nonce=$3, updated_at=now()
           FROM chain_commands current_command
           WHERE current_command.id=$1 AND historical.id=$2 AND historical.status='CONFIRMED'
             AND historical.verified_historical_nonce IS NULL
             ${claimPredicate(values, claim, 'current_command.')}`,
          values,
        );
        checkClaim(fenced, claim);
      }
      const values: unknown[] = [id, row.network, row.chain_id, suggestedNonce, relayerAddress, Number.MAX_SAFE_INTEGER];
      const reserved = await client.query<{ nonce: string }>(
        // Match the partial unique index. Do not allocate past unverified
        // historical commands the RPC has not observed at their stored nonce.
        // Chọn nonce trống thấp nhất mà bằng chứng lịch sử cho phép rồi ghi vào lệnh còn giữ lease.
        `WITH occupied AS (
           SELECT nonce, status
           FROM chain_commands
           WHERE network = $2 AND chain_id = $3
             AND lower(relayer_address) = lower($5)
             AND nonce BETWEEN $4::bigint AND $6::bigint
             AND verified_historical_nonce IS NULL
             AND NOT (status IN ('ABANDONED', 'SUPERSEDED')
               AND resolution_evidence_type = 'NONCE_RESERVATION_RELEASED')
         ), candidates AS (
           SELECT $4::bigint AS nonce
           UNION ALL
           SELECT nonce + 1 FROM occupied WHERE nonce < $6::bigint
         ), next_nonce AS (
           SELECT MIN(candidate.nonce) AS value
           FROM candidates candidate
           WHERE NOT EXISTS (SELECT 1 FROM occupied WHERE nonce = candidate.nonce)
             AND NOT EXISTS (
               SELECT 1 FROM occupied
               WHERE status = 'CONFIRMED' AND nonce < candidate.nonce
             )
         )
         UPDATE chain_commands
         SET relayer_address = $5, nonce = next_nonce.value, updated_at = now()
         FROM next_nonce
         WHERE id = $1 AND status='PENDING' AND next_nonce.value IS NOT NULL
           ${claimPredicate(values, claim)}
         RETURNING nonce`,
        values,
      );
      if (!reserved.rows[0]) throw new UnverifiedNonceReservationError(null);
      return Number(reserved.rows[0].nonce);
    });
  }

  /** Lưu bytes transaction đã ký cùng hash để có thể đối soát hoặc gửi lại. */
  async markPrepared(
    id: string,
    transaction: PreparedChainTransaction,
    claim?: ChainCommandClaim,
  ): Promise<ChainCommandRecord> {
    const values: unknown[] = [id, transaction.rawTransaction, transaction.transactionHash,
      transaction.nonce, transaction.relayerAddress];
    const result = await this.pool.query<Record<string, unknown>>(
      `UPDATE chain_commands
       SET signed_transaction = $2, transaction_hash = $3, updated_at = now()
       WHERE id = $1 AND nonce = $4 AND lower(relayer_address) = lower($5)
         AND signed_transaction IS NULL AND status='PENDING' ${claimPredicate(values, claim)}
       RETURNING *`,
      values,
    );
    checkClaim(result, claim);
    if (!result.rows[0]) {
      const existing = await this.pool.query<Record<string, unknown>>(
        'SELECT * FROM chain_commands WHERE id = $1',
        [id],
      );
      if (!existing.rows[0]) throw new Error('CHAIN_COMMAND_NOT_FOUND');
      const command = mapCommand(existing.rows[0]);
      if (
        command.nonce !== transaction.nonce ||
        command.relayerAddress?.toLowerCase() !==
          transaction.relayerAddress.toLowerCase() ||
        command.transactionHash !== transaction.transactionHash ||
        command.signedTransaction !== transaction.rawTransaction
      ) {
        throw new Error('CHAIN_TRANSACTION_PREPARATION_CONFLICT');
      }
      return command;
    }
    return mapCommand(result.rows[0]);
  }

  /** Ghi dấu chuẩn bị gửi trước khi có tác dụng phụ bên RPC. */
  async beginBroadcast(id: string, transaction: PreparedChainTransaction, claim: ChainCommandClaim): Promise<void> {
    await this.transaction(async (client) => {
      await this.lockCommandLicense(client, id);
      const values: unknown[] = [id, transaction.transactionHash, transaction.rawTransaction];
      const result = await client.query(
        `UPDATE chain_commands SET status='SUBMITTED',
           submitted_at=COALESCE(submitted_at, now()), updated_at=now()
         WHERE id=$1 AND status='PENDING' AND transaction_hash=$2 AND signed_transaction=$3
           ${claimPredicate(values, claim)}`,
        values,
      );
      checkClaim(result, claim);
    });
  }

  /** Kiểm tra lại lease và cơ sở chain trước khi cho phép gửi. */
  async withBroadcastClaim(
    id: string, transaction: PreparedChainTransaction, claim: ChainCommandClaim, send: () => Promise<void>,
  ): Promise<void> {
    await this.transaction(async (client) => {
      await this.lockCommandLicense(client, id);
      const values: unknown[] = [id, transaction.transactionHash, transaction.rawTransaction];
      const { rows: [target] } = await client.query<{ basis_valid: boolean }>(
        // Kiểm tra event nền và khóa lệnh ngay trước khi gọi RPC để reorg có thể vô hiệu hóa quyền gửi.
        `SELECT (command.command_type='ISSUE_LICENSE' OR command.basis_chain_event_id IS NOT DISTINCT FROM (
           SELECT prior.confirmation_chain_event_id FROM chain_commands prior
           WHERE prior.license_id=command.license_id AND prior.status='CONFIRMED'
             AND prior.license_command_sequence < command.license_command_sequence
           ORDER BY prior.license_command_sequence DESC LIMIT 1
         )) AS basis_valid
         FROM chain_commands command
         WHERE command.id=$1 AND command.transaction_hash=$2 AND command.signed_transaction=$3
           AND command.locked_at >= now() - interval '2 minutes'
           ${claimPredicate(values, claim, 'command.')}
         FOR UPDATE OF command`,
        values,
      );
      if (!target) throw new ChainCommandClaimLostError();
      if (!target.basis_valid) throw new Error('CHAIN_BASIS_REORGED');
      await send();
    });
  }

  /** Ghi lệnh đã gửi sau khi có kết quả broadcast phù hợp. */
  async markSubmitted(id: string, owner?: PoolClient | ChainCommandClaim): Promise<void> {
    const claim = owner && 'claimedAt' in owner ? owner : undefined;
    const update = async (client: PoolClient) => {
      const values: unknown[] = [id];
      const result = await client.query(
        `UPDATE chain_commands SET status = 'SUBMITTED',
           submitted_at = COALESCE(submitted_at, now()), locked_by = NULL,
           receipt_checked_at = CASE WHEN status='SUBMITTED_UNKNOWN' AND
             (receipt_status IS NULL OR receipt_status='PENDING') THEN now() ELSE receipt_checked_at END,
           locked_at = NULL, last_error = NULL, updated_at = now()
         WHERE id = $1 AND status IN ('PENDING','SUBMITTED','SUBMITTED_UNKNOWN')
           AND transaction_hash IS NOT NULL AND signed_transaction IS NOT NULL
           ${claimPredicate(values, claim)}`,
        values,
      );
      checkClaim(result, claim);
    };
    if (owner && 'query' in owner) return update(owner);
    await this.transaction(async (client) => {
      await this.lockCommandLicense(client, id);
      await update(client);
    });
  }

  /** Giữ bằng chứng transaction để đối soát khi kết quả gửi không rõ. */
  async markUnknown(id: string, transactionHash?: string, claim?: ChainCommandClaim): Promise<void> {
    await this.transaction(async (client) => {
      await this.lockCommandLicense(client, id);
      // Broadcast can lose its response before markSubmitted runs. Record the
      // attempted submission and uncertainty atomically, following the DB state
      // machine while retaining the persisted nonce, hash, and signed bytes.
      if (!claim || claim.status === 'PENDING') {
        const values: unknown[] = [id];
        const result = await client.query(
          `UPDATE chain_commands SET status = 'SUBMITTED',
             submitted_at = COALESCE(submitted_at, now()), updated_at = now()
           WHERE id = $1 AND status = 'PENDING'
             AND transaction_hash IS NOT NULL AND signed_transaction IS NOT NULL
             ${claimPredicate(values, claim)}`,
          values,
        );
        checkClaim(result, claim);
        if (claim) claim = { ...claim, status: 'SUBMITTED' };
      }
      const values: unknown[] = [id, transactionHash ?? null];
      const result = await client.query(
        `UPDATE chain_commands SET status = 'SUBMITTED_UNKNOWN',
           transaction_hash = COALESCE($2, transaction_hash), locked_by = NULL,
           locked_at = NULL, last_error = 'RPC response unknown',
           receipt_checked_at = now(), updated_at = now()
         WHERE id = $1 AND status IN ('SUBMITTED','SUBMITTED_UNKNOWN')
           AND (receipt_status IS NULL OR receipt_status='PENDING') ${claimPredicate(values, claim)}`,
        values,
      );
      checkClaim(result, claim);
    });
  }

  /** Lưu receipt và chỉ nâng trạng thái khi cơ sở chain còn hợp lệ. */
  async markReceipt(id: string, receipt: ChainReceipt, owner?: PoolClient | ChainCommandClaim): Promise<void> {
    const claim = owner && 'claimedAt' in owner ? owner : undefined;
    const promote = claim?.status === 'SUBMITTED_UNKNOWN' && receipt.status === 'SUCCESS';
    const update = async (client: Pick<PoolClient, 'query'>) => {
      const values: unknown[] = [id, receipt.status, receipt.blockNumber ?? null,
        receipt.blockHash ?? null, receipt.transactionHash];
      const result = await client.query(
        // Cập nhật receipt nhưng giữ dấu reorg để receipt thành công không khôi phục nhầm lệnh.
        `UPDATE chain_commands
       SET ${promote ? "status=CASE WHEN last_error='CHAIN_BASIS_REORGED' THEN status ELSE 'SUBMITTED' END," : ''} receipt_status = $2,
           receipt_block_number = COALESCE($3, receipt_block_number),
           receipt_block_hash = COALESCE($4, receipt_block_hash),
           receipt_checked_at = now(), locked_by = NULL, locked_at = NULL,
           last_error = CASE WHEN last_error='CHAIN_BASIS_REORGED' THEN last_error END,
           updated_at = now()
       WHERE id = $1 AND transaction_hash = $5
         AND status IN ('SUBMITTED','SUBMITTED_UNKNOWN')
         AND (receipt_status IS NULL OR receipt_status='PENDING') ${claimPredicate(values, claim)}`,
        values,
      );
      checkClaim(result, claim);
    };
    if (promote) {
      await this.transaction(async (client) => {
        await this.lockCommandLicense(client, id);
        await update(client);
      });
    } else {
      await update(owner && 'query' in owner ? owner : this.pool);
    }
  }

  /** Ghi kết quả revert để luồng xử lý phân biệt với lỗi RPC. */
  async markReverted(id: string, receipt: ChainReceipt, owner?: PoolClient | ChainCommandClaim): Promise<void> {
    const claim = owner && 'claimedAt' in owner ? owner : undefined;
    const client = owner && 'query' in owner ? owner : this.pool;
    const values: unknown[] = [id, receipt.blockNumber ?? null, receipt.blockHash ?? null, receipt.transactionHash];
    const result = await client.query(
      `UPDATE chain_commands
       SET status = 'DEAD_LETTER', receipt_status = 'REVERTED',
           receipt_block_number = $2, receipt_block_hash = $3,
           receipt_checked_at = now(), last_error = 'CHAIN_TRANSACTION_REVERTED',
           locked_by = NULL, locked_at = NULL, updated_at = now()
       WHERE id = $1 AND transaction_hash = $4
         AND status IN ('SUBMITTED','SUBMITTED_UNKNOWN')
         AND (receipt_status IS NULL OR receipt_status='PENDING') ${claimPredicate(values, claim)}`,
      values,
    );
    checkClaim(result, claim);
  }

  /** Chọn backoff hoặc dead letter tùy loại lỗi và số lần thử. */
  async markFailure(
    id: string,
    attemptCount: number,
    message: string,
    claim?: ChainCommandClaim,
    rpcRetryDelaySeconds?: number,
  ): Promise<void> {
    // Lỗi RPC dùng khoảng chờ riêng để sự cố hạ tầng không đẩy lệnh hợp lệ vào dead letter.
    const rpcRetry = rpcRetryDelaySeconds !== undefined;
    const terminal = !rpcRetry && attemptCount >= 5;
    const status = terminal ? 'DEAD_LETTER' : 'RETRYABLE_FAILED';
    const delay = terminal ? null : rpcRetryDelaySeconds ?? Math.min(300, 2 ** attemptCount);
    const reason = message.slice(0, 500);
    await this.transaction(async (client) => {
      const values: unknown[] = [id, status, reason, delay, rpcRetry];
      // The failure trigger releases any unsigned reservation in this update.
      const result = await client.query(
        `UPDATE chain_commands SET status = $2::varchar, last_error = $3,
           next_attempt_at = CASE WHEN $4::int IS NOT NULL THEN now() + make_interval(secs => $4::int) END,
           attempt_count = CASE WHEN $5::boolean THEN GREATEST(0, attempt_count - 1) ELSE attempt_count END,
           locked_by = NULL, locked_at = NULL, updated_at = now()
         WHERE id = $1 AND status IN ('PENDING','RETRYABLE_FAILED') ${claimPredicate(values, claim)}`,
        values,
      );
      checkClaim(result, claim);
    });
  }

  /** Trả lease để lệnh chưa rõ kết quả được kiểm tra ở vòng sau. */
  async releaseUnknown(id: string, claim?: ChainCommandClaim): Promise<void> {
    return this.releaseReceiptClaim(id, 'SUBMITTED_UNKNOWN', claim);
  }

  /** Trả lease để lệnh đã gửi được đối soát ở vòng sau. */
  async releaseSubmitted(id: string, claim?: ChainCommandClaim): Promise<void> {
    return this.releaseReceiptClaim(id, 'SUBMITTED', claim);
  }

  private async releaseReceiptClaim(id: string, status: 'SUBMITTED' | 'SUBMITTED_UNKNOWN', claim?: ChainCommandClaim) {
    const values: unknown[] = [id, status];
    const result = await this.pool.query(
      `UPDATE chain_commands SET locked_by = NULL, locked_at = NULL,
         receipt_checked_at = CASE WHEN receipt_status='SUCCESS' THEN receipt_checked_at ELSE now() END,
         updated_at = now()
       WHERE id = $1 AND status = $2
         ${claimPredicate(values, claim)}`,
      values,
    );
    checkClaim(result, claim);
  }

  private async claimStatus(
    workerId: string,
    status: 'SUBMITTED' | 'SUBMITTED_UNKNOWN',
    freshOnly = false,
  ): Promise<ChainCommandRecord | null> {
    return this.transaction(async (client) => {
      const values = freshOnly ? [workerId, FRESH_RECEIPT_RECHECK_MS, FRESH_SUBMISSION_WINDOW_MS] : [workerId, RECEIPT_RECHECK_MS];
      const recheckThreshold = "now() - $2 * interval '1 millisecond'";
      const freshnessFilter = freshOnly ? "AND submitted_at >= now() - $3 * interval '1 millisecond'" : '';
      // The normal branch can use ix_chain_commands_receipt_work. The separate
      // success branch uses updated_at because definitive receipt evidence is immutable.
      const candidates = (reorgedSuccess: boolean) => `SELECT id, updated_at FROM chain_commands WHERE status = '${status}'
             AND verified_historical_nonce IS NULL
             AND ${reorgedSuccess
               ? `receipt_status = 'SUCCESS' AND updated_at <= ${recheckThreshold}`
               : `receipt_status IS DISTINCT FROM 'SUCCESS'
             AND (receipt_checked_at IS NULL OR receipt_checked_at <= ${recheckThreshold})`}
             ${freshnessFilter}
             AND (locked_at IS NULL OR locked_at < now() - interval '2 minutes')
           ORDER BY updated_at, id FOR UPDATE SKIP LOCKED LIMIT 1`;
      const candidate = status === 'SUBMITTED_UNKNOWN'
        ? `WITH normal AS (${candidates(false)}), reorged AS (${candidates(true)})
           SELECT id FROM (SELECT * FROM normal UNION ALL SELECT * FROM reorged) work ORDER BY updated_at, id LIMIT 1`
        : candidates(false);
      const result = await client.query<Record<string, unknown>>(
        `WITH candidate AS (
           ${candidate}
         )
         UPDATE chain_commands c SET locked_by = $1, locked_at = now(), updated_at = now()
         FROM candidate WHERE c.id = candidate.id RETURNING c.*, c.locked_at::text AS claimed_at`,
        values,
      );
      return result.rows[0] ? mapCommand(result.rows[0]) : null;
    });
  }

  private async lockCommandLicense(client: PoolClient, id: string, noWait = false): Promise<void> {
    await client.query(
      `SELECT license.id FROM chain_commands command JOIN licenses license ON license.id=command.license_id
       WHERE command.id=$1 FOR UPDATE OF license ${noWait ? 'NOWAIT' : ''}`,
      [id],
    ).catch((error: unknown) => {
      if (noWait && postgresErrorCode(error) === '55P03') throw new ChainCommandBusyError();
      throw error;
    });
  }

  private async transaction<T>(
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
