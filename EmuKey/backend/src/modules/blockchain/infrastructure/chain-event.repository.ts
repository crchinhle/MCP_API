// Ghi nhận finality của event và cập nhật projection license theo lịch sử canonical.
import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import { chainRpcDeadline } from '../../../platform/blockchain/viem-rpc-transport.js';
import { errorDiagnostics } from '../../../platform/observability/error-diagnostics.js';
import type { NotificationWriter } from '../../operations/application/notification-writer.js';

export type ChainEventType =
  | 'LICENSE_ISSUED'
  | 'LICENSE_RENEWED'
  | 'LICENSE_SUSPENDED'
  | 'LICENSE_RESUMED'
  | 'LICENSE_REVOKED'
  | 'KEY_ROTATED'
  | 'ACTIVE_DEVICE_COUNT_SYNCED';

export interface ObservedChainEvent {
  blockHash: string;
  blockNumber: number;
  chainCommandId: string;
  chainId: number;
  confirmationCount: number;
  contractAddress: string;
  eventType: ChainEventType;
  licenseDeviceId?: string;
  licenseId: string;
  logIndex: number;
  network: string;
  payload: Record<string, unknown>;
  providerUserId: string;
  transactionHash: string;
}

export interface CanonicalProjectionRepairReport {
  commandRepairs: number;
  licenseIds: string[];
  licenseRepairs: number;
  licenseFailures: number;
  expiredLicenseIds: string[];
  remainingMismatches: number;
}

// Match the same confirmed command/event pointers and sequence used by the
// latest-canonical-projection constraint. Only canonical evidence can repair a license.
// Gom event đã xác nhận theo thứ tự lệnh để suy ra trạng thái, khóa và thời hạn canonical hiện tại.
const CANONICAL_PROJECTION = `
  LEFT JOIN LATERAL (
    WITH events AS MATERIALIZED (
      SELECT event.*, command.payload AS command_payload, command.license_command_sequence
      FROM chain_events event JOIN chain_commands command ON command.id=event.chain_command_id
      WHERE event.license_id=license.id AND event.license_device_id IS NULL
        AND event.event_type<>'ACTIVE_DEVICE_COUNT_SYNCED' AND event.finality_status='CONFIRMED'
        AND command.status='CONFIRMED' AND command.confirmation_chain_event_id=event.id
    )
    SELECT last_event.id, status_event.event_type AS status_type, key_event.id AS key_event_id,
           key_event.event_type AS key_type, key_event.activation_commitment, key_event.activation_key_version,
           expiry_event.expires_at,
           CASE WHEN status_event.event_type='LICENSE_SUSPENDED' THEN COALESCE(status_event.finalized_at,status_event.observed_at) END AS suspended_at,
           CASE WHEN status_event.event_type='LICENSE_REVOKED' THEN COALESCE(status_event.finalized_at,status_event.observed_at) END AS revoked_at
    FROM (SELECT id FROM events ORDER BY license_command_sequence DESC LIMIT 1) last_event
    LEFT JOIN (SELECT event_type,finalized_at,observed_at FROM events
      WHERE event_type IN ('LICENSE_ISSUED','LICENSE_SUSPENDED','LICENSE_RESUMED','LICENSE_REVOKED')
      ORDER BY license_command_sequence DESC LIMIT 1) status_event ON true
    LEFT JOIN (SELECT id,event_type,activation_commitment,activation_key_version FROM events
      WHERE event_type IN ('LICENSE_ISSUED','KEY_ROTATED') ORDER BY license_command_sequence DESC LIMIT 1) key_event ON true
    LEFT JOIN (SELECT COALESCE(payload->>'expiresAt',command_payload->>'expiresAt')::timestamptz AS expires_at
      FROM events WHERE event_type IN ('LICENSE_ISSUED','LICENSE_RENEWED')
        AND COALESCE(payload->>'expiresAt',command_payload->>'expiresAt') IS NOT NULL
      ORDER BY license_command_sequence DESC LIMIT 1) expiry_event ON true
  ) canonical ON true
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN canonical.status_type='LICENSE_SUSPENDED' THEN 'SUSPENDED'
      WHEN canonical.status_type='LICENSE_REVOKED' THEN 'REVOKED'
      WHEN canonical.status_type IN ('LICENSE_ISSUED','LICENSE_RESUMED') THEN CASE WHEN
        COALESCE(date_trunc('second', COALESCE(canonical.expires_at,license.expires_at)) <= $2::timestamptz,
          license.status='EXPIRED') THEN 'EXPIRED' ELSE 'ACTIVE' END
      ELSE 'PENDING_ONCHAIN' END AS status,
      CASE WHEN date_trunc('second',license.expires_at) IS DISTINCT FROM date_trunc('second',canonical.expires_at)
           THEN COALESCE(canonical.expires_at,license.expires_at) ELSE license.expires_at END AS expires_at,
      CASE WHEN license.activation_key_trust_status='PENDING_FINALITY'
        AND canonical.key_type='LICENSE_ISSUED' AND canonical.key_event_id=canonical.id
        AND canonical.activation_commitment=license.activation_commitment
        AND canonical.activation_key_version=license.activation_key_version
        THEN 'TRUSTED' ELSE license.activation_key_trust_status END AS trust
  ) expected`;

const PROJECTION_MISMATCH = `(
  license.status IS DISTINCT FROM expected.status OR license.expires_at IS DISTINCT FROM expected.expires_at
  OR license.last_applied_chain_event_id IS DISTINCT FROM canonical.id
  OR license.suspended_at IS DISTINCT FROM canonical.suspended_at
  OR license.revoked_at IS DISTINCT FROM canonical.revoked_at
  OR license.activation_key_trust_status IS DISTINCT FROM expected.trust
  OR (canonical.key_event_id IS NOT NULL AND (
    license.activation_key_version IS DISTINCT FROM canonical.activation_key_version OR
    license.activation_commitment IS DISTINCT FROM canonical.activation_commitment))
)`;

const commandMismatch = (commandParam: '$1' | '$3') => `EXISTS (
  SELECT 1 FROM chain_commands command
  LEFT JOIN chain_events event ON event.confirmed_chain_command_id=command.id
  WHERE command.license_id=license.id AND (${commandParam}::uuid IS NULL OR command.id=${commandParam})
    AND ((command.status='CONFIRMED' AND event.id IS NULL)
      OR (command.status<>'CONFIRMED' AND event.id IS NOT NULL))
)`;

/** Áp dụng hoặc thu hồi tác động của event trong transaction cùng dữ liệu liên quan. */
export class ChainEventRepository {
  private readonly logger = new Logger(ChainEventRepository.name);
  private projectionCursor: string | null = null;
  private expiryCursor: { id: string; expires_at: string } | null = null;
  constructor(
    private readonly pool: Pool,
    private readonly notifications?:NotificationWriter,
    private readonly handoff?: import('../../licensing/application/provider-handoff.service.js').ProviderHandoffService,
  ) {}

  private async notifyTransition(client:PoolClient,event:Record<string,unknown>,reorged:boolean) {
    if(!this.notifications||event.event_type==='ACTIVE_DEVICE_COUNT_SYNCED') return;
    const type=reorged?'LICENSE_STATUS_RECHECK':event.event_type==='LICENSE_ISSUED'?'LICENSE_CONFIRMED':String(event.event_type);
    const commandId = event.chain_command_id;
    const blockHash = event.block_hash;
    const reorgCount = Number(event.reorg_count ?? 0);
    if (typeof commandId !== 'string' || typeof blockHash !== 'string' || !Number.isSafeInteger(reorgCount)) throw new Error('INVALID_CHAIN_NOTIFICATION_BASIS');
    const owner=await client.query<{customer_user_id:string;fulfillment_mode:string}>('SELECT customer_user_id,fulfillment_mode FROM licenses WHERE id=$1',[event.license_id]);
    if(!owner.rows[0]) return;
    if (owner.rows[0].fulfillment_mode==='PROVIDER_HANDOFF' && !reorged) return;
    const title=reorged?'Bản quyền đang được xác minh lại':type==='LICENSE_CONFIRMED'?'Bản quyền đã sẵn sàng':type==='LICENSE_RENEWED'?'Gia hạn bản quyền đã hoàn tất':'Trạng thái bản quyền đã cập nhật';
    await this.notifications.enqueueInTransaction(client,{channel:'IN_APP',type,title,content:reorged?'Blockchain thay đổi. Mở bản quyền để kiểm tra trạng thái hiện tại.':'Mở bản quyền để xem trạng thái và thao tác tiếp theo.',
      userId:owner.rows[0].customer_user_id,eventKey:`chain:${commandId}:${blockHash}:${reorgCount}:${type}`,
      data:{licenseId:event.license_id,chainEventId:event.id,canonicalBlockHash:event.block_hash,reorgCount:Number(event.reorg_count??0)}});
  }

  /** Ghi event theo định danh log và xử lý lần xuất hiện lại sau reorg. */
  async ingest(
    event: ObservedChainEvent,
  ): Promise<{ created: boolean; id: string }> {
    return this.transaction(async (client) => {
      // Khóa license để hai lần ghi event không cùng cập nhật projection của nó.
      await client.query('SELECT id FROM licenses WHERE id=$1 FOR UPDATE', [event.licenseId]);
      const id = randomUUID();
      // PostgreSQL checks the proposed row before ON CONFLICT. Some historical
      // rotations have previous-key evidence in the event columns only.
      const inserted = await client.query<{ created: boolean; id: string }>(
        // Chỉ ghi log khớp lệnh và cho phép cập nhật lại định danh log đã bị reorg.
        `INSERT INTO chain_events
          (id, chain_command_id, event_type, provider_user_id, license_id,
           license_device_id, network, chain_id, contract_address,
           transaction_hash, log_index, block_number, block_hash,
           confirmation_count, activation_commitment, activation_key_version,
           previous_activation_commitment, previous_activation_key_version,
           payload, observed_at)
         SELECT $1::uuid,$2::uuid,$3::varchar,$4::uuid,$5::uuid,$6::uuid,
                $7::varchar,$8::bigint,$9::varchar,$10::varchar,$11::int,
                $12::bigint,$13::varchar,$14::int,
                CASE WHEN $3::varchar IN ('LICENSE_ISSUED','KEY_ROTATED')
                     THEN decode(replace($15::jsonb->>'activationCommitment','0x',''),'hex') END,
                CASE WHEN $3::varchar IN ('LICENSE_ISSUED','KEY_ROTATED')
                     THEN ($15::jsonb->>'keyVersion')::int END,
                CASE WHEN $3::varchar = 'KEY_ROTATED'
                     THEN COALESCE(observed.previous_activation_commitment,
                          decode(replace(command.payload->>'previousActivationCommitment','0x',''),'hex')) END,
                CASE WHEN $3::varchar = 'KEY_ROTATED'
                     THEN COALESCE(observed.previous_activation_key_version,
                          (command.payload->>'previousKeyVersion')::int) END,
                $15::jsonb,now()
         FROM chain_commands command
         LEFT JOIN chain_events observed
           ON $3::varchar = 'KEY_ROTATED'
           AND observed.event_type = $3
           AND observed.chain_command_id = command.id
           AND observed.network = $7 AND observed.chain_id = $8
           AND observed.contract_address = $9 AND observed.transaction_hash = $10
           AND observed.log_index = $11
         WHERE command.id=$2
           AND command.provider_user_id=$4
           AND command.license_id=$5
           AND command.license_device_id IS NOT DISTINCT FROM $6::uuid
           AND command.network=$7
           AND command.chain_id=$8
           AND lower(command.contract_address)=lower($9)
           AND lower(command.transaction_hash)=lower($10)
           AND command.status IN ('SUBMITTED','SUBMITTED_UNKNOWN','CONFIRMED')
           AND (command.command_type, $3::varchar) IN (
              ('ISSUE_LICENSE','LICENSE_ISSUED'),
              ('RENEW_LICENSE','LICENSE_RENEWED'),
              ('SUSPEND_LICENSE','LICENSE_SUSPENDED'),
              ('RESUME_LICENSE','LICENSE_RESUMED'),
              ('REVOKE_LICENSE','LICENSE_REVOKED'),
              ('ROTATE_KEY','KEY_ROTATED'),
              ('ACTIVATE_DEVICE','DEVICE_ACTIVATED'),
              ('REVOKE_DEVICE','DEVICE_REVOKED'),
              ('SYNC_DEVICE_COUNT','ACTIVE_DEVICE_COUNT_SYNCED')
            )
         ON CONFLICT (network, chain_id, contract_address, transaction_hash, log_index)
         DO UPDATE SET block_number=EXCLUDED.block_number,
           block_hash=EXCLUDED.block_hash,
           confirmation_count=EXCLUDED.confirmation_count,
           finality_status='PENDING', observed_at=EXCLUDED.observed_at,
           updated_at=now()
         WHERE chain_events.finality_status='REORGED'
         RETURNING id, (xmax = 0) AS created`,
        [
          id,
          event.chainCommandId,
          event.eventType,
          event.providerUserId,
          event.licenseId,
          event.licenseDeviceId ?? null,
          event.network,
          event.chainId,
          event.contractAddress,
          event.transactionHash,
          event.logIndex,
          event.blockNumber,
          event.blockHash,
          event.confirmationCount,
          JSON.stringify(event.payload),
        ],
      );
      if (inserted.rows[0]) {
        return {
          created: inserted.rows[0].created === true,
          id: inserted.rows[0].id,
        };
      }
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM chain_events WHERE network=$1 AND chain_id=$2
           AND contract_address=$3 AND transaction_hash=$4 AND log_index=$5`,
        [
          event.network,
          event.chainId,
          event.contractAddress,
          event.transactionHash,
          event.logIndex,
        ],
      );
      if (!existing.rows[0]) throw new Error('CHAIN_EVENT_COMMAND_MISMATCH');
      return { created: false, id: existing.rows[0].id };
    });
  }

  /** Chốt event canonical và áp dụng tác động lên projection. */
  async confirm(
    eventId: string,
    confirmations: number,
    canonicalBlockHash: string,
  ): Promise<boolean> {
    return this.transaction(async (client) => {
      if (!await this.lockEventLicense(client, eventId)) return false;
      const result = await client.query<Record<string, unknown>>(
        `UPDATE chain_events SET finality_status='CONFIRMED',
           confirmation_count=GREATEST(confirmation_count,$2), finalized_at=now(),
           updated_at=now()
         WHERE id=$1 AND finality_status = 'PENDING' AND block_hash=$3
         RETURNING *`,
        [eventId, confirmations, canonicalBlockHash],
      );
      const event = result.rows[0];
      if (!event) {
        const existing = await client.query(
          `UPDATE chain_events
           SET confirmation_count=GREATEST(confirmation_count,$2), updated_at=now()
           WHERE id=$1 AND finality_status='CONFIRMED' AND block_hash=$3
           RETURNING id`,
          [eventId, confirmations, canonicalBlockHash],
        );
        return existing.rows[0] !== undefined;
      }
      await client.query(
        `UPDATE chain_commands SET status='CONFIRMED',
           confirmed_at=GREATEST(statement_timestamp(), submitted_at),
           confirmation_chain_event_id=$2,
           locked_by=NULL, locked_at=NULL, updated_at=now() WHERE id=$1`,
        [event.chain_command_id, event.id],
      );
      await this.applyEvent(client, event);
      await this.handoff?.publish(client,String(event.license_id),String(event.event_type));
      // Hủy nhắc hạn cũ trong transaction vì event vừa xác nhận có thể đổi trạng thái hoặc hạn license.
      await this.notifications?.invalidateLicenseRemindersInTransaction(client, String(event.license_id));
      await this.notifyTransition(client,event,false);
      return true;
    });
  }

  /** Đánh dấu event mất hiệu lực và tính lại dữ liệu phụ thuộc. */
  async markReorged(eventId: string, observedBlockHash?: string): Promise<void> {
    await this.transaction(async (client) => {
      if (!await this.lockEventLicense(client, eventId)) return;
      const event = await client.query<Record<string, unknown>>(
        // Đánh dấu event bị reorg một lần và tăng bộ đếm dùng để nhận diện lần thay đổi.
        `UPDATE chain_events SET finality_status='REORGED',
           reorg_count=reorg_count + 1,
           reorged_at=CASE
             WHEN reorged_at IS NULL OR statement_timestamp() > reorged_at
               THEN statement_timestamp()
             ELSE reorged_at + interval '1 microsecond'
           END,
           updated_at=now()
         WHERE id=$1 AND finality_status <> 'REORGED'
           AND ($2::varchar IS NULL OR block_hash=$2) RETURNING *`,
        [eventId, observedBlockHash ?? null],
      );
      const row = event.rows[0];
      if (!row) return;
      await this.notifications?.invalidateChainEventInTransaction(client,eventId);
      await this.notifyTransition(client,row,true);
      await client.query(
        `UPDATE chain_commands SET status='SUBMITTED_UNKNOWN', confirmed_at=NULL,
           confirmation_chain_event_id=NULL, locked_by=NULL, locked_at=NULL,
           updated_at=now() WHERE id=$1`,
        [row.chain_command_id],
      );
      await client.query(
        // Cập nhật các lệnh theo sau vì chúng có thể phụ thuộc vào event vừa mất hiệu lực.
        `UPDATE chain_commands descendant
         SET status=CASE
               WHEN descendant.status IN ('SUBMITTED','SUBMITTED_UNKNOWN') THEN 'SUBMITTED_UNKNOWN'
               ELSE 'DEAD_LETTER'
             END, last_error='CHAIN_BASIS_REORGED',
             locked_by=NULL, locked_at=NULL, updated_at=now()
         WHERE descendant.license_id=$1
           AND descendant.license_command_sequence > (
             SELECT reorged.license_command_sequence
             FROM chain_commands reorged WHERE reorged.id=$2
           )
           AND descendant.status IN ('PENDING','SUBMITTED','SUBMITTED_UNKNOWN','RETRYABLE_FAILED')`,
        [row.license_id, row.chain_command_id],
      );
      if (row.event_type === 'LICENSE_ISSUED') {
        // A previously trusted ISSUE cannot return to initial PENDING_FINALITY.
        // Retain its exact key proposal and invalidate trust until reconfirmed.
        await client.query(
          `UPDATE licenses SET status='PENDING_ONCHAIN', suspended_at=NULL,
             revoked_at=NULL, last_applied_chain_event_id=NULL,
             pending_activation_commitment=NULL, pending_activation_key_version=NULL,
             pending_activation_command_id=NULL,
             activation_key_trust_status='UNTRUSTED_REORG',
             entitlement_version=entitlement_version + 1, updated_at=now()
           WHERE id=$1`,
          [row.license_id],
        );
      } else if (row.event_type === 'KEY_ROTATED') {
        await this.rebuildProjectionAfterKeyReorg(client, String(row.license_id));
      } else {
         await this.rebuildProjectionWithoutKeyReset(client, String(row.license_id));
      }
      await this.notifications?.invalidateLicenseRemindersInTransaction(client, String(row.license_id));
      await this.handoff?.publish(client,String(row.license_id),'TRUST_CHANGED');
    });
  }

  private async lockEventLicense(client: PoolClient, eventId: string): Promise<boolean> {
    const event = await client.query<{ license_id: string }>(
      'SELECT license_id FROM chain_events WHERE id=$1', [eventId],
    );
    const licenseId = event.rows[0]?.license_id;
    if (!licenseId) return false;
    const license = await client.query('SELECT id FROM licenses WHERE id=$1 FOR UPDATE', [licenseId]);
    return license.rows.length !== 0;
  }

  /** Đối chiếu projection với event canonical và sửa sai khác đủ điều kiện. */
  async reconcileCanonicalProjections(
    limit = 100,
    licenseId?: string,
    commandId?: string,
    canonicalTime?: Date,
    automatic = false,
  ): Promise<CanonicalProjectionRepairReport> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1_000) {
      throw new Error('INVALID_RECONCILIATION_LIMIT');
    }
    let nextCursor = this.projectionCursor;
    const deadline = automatic ? chainRpcDeadline.getStore() : undefined;
    const report = await this.transaction(async (client) => {
      if (deadline) {
        deadline.throwIfAborted();
        await client.query("SET LOCAL statement_timeout = '3s'");
      }
      const locked = await client.query<{ acquired: boolean }>(
        `SELECT pg_try_advisory_xact_lock(
           hashtextextended('emukey.blockchain-projection-reconcile', 0)
         ) AS acquired`,
      );
      if (locked.rows[0]?.acquired !== true) {
        return {
          commandRepairs: 0,
          licenseIds: [],
          licenseRepairs: 0,
          licenseFailures: 0,
          expiredLicenseIds: [],
          remainingMismatches: 0,
        };
      }

      const ids = automatic
        ? await this.projectionBatch(client, limit)
        : await this.operationsRepairCandidates(client, limit, licenseId, commandId, canonicalTime);
      if (automatic) nextCursor = ids.length === limit ? ids.at(-1)! : null;
      const lockedIds = await client.query<{ id: string }>(
        'SELECT id FROM licenses WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE SKIP LOCKED',
        [ids],
      );
      const candidates = await client.query<{ id: string; projection_drift: boolean; command_drift: boolean }>(
        `SELECT license.id, ${PROJECTION_MISMATCH} AS projection_drift, ${commandMismatch('$3')} AS command_drift
         FROM licenses license ${CANONICAL_PROJECTION}
         WHERE license.id=ANY($1::uuid[]) ORDER BY license.id`,
        [lockedIds.rows.map(({ id }) => id), canonicalTime ?? null, commandId ?? null],
      );
      const licenseIds: string[] = [];
      const expiredLicenseIds: string[] = [];
      let commandRepairs = 0;
      let licenseFailures = 0;
      let lastProcessed = this.projectionCursor;
      for (const { id, projection_drift, command_drift } of candidates.rows) {
        if (deadline?.aborted) {
          nextCursor = lastProcessed;
          break;
        }
        lastProcessed = id;
        if (!projection_drift && !command_drift) continue;
        await client.query('SAVEPOINT repair_license_projection');
        try {
          const repairedCommands = command_drift ? await this.repairCommands(client, id, commandId) : 0;
          const needsProjection = command_drift
            ? (await this.projectionMismatches(client, 1, id, canonicalTime)).length !== 0
            : projection_drift;
          const repair = needsProjection ? await this.rebuildProjection(client, id, canonicalTime) : undefined;
          if (repair && !repair.expiryOnly) await this.handoff?.publish(client, id, 'TRUST_CHANGED');
          // Check deferred invariants before releasing each license's savepoint.
          await client.query('SET CONSTRAINTS ALL IMMEDIATE');
          await client.query('SET CONSTRAINTS ALL DEFERRED');
          commandRepairs += repairedCommands;
          if (repair) {
            licenseIds.push(id);
            if (repair.expired) expiredLicenseIds.push(id);
          }
        } catch (error) {
          await client.query('ROLLBACK TO SAVEPOINT repair_license_projection');
          licenseFailures++;
          this.logger.warn({ event: 'blockchain.projection.license_repair_failed', licenseId: id, ...errorDiagnostics(error) });
        }
        await client.query('RELEASE SAVEPOINT repair_license_projection');
      }
      const remainingMismatches = automatic
        ? Number(licenseFailures > 0)
        : (await this.projectionMismatches(client, 1, licenseId, canonicalTime)).length;
      if (licenseFailures) {
        this.logger.warn({ event: 'blockchain.projection.repair_batch', licenseFailures, licenseRepairs: licenseIds.length });
      }

      return {
        commandRepairs,
        licenseIds,
        licenseRepairs: licenseIds.length,
        licenseFailures,
        expiredLicenseIds,
        remainingMismatches,
      };
    });
    if (automatic) this.projectionCursor = nextCursor;
    return report;
  }

  /** Suy ra license hết hạn từ thời gian canonical của mạng. */
  async deriveExpiredFromCanonicalChain(canonicalTime: Date, licenseId?: string, limit?: number): Promise<string[]> {
    if (Number.isNaN(canonicalTime.getTime())) throw new Error('INVALID_CANONICAL_CHAIN_TIME');
    let nextCursor = this.expiryCursor;
    const expired = await this.transaction(async (client) => {
      let selected: string[] | undefined;
      if (limit !== undefined) {
        const deadline = chainRpcDeadline.getStore();
        deadline?.throwIfAborted();
        await client.query("SET LOCAL statement_timeout = '3s'");
        const cursor = licenseId === undefined ? this.expiryCursor : null;
        const { rows } = await client.query<{ id: string; expires_at: string }>(
          `SELECT license.id, license.expires_at::text
           FROM licenses license
           WHERE ($1::uuid IS NULL OR license.id=$1) AND license.status='ACTIVE'
             AND license.expires_at < date_trunc('second', $2::timestamptz) + interval '1 second'
             AND ($4::timestamptz IS NULL OR (license.expires_at, license.id) > ($4::timestamptz, $5::uuid))
           ORDER BY license.expires_at, license.id LIMIT $3 FOR UPDATE OF license SKIP LOCKED`,
          [licenseId ?? null, canonicalTime, limit, cursor?.expires_at ?? null, cursor?.id ?? null],
        );
        nextCursor = rows.length === limit ? rows.at(-1)! : null;
        if (rows.length === 0) return [];
        selected = rows.map(({ id }) => id);
        deadline?.throwIfAborted();
      }
      const result = await client.query<{ id: string }>(
        // Chọn license có projection khớp lịch sử canonical và đánh dấu hết hạn theo thời gian chain.
        `WITH due AS (
           SELECT license.id FROM licenses license ${CANONICAL_PROJECTION}
           WHERE ${selected ? 'license.id=ANY($1::uuid[])' : '($1::uuid IS NULL OR license.id=$1)'}
             AND license.status='ACTIVE' AND expected.status='EXPIRED'
             AND license.expires_at < date_trunc('second', $2::timestamptz) + interval '1 second'
             AND (license.last_applied_chain_event_id,license.expires_at,license.suspended_at,license.revoked_at,
                  license.activation_key_trust_status) IS NOT DISTINCT FROM
                 (canonical.id,expected.expires_at,canonical.suspended_at,canonical.revoked_at,expected.trust)
             AND license.activation_key_version=canonical.activation_key_version
             AND license.activation_commitment=canonical.activation_commitment
           ${selected ? '' : 'FOR UPDATE OF license SKIP LOCKED'}
         )
         UPDATE licenses l
         SET status='EXPIRED', status_reason='ONCHAIN_EXPIRY', updated_at=now()
         FROM due WHERE l.id=due.id
         RETURNING l.id`,
        [selected ?? licenseId ?? null, canonicalTime],
      );
      return result.rows.map(({ id }) => id);
    });
    if (limit !== undefined && licenseId === undefined) this.expiryCursor = nextCursor;
    return expired;
  }

  private async applyEvent(
    client: PoolClient,
    event: Record<string, unknown>,
  ): Promise<void> {
    const id = String(event.id);
    const licenseId = String(event.license_id);
    const payload = event.payload as Record<string, unknown>;
    switch (event.event_type as ChainEventType) {
      case 'LICENSE_ISSUED':
        await client.query(
          `UPDATE licenses SET status='ACTIVE', last_applied_chain_event_id=$2,
             activation_key_trust_status='TRUSTED', updated_at=now()
           WHERE id=$1 AND status='PENDING_ONCHAIN'`,
          [licenseId, id],
        );
        break;
      case 'LICENSE_RENEWED':
        await client.query(
          `UPDATE licenses SET expires_at=$2,
              status=CASE WHEN status='EXPIRED' THEN 'ACTIVE' ELSE status END,
              entitlement_version=entitlement_version + 1,
              last_applied_chain_event_id=$3, updated_at=now()
           WHERE id=$1 AND status <> 'PENDING_ONCHAIN'`,
          [licenseId, payload.expiresAt, id],
        );
        break;
      case 'LICENSE_SUSPENDED':
        await client.query(
          `UPDATE licenses SET status='SUSPENDED', suspended_at=$3,
              entitlement_version=entitlement_version + 1,
             last_applied_chain_event_id=$2, updated_at=now()
           WHERE id=$1 AND status <> 'PENDING_ONCHAIN'`,
          [licenseId, id, event.finalized_at ?? event.observed_at],
        );
        break;
      case 'LICENSE_RESUMED':
        await client.query(
          `UPDATE licenses SET status='ACTIVE', suspended_at=NULL,
              entitlement_version=entitlement_version + 1,
             last_applied_chain_event_id=$2, updated_at=now()
           WHERE id=$1 AND status <> 'PENDING_ONCHAIN'`,
          [licenseId, id],
        );
        break;
      case 'LICENSE_REVOKED':
        await client.query(
          `UPDATE licenses SET status='REVOKED', revoked_at=$3,
              entitlement_version=entitlement_version + 1,
             last_applied_chain_event_id=$2, updated_at=now()
           WHERE id=$1 AND status <> 'PENDING_ONCHAIN'`,
          [licenseId, id, event.finalized_at ?? event.observed_at],
        );
        break;
      case 'KEY_ROTATED':
        await client.query(
          `UPDATE licenses SET activation_commitment=decode($2,'hex'),
              activation_key_version=$3, pending_activation_commitment=NULL,
              pending_activation_key_version=NULL, pending_activation_command_id=NULL,
              activation_key_trust_status='TRUSTED',
              entitlement_version=entitlement_version + 1,
              last_applied_chain_event_id=$4,
             updated_at=now() WHERE id=$1 AND status <> 'PENDING_ONCHAIN'`,
          [
            licenseId,
            String(payload.activationCommitment).replace(/^0x/, ''),
            payload.keyVersion,
            id,
          ],
        );
        break;
      case 'ACTIVE_DEVICE_COUNT_SYNCED': {
        const applied = await client.query(
          `UPDATE licenses SET latest_confirmed_device_count=$2,
             latest_confirmed_device_sync_version=$3,
             device_sync_status='CONFIRMED', updated_at=now()
           WHERE id=$1
             AND device_state_version >= $3
             AND (latest_confirmed_device_sync_version IS NULL OR latest_confirmed_device_sync_version < $3)
             AND (latest_requested_device_sync_version IS NULL OR $3 <= latest_requested_device_sync_version)
           RETURNING id`,
          [licenseId, payload.activeDeviceCount, payload.deviceStateVersion],
        );
        if (applied.rowCount !== 1) {
          throw new Error('STALE_DEVICE_COUNT_SYNC');
        }
        break;
      }
    }
  }

  private async rebuildProjection(
    client: PoolClient,
    licenseId: string,
    canonicalTime?: Date,
  ): Promise<{ expired: boolean; expiryOnly: boolean }> {
    const result = await client.query<{ expired: boolean; expiryOnly: boolean }>(
      // Chọn projection lệch lịch sử canonical để cập nhật trạng thái, thời hạn và độ tin cậy khóa.
      `WITH repair AS (
         SELECT license.id, canonical.id AS event_id, canonical.suspended_at, canonical.revoked_at,
                expected.status, expected.expires_at, expected.trust, license.status AS previous_status,
                (license.status='ACTIVE' AND expected.status='EXPIRED' AND
                 (license.expires_at,license.last_applied_chain_event_id,license.suspended_at,license.revoked_at,
                  license.activation_key_trust_status) IS NOT DISTINCT FROM
                 (expected.expires_at,canonical.id,canonical.suspended_at,canonical.revoked_at,expected.trust)) AS expiry_only
         FROM licenses license ${CANONICAL_PROJECTION}
         WHERE license.id=$1 AND ${PROJECTION_MISMATCH}
           AND (
             (canonical.id IS NOT NULL AND expected.status<>'PENDING_ONCHAIN'
               AND canonical.activation_commitment=license.activation_commitment
               AND canonical.activation_key_version=license.activation_key_version
               AND expected.trust<>'PENDING_FINALITY')
             OR
             -- With no confirmed event, a submitted ISSUE can only justify clearing a stale pointer.
             (canonical.id IS NULL AND license.status='PENDING_ONCHAIN'
               AND license.last_applied_chain_event_id IS NOT NULL
               AND license.suspended_at IS NULL AND license.revoked_at IS NULL
               AND EXISTS (
                 SELECT 1 FROM chain_commands issue
                 WHERE issue.license_id=license.id AND issue.order_id=license.origin_order_id
                   AND issue.command_type='ISSUE_LICENSE' AND issue.status<>'CONFIRMED'
                   AND issue.signed_transaction IS NOT NULL AND issue.transaction_hash IS NOT NULL
               ))
           )
       )
       UPDATE licenses license SET status=repair.status, expires_at=repair.expires_at,
         last_applied_chain_event_id=repair.event_id, suspended_at=repair.suspended_at, revoked_at=repair.revoked_at,
         activation_key_trust_status=repair.trust,
         status_reason=CASE WHEN repair.status='EXPIRED' THEN 'ONCHAIN_EXPIRY'
                            WHEN license.status='EXPIRED' THEN NULL ELSE license.status_reason END,
         entitlement_version=license.entitlement_version + CASE WHEN repair.expiry_only THEN 0 ELSE 1 END,
         updated_at=now()
       FROM repair WHERE license.id=repair.id
       RETURNING repair.status='EXPIRED' AND repair.previous_status<>'EXPIRED' AS expired, repair.expiry_only AS "expiryOnly"`,
      [licenseId, canonicalTime ?? null],
    );
    const row = result.rows[0];
    if (!row) throw new Error('CHAIN_PROJECTION_REPAIR_EVIDENCE_REQUIRED');
    return row;
  }

  private async rebuildProjectionAfterKeyReorg(
    client: PoolClient,
    licenseId: string,
  ): Promise<void> {
    const events = await client.query<Record<string, unknown>>(
      `SELECT id, license_id, event_type, payload, finalized_at, observed_at
       FROM chain_events WHERE license_id=$1 AND finality_status='CONFIRMED'
       ORDER BY block_number, log_index, id`,
      [licenseId],
    );
      await client.query(
        // Đưa license về chờ xác nhận khi event cấp license chưa còn cơ sở canonical hợp lệ.
        `UPDATE licenses l SET status='PENDING_ONCHAIN', suspended_at=NULL,
          revoked_at=NULL, last_applied_chain_event_id=NULL,
          pending_activation_commitment=NULL, pending_activation_key_version=NULL,
          pending_activation_command_id=NULL,
           activation_key_trust_status='PENDING_FINALITY', entitlement_version=GREATEST(entitlement_version, 1),

         expires_at=CASE
           WHEN date_trunc('second', (issue.payload->>'expiresAt')::timestamptz)=date_trunc('second', l.expires_at)
             THEN l.expires_at
           ELSE COALESCE((issue.payload->>'expiresAt')::timestamptz, l.expires_at) END,
         activation_commitment=COALESCE(
           decode(replace(issue.payload->>'activationCommitment','0x',''), 'hex'),
           l.activation_commitment
         ),
         activation_key_version=COALESCE((issue.payload->>'keyVersion')::int, l.activation_key_version),
         updated_at=now()
       FROM chain_commands issue
       WHERE l.id=$1 AND issue.license_id=l.id
         AND issue.command_type='ISSUE_LICENSE'`,
      [licenseId],
    );

    for (const event of events.rows) await this.applyEvent(client, event);
    await client.query(
      `UPDATE licenses
       SET status='EXPIRED', status_reason='ONCHAIN_EXPIRY', updated_at=now()
       WHERE id=$1 AND status='ACTIVE' AND expires_at <= now()
         AND last_applied_chain_event_id IS NOT NULL`,
      [licenseId],
    );
  }

  private async rebuildProjectionWithoutKeyReset(
    client: PoolClient,
    licenseId: string,
  ): Promise<void> {
    await client.query(
      // Tra các mốc vòng đời và hạn từ lịch sử còn hiệu lực sau reorg.
      `WITH status_event AS (
         SELECT event_type, finalized_at, observed_at
         FROM chain_events
         WHERE license_id=$1 AND finality_status='CONFIRMED'
           AND event_type IN ('LICENSE_ISSUED','LICENSE_SUSPENDED','LICENSE_RESUMED','LICENSE_REVOKED')
         ORDER BY block_number DESC, log_index DESC, id DESC LIMIT 1
       ), issue_event AS (
         SELECT payload->>'expiresAt' AS expires_at
         FROM chain_events
         WHERE license_id=$1 AND finality_status='CONFIRMED' AND event_type='LICENSE_ISSUED'
         ORDER BY block_number DESC, log_index DESC, id DESC LIMIT 1
       ), renewal_event AS (
         SELECT payload->>'expiresAt' AS expires_at
         FROM chain_events
         WHERE license_id=$1 AND finality_status='CONFIRMED' AND event_type='LICENSE_RENEWED'
         ORDER BY block_number DESC, log_index DESC, id DESC LIMIT 1
       ), last_event AS (
         SELECT id FROM chain_events
         WHERE license_id=$1 AND finality_status='CONFIRMED'
            AND event_type <> 'ACTIVE_DEVICE_COUNT_SYNCED'
         ORDER BY block_number DESC, log_index DESC, id DESC LIMIT 1
       )
       UPDATE licenses license SET
         status=CASE status_event.event_type
           WHEN 'LICENSE_SUSPENDED' THEN 'SUSPENDED'
           WHEN 'LICENSE_REVOKED' THEN 'REVOKED'
           WHEN 'LICENSE_ISSUED' THEN CASE WHEN COALESCE(renewal_event.expires_at::timestamptz, issue_event.expires_at::timestamptz, license.expires_at)<=statement_timestamp() THEN 'EXPIRED' ELSE 'ACTIVE' END
           WHEN 'LICENSE_RESUMED' THEN CASE WHEN COALESCE(renewal_event.expires_at::timestamptz, issue_event.expires_at::timestamptz, license.expires_at)<=statement_timestamp() THEN 'EXPIRED' ELSE 'ACTIVE' END
           ELSE 'PENDING_ONCHAIN'
         END,
         expires_at=CASE
           WHEN date_trunc('second', COALESCE(renewal_event.expires_at::timestamptz, issue_event.expires_at::timestamptz, license.expires_at))=date_trunc('second', license.expires_at)
             THEN license.expires_at
           ELSE COALESCE(renewal_event.expires_at::timestamptz, issue_event.expires_at::timestamptz, license.expires_at) END,
         suspended_at=CASE WHEN status_event.event_type='LICENSE_SUSPENDED'
           THEN COALESCE(status_event.finalized_at, status_event.observed_at) ELSE NULL END,
         revoked_at=CASE WHEN status_event.event_type='LICENSE_REVOKED'
           THEN COALESCE(status_event.finalized_at, status_event.observed_at) ELSE NULL END,
         last_applied_chain_event_id=last_event.id,
         entitlement_version=license.entitlement_version + 1,
         updated_at=now()
        FROM status_event, last_event
        LEFT JOIN renewal_event ON TRUE
        LEFT JOIN issue_event ON TRUE
        WHERE license.id=$1
          AND last_event.id IS NOT NULL`,
      [licenseId],
    );

  }

  private async projectionMismatches(
    client: PoolClient,
    limit: number,
    licenseId?: string,
    canonicalTime?: Date,
  ): Promise<Array<{ id: string }>> {
    const result = await client.query<{ id: string }>(
      `SELECT license.id FROM licenses license ${CANONICAL_PROJECTION}
       WHERE ($1::uuid IS NULL OR license.id=$1) AND ${PROJECTION_MISMATCH}
       ORDER BY license.updated_at, license.id LIMIT $3`,
      [licenseId ?? null, canonicalTime ?? null, limit],
    );
    return result.rows;
  }

  private async projectionBatch(client: PoolClient, limit: number): Promise<string[]> {
    const { rows } = await client.query<{ id: string }>(
      this.projectionCursor === null
        ? 'SELECT id FROM licenses ORDER BY id LIMIT $1'
        : 'SELECT id FROM licenses WHERE id > $2 ORDER BY id LIMIT $1',
      this.projectionCursor === null ? [limit] : [limit, this.projectionCursor],
    );
    return rows.map(({ id }) => id);
  }

  private async operationsRepairCandidates(
    client: PoolClient, limit: number, licenseId?: string, commandId?: string, canonicalTime?: Date,
  ): Promise<string[]> {
    if (licenseId !== undefined) return [licenseId];
    const mismatches = await this.projectionMismatches(client, limit, licenseId, canonicalTime);
    const { rows } = await client.query<{ id: string }>(
      `SELECT license.id FROM licenses license WHERE ${commandMismatch('$1')}`,
      [commandId ?? null],
    );
    return [...new Set([...mismatches, ...rows].map(({ id }) => id))];
  }

  private async repairCommands(client: PoolClient, licenseId: string, commandId?: string): Promise<number> {
    const values = [licenseId, commandId ?? null];
    const confirmed = await client.query(
      `UPDATE chain_commands command
       SET status='CONFIRMED',
           confirmed_at=GREATEST(COALESCE(command.confirmed_at, event.finalized_at), command.submitted_at),
           confirmation_chain_event_id=event.id,
           locked_by=NULL, locked_at=NULL, last_error=NULL, updated_at=now()
       FROM chain_events event
       WHERE command.license_id=$1 AND ($2::uuid IS NULL OR command.id=$2)
         AND command.status<>'CONFIRMED' AND event.confirmed_chain_command_id=command.id`,
      values,
    );
    const orphaned = await client.query(
      `UPDATE chain_commands command
       SET status='SUBMITTED_UNKNOWN', confirmed_at=NULL, confirmation_chain_event_id=NULL,
           locked_by=NULL, locked_at=NULL, last_error='Confirmed projection has no canonical event', updated_at=now()
       WHERE command.license_id=$1 AND ($2::uuid IS NULL OR command.id=$2) AND command.status='CONFIRMED'
         AND NOT EXISTS (SELECT 1 FROM chain_events event WHERE event.confirmed_chain_command_id=command.id)`,
      values,
    );
    return (confirmed.rowCount ?? 0) + (orphaned.rowCount ?? 0);
  }

  private async transaction<T>(
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const value = await work(client);
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
