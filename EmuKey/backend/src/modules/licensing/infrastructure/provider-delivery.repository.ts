// Lưu khóa mã hóa, snapshot bàn giao và lease worker trong PostgreSQL.
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { withTransaction } from '../../../platform/database/with-transaction.js';
import { cursorTimestampKey, paginate, type Pagination } from '../../../platform/http/cursor-pagination.js';
import type { ProviderLicenseMessage } from '../domain/provider-delivery-policy.js';
import { timestampCursorKey } from '../licensing-pagination.js';
import type { EncryptedLicenseSecret } from './license-secret-codec.js';
import type { ProviderIntegrationRow } from './provider-integration.repository.js';

const DELIVERY_COLUMNS = `id,license_id AS "licenseId",revision::float8,
  status,attempt_count AS "attemptCount",last_error_code AS "lastErrorCode",
  accepted_at AS "acceptedAt",created_at AS "createdAt"`;

export interface ProviderDeliveryRow {
  id: string;
  license_id: string;
  provider_user_id: string;
  integration_id: string;
  config_version: number;
  revision: string;
  key_version: number;
  snapshot: Omit<ProviderLicenseMessage, 'licenseKey'>;
  attempt_count: number;
  lease_token: string;
}
interface KeyMaterialRow {
  command_id: string;
  commitment: Buffer;
  ciphertext: string;
  iv: string;
  auth_tag: string;
  encryption_key_id: string;
}
interface CustomerHandoffBasis {
  provider_user_id: string;
  status: string;
  expires_at: Date;
  activation_key_trust_status: string;
  provider_revision: string;
  activation_key_version: number;
  fulfillment_mode: string;
  delivery_status: string | null;
  accepted_at: Date | null;
  accepted_revision: string | null;
}

/** Quản lý trạng thái giao khóa theo revision license và phiên bản cấu hình. */
export class ProviderDeliveryRepository {
  constructor(private readonly pool: Pool) {}

  /** Đọc dữ liệu khóa của các license do nhà cung cấp quản lý. */
  async managedKeys(providerId: string, licenseIds: string[]) {
    const result = await this.pool.query<{ licenseId: string; keyVersion: number }>(
      `SELECT l.id AS "licenseId", l.activation_key_version AS "keyVersion"
       FROM licenses l WHERE l.provider_user_id=$1 AND l.id=ANY($2::uuid[])
       AND l.fulfillment_mode='PROVIDER_HANDOFF'
       AND EXISTS (
         SELECT 1 FROM provider_license_deliveries d WHERE d.license_id=l.id
         AND d.provider_user_id=l.provider_user_id AND d.key_version=l.activation_key_version
         AND d.accepted_at IS NOT NULL AND d.receipt_id IS NOT NULL
       )`,
      [providerId, licenseIds],
    );
    return result.rows;
  }

  /** Giữ khóa chia sẻ trên cấu hình đã xác minh khi caller cần dùng trong transaction. */
  async requireReady(client: PoolClient, providerId: string) {
    const result = await client.query<ProviderIntegrationRow>(
      `SELECT * FROM provider_integrations WHERE provider_user_id=$1
      AND status='ENABLED' AND verified_config_version=config_version FOR SHARE`,
      [providerId],
    );
    if (!result.rows[0]) throw new Error('PROVIDER_INTEGRATION_NOT_READY');
    return result.rows[0];
  }

  /** Lưu khóa mã hóa gắn với lệnh và phiên bản để dùng sau finality. */
  async storeKey(
    client: PoolClient,
    input: {
      licenseId: string;
      commandId: string;
      keyVersion: number;
      commitment: string;
    },
    secret: EncryptedLicenseSecret,
  ) {
    await client.query(
      `INSERT INTO license_key_materials
      (license_id,key_version,command_id,commitment,ciphertext,iv,auth_tag,encryption_key_id)
      VALUES ($1,$2,$3,decode($4,'hex'),$5,$6,$7,$8)`,
      [
        input.licenseId,
        input.keyVersion,
        input.commandId,
        input.commitment.slice(2),
        secret.ciphertext,
        secret.iv,
        secret.authTag,
        secret.keyId,
      ],
    );
  }

  /** Khóa license và đọc cấu hình làm cơ sở tạo snapshot giao khóa. */
  async snapshotBasis(client: PoolClient, licenseId: string): Promise<Record<string, unknown> | null> {
    const { rows: [license] } = await client.query<Record<string, unknown>>(
      // Khóa license khi tạo snapshot để revision không đổi giữa lúc đọc khóa và tạo lần giao.
      `SELECT l.*,o.plan_version_snapshot,o.plan_name_snapshot,o.entitlements_snapshot
       FROM licenses l JOIN orders o ON o.id=l.origin_order_id
       WHERE l.id=$1 AND l.fulfillment_mode='PROVIDER_HANDOFF' FOR UPDATE OF l`,
      [licenseId],
    );
    if (!license) return null;
    const { rows: [integration] } = await client.query<Pick<ProviderIntegrationRow, 'id' | 'config_version'>>(
      'SELECT id, config_version FROM provider_integrations WHERE provider_user_id=$1 FOR SHARE',
      [license.provider_user_id],
    );
    return integration
      ? { ...license, integration_id: integration.id, config_version: integration.config_version }
      : null;
  }

  /** Ghi revision bàn giao và thay thế các lần giao thuộc revision cũ. */
  async recordSnapshot(
    client: PoolClient,
    licenseId: string,
    eventType: string,
    basis: Record<string, unknown>,
    message: Omit<ProviderLicenseMessage, 'licenseKey'>,
  ) {
    await client.query(`UPDATE licenses SET provider_revision=$2 WHERE id=$1`, [
      licenseId,
      message.revision,
    ]);
    await client.query(
      `UPDATE provider_license_deliveries SET status='SUPERSEDED',
        lease_token=NULL,lease_expires_at=NULL,updated_at=now()
      WHERE license_id=$1 AND status IN ('PENDING','SENDING','RETRY_WAIT','FAILED')`,
      [licenseId],
    );
    await client.query(
      `INSERT INTO provider_license_deliveries
      (id,license_id,provider_user_id,integration_id,config_version,revision,key_version,event_type,snapshot)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        message.deliveryId,
        licenseId,
        basis.provider_user_id,
        basis.integration_id,
        basis.config_version,
        message.revision,
        message.keyVersion,
        eventType,
        JSON.stringify(message),
      ],
    );
  }

  /** Truy xuất dữ liệu khóa mã hóa cho phiên bản được yêu cầu. */
  async keyMaterial(
    licenseId: string,
    keyVersion: number,
    client: Pool | PoolClient = this.pool,
  ) {
    return (
      (
        await client.query<KeyMaterialRow>(
          `SELECT * FROM license_key_materials WHERE license_id=$1 AND key_version=$2`,
          [licenseId, keyVersion],
        )
      ).rows[0] ?? null
    );
  }

  /** Đọc chế độ hoàn tất license để chọn luồng phù hợp. */
  async mode(
    licenseId: string,
    client: Pool | PoolClient = this.pool,
  ): Promise<string | null> {
    return (
      (
        await client.query<{ fulfillment_mode: string }>(
          'SELECT fulfillment_mode FROM licenses WHERE id=$1',
          [licenseId],
        )
      ).rows[0]?.fulfillment_mode ?? null
    );
  }

  /** Đọc dữ liệu bàn giao hiện tại giới hạn theo chủ license. */
  async customerBasis(customerId: string, licenseId: string) {
    return (
      (
        await this.pool.query<CustomerHandoffBasis>(
          `SELECT l.provider_user_id,l.status,l.expires_at,l.activation_key_trust_status,l.provider_revision,
      l.activation_key_version,l.activation_commitment,l.fulfillment_mode,
      d.status AS delivery_status,d.accepted_at,d.revision AS accepted_revision
      FROM licenses l LEFT JOIN provider_license_deliveries d ON d.license_id=l.id AND d.revision=l.provider_revision
      WHERE l.id=$1 AND l.customer_user_id=$2`,
          [licenseId, customerId],
        )
      ).rows[0] ?? null
    );
  }

  /** Chốt lần giao dưới lease hợp lệ và thực hiện tác vụ liên quan trong transaction. */
  async complete(
    row: ProviderDeliveryRow,
    receiptId: string,
    notify?: (client: PoolClient) => Promise<void>,
  ): Promise<boolean> {
    return this.transaction(async (client) => {
      const result = await client.query(
        `UPDATE provider_license_deliveries SET status='DELIVERED',receipt_id=$3,accepted_at=now(),
        lease_token=NULL,lease_expires_at=NULL,last_error_code=NULL,updated_at=now()
        WHERE id=$1 AND lease_token=$2 AND status='SENDING' AND lease_expires_at>now() RETURNING id`,
        [row.id, row.lease_token, receiptId],
      );
      if (!result.rowCount) return false;
      await client.query(
        'UPDATE license_key_materials SET retired_at=coalesce(retired_at,now()) WHERE license_id=$1 AND key_version<$2',
        [row.license_id, row.key_version],
      );
      if (notify) await notify(client);
      return true;
    });
  }

  /** Tìm khách hàng nhận thông báo khi lần giao còn thuộc revision hiện tại. */
  async customerForCurrentRevision(
    client: PoolClient,
    licenseId: string,
    revision: number,
  ): Promise<string | null> {
    return (
      (
        await client.query<{ customer_user_id: string }>(
          'SELECT customer_user_id FROM licenses WHERE id=$1 AND provider_revision=$2',
          [licenseId, revision],
        )
      ).rows[0]?.customer_user_id ?? null
    );
  }

  /** Lưu lỗi lần giao và thời điểm retry nếu còn được phép. */
  async fail(row: ProviderDeliveryRow, code: string, delay: number | null) {
    await this.pool.query(
      `UPDATE provider_license_deliveries SET status=$3,last_error_code=$4,
      next_attempt_at=now()+($5::float8 * interval '1 millisecond'),lease_token=NULL,lease_expires_at=NULL,updated_at=now()
      WHERE id=$1 AND lease_token=$2 AND status='SENDING'`,
      [
        row.id,
        row.lease_token,
        delay === null ? 'FAILED' : 'RETRY_WAIT',
        code,
        delay ?? 0,
      ],
    );
  }

  /** Đưa lần giao đủ điều kiện trở lại hàng đợi với cấu hình hiện tại. */
  async retry(
    id: string,
    providerId: string | null,
    reason: string,
    actorId?: string,
  ): Promise<boolean> {
    return (
      (
        await this.pool.query(
          `UPDATE provider_license_deliveries d SET status='PENDING',attempt_count=0,next_attempt_at=now(),
      last_error_code='MANUAL_RETRY',last_retry_reason=$3,retried_by=$4,config_version=i.config_version,updated_at=now()
      FROM provider_integrations i,licenses l WHERE d.id=$1 AND ($2::uuid IS NULL OR d.provider_user_id=$2)
      AND d.integration_id=i.id AND l.id=d.license_id AND l.provider_revision=d.revision
      AND i.status='ENABLED' AND i.verified_config_version=i.config_version AND d.status IN ('FAILED','RETRY_WAIT')
      AND length($3)>=3 RETURNING d.id`,
          [id, providerId, reason, actorId ?? providerId],
        )
      ).rowCount === 1
    );
  }

  /** Chạy các thao tác repository trên cùng transaction PostgreSQL. */
  transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTransaction(this.pool, work);
  }

  /** Thu hồi lease quá hạn và xử lý lần giao lệch phiên bản tích hợp. */
  async reconcileQueue(): Promise<void> {
    await this.pool.query(
      // Đánh dấu lần giao hết ngân sách retry hoặc lệch cấu hình để worker không gửi snapshot cũ.
      `WITH exhausted_leases AS (
         SELECT id FROM provider_license_deliveries
         WHERE status='SENDING' AND lease_expires_at<=now() AND attempt_count>=8
         ORDER BY lease_expires_at,id LIMIT 100 FOR UPDATE SKIP LOCKED
       ), mismatched_config AS (
         SELECT d.id FROM provider_license_deliveries d
         JOIN provider_integrations i ON i.id=d.integration_id
         WHERE d.status IN ('PENDING','RETRY_WAIT') AND d.config_version<>i.config_version
         ORDER BY d.created_at,d.id LIMIT 100 FOR UPDATE OF d SKIP LOCKED FOR SHARE OF i SKIP LOCKED
       ), failures AS (
         SELECT id,'PROVIDER_LEASE_EXHAUSTED' AS error_code FROM exhausted_leases
         UNION ALL
         SELECT id,'PROVIDER_CONFIG_CHANGED' AS error_code FROM mismatched_config
       )
       UPDATE provider_license_deliveries d SET status='FAILED',last_error_code=failures.error_code,
         lease_token=NULL,lease_expires_at=NULL,updated_at=now()
       FROM failures WHERE d.id=failures.id`,
    );
  }

  /** Giữ lease cho một lần giao đến hạn để các worker xử lý song song. */
  async claim(): Promise<ProviderDeliveryRow | null> {
    const result = await this.pool.query<ProviderDeliveryRow>(
      // Chọn một lần giao đến hạn hoặc có lease đã hết bằng khóa bỏ qua dòng worker khác đang giữ.
      `WITH due AS (
         SELECT d.id,d.created_at FROM provider_license_deliveries d
         JOIN provider_integrations i ON i.id=d.integration_id AND i.config_version=d.config_version AND i.status='ENABLED'
         WHERE d.attempt_count<8 AND d.status IN ('PENDING','RETRY_WAIT') AND d.next_attempt_at<=now()
         ORDER BY d.created_at,d.id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
       ), expired AS (
         SELECT d.id,d.created_at FROM provider_license_deliveries d
         JOIN provider_integrations i ON i.id=d.integration_id AND i.config_version=d.config_version AND i.status='ENABLED'
         WHERE d.attempt_count<8 AND d.status='SENDING' AND d.lease_expires_at<=now()
         ORDER BY d.created_at,d.id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
       ), candidate AS (
         SELECT id,created_at FROM due
         UNION ALL
         SELECT id,created_at FROM expired
         ORDER BY created_at,id LIMIT 1
       )
       UPDATE provider_license_deliveries d SET status='SENDING',lease_token=$1,
         lease_expires_at=now()+interval '45 seconds',attempt_count=attempt_count+1,updated_at=now()
       FROM candidate WHERE d.id=candidate.id RETURNING d.*`,
      [randomUUID()],
    );
    return result.rows[0] ?? null;
  }

  /** Đọc các lần giao trong phạm vi nhà cung cấp hoặc vận hành. */
  async list(providerId?: string, status?: string, offset = 0) {
    const result = await this.pool.query<Record<string, unknown>>(
      `SELECT ${DELIVERY_COLUMNS} FROM provider_license_deliveries
      WHERE ($1::uuid IS NULL OR provider_user_id=$1) AND ($2::text IS NULL OR status=$2)
      ORDER BY created_at DESC LIMIT 50 OFFSET $3`,
      [providerId ?? null, status ?? null, offset],
    );
    return result.rows;
  }

  /** Phân trang các lần giao theo phạm vi truy cập. */
  async listPage(providerId: string | undefined, status: string | undefined, page: Pagination) {
    const { limit, cursor } = page;
    const values: unknown[] = [limit + 1];
    const conditions: string[] = [];
    if (providerId !== undefined) conditions.push(`provider_user_id=$${values.push(providerId)}`);
    if (status !== undefined) conditions.push(`status=$${values.push(status)}`);
    if (cursor) {
      const timestamp = values.push(cursorTimestampKey(cursor));
      const id = values.push(cursor.id);
      conditions.push(`(created_at,id)<($${timestamp}::timestamptz,$${id}::uuid)`);
    }
    const { rows } = await this.pool.query<Record<string, unknown> & { id: string; cursorKey: string }>(
      `SELECT ${DELIVERY_COLUMNS}, ${timestampCursorKey('created_at')} AS "cursorKey"
       FROM provider_license_deliveries
       ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
       ORDER BY created_at DESC,id DESC LIMIT $1`,
      values,
    );
    const { items, nextCursor } = paginate(rows, limit, (row) => ({ k: row.cursorKey, id: row.id }));
    return {
      items: items.map(({ id, licenseId, revision, status, attemptCount, lastErrorCode, acceptedAt, createdAt }) => ({
        id, licenseId, revision, status, attemptCount, lastErrorCode, acceptedAt, createdAt,
      })),
      nextCursor,
    };
  }
}
