// Lưu thao tác thiết bị và lệnh vòng đời license trong PostgreSQL.
import { randomUUID } from 'node:crypto';

import { keccak256, stringToHex, type Hex } from 'viem';
import { Pool, type PoolClient } from 'pg';
import { canonicalizeEntitlements } from '../../../platform/crypto/license-crypto.js';
import { withTransaction } from '../../../platform/database/with-transaction.js';
import { paginate, type Pagination } from '../../../platform/http/cursor-pagination.js';
import { lifecycleCursorKeys, timestampCursorKey } from '../licensing-pagination.js';
import { LICENSE_LIFECYCLE_COMMANDS, type LicenseLifecycleCommand, type LicenseLifecycleHistoryItem } from '../licensing.types.js';

export interface LicenseCommandConfig {
  chainId: number;
  contractAddress: string;
  network: string;
}

export interface LicenseCommandResult {
  commandId: string;
  deviceId: string | null;
  licenseId: string;
  status: string;
  reused?: boolean;
}

export interface DeviceMutationResult {
  commandId: string | null;
  deviceId: string;
  licenseId: string;
  status: string;
  reused?: boolean;
}

export interface LicenseSecurityRecord {
  activationCommitment: Hex;
  activationKeyVersion: number;
  customerUserId: string;
  expiresAt: Date;
  id: string;
  maxActiveDevices: number;
  providerUserId: string;
  status: string;
}

function hashPayload(payload: Record<string, unknown>): Hex {
  return keccak256(stringToHex(canonicalizeEntitlements(payload)));
}

function mapCommand(row: Record<string, unknown>): LicenseCommandResult {
  return {
    commandId: String(row.id),
    deviceId: typeof row.license_device_id === 'string' ? row.license_device_id : null,
    licenseId: String(row.license_id),
    status: String(row.status),
  };
}

/** Khóa dữ liệu license khi ghi thay đổi phụ thuộc trạng thái và thứ tự lệnh. */
export class LicensingRepository {
  constructor(
    private readonly pool: Pool,
    private readonly handoff?: import('../application/provider-handoff.service.js').ProviderHandoffService,
  ) {}

  /** Cập nhật trường mô tả của thiết bị trong phạm vi chủ sở hữu. */
  async updateDeviceMetadata(customerId:string,licenseId:string,deviceId:string,input:{displayName?:string;platform?:string}) {
    const result=await this.pool.query<Record<string,unknown>>(`UPDATE license_devices d
      SET display_name=CASE WHEN $4::text IS NULL THEN display_name ELSE NULLIF(btrim($4),'') END,
          platform=coalesce($5,platform)
      FROM licenses l WHERE l.id=d.license_id AND l.customer_user_id=$1 AND l.id=$2 AND d.id=$3
      RETURNING d.*`,[customerId,licenseId,deviceId,input.displayName ?? null,input.platform ?? null]);
    const row=result.rows[0];
    return row?{id:row.id,deviceRef:row.device_ref,status:row.status,bindingGeneration:Number(row.binding_generation),
      activatedAt:row.activated_at,revokedAt:row.revoked_at,displayName:row.display_name,platform:row.platform}:null;
  }

  /** Đọc trạng thái và tiến độ lệnh theo phạm vi người gọi. */
  async commandStatus(actorUserId: string, commandId: string) {
    const result = await this.pool.query<Record<string, unknown>>(
      `SELECT command.id, command.command_type, command.license_id,
              command.license_device_id, command.status, command.transaction_hash,
              command.confirmed_at
       FROM chain_commands command
       JOIN licenses license ON license.id=command.license_id
       WHERE command.id=$1 AND (license.customer_user_id=$2 OR license.provider_user_id=$2)`,
      [commandId, actorUserId],
    );
    const row = result.rows[0];
    return row ? {
      commandId: String(row.id),
      commandType: String(row.command_type),
      confirmedAt: row.confirmed_at instanceof Date ? row.confirmed_at.toISOString() : null,
      deviceId: typeof row.license_device_id === 'string' ? row.license_device_id : null,
      licenseId: String(row.license_id),
      status: String(row.status),
      transactionHash: typeof row.transaction_hash === 'string' ? row.transaction_hash : null,
    } : null;
  }

  /** Truy vấn lịch sử vòng đời đã phân trang. */
  async lifecycleHistory(
    licenseId: string,
    actorUserId: string,
    role: 'PROVIDER_ADMIN' | 'CUSTOMER',
    page: Pagination,
  ): Promise<{ items: LicenseLifecycleHistoryItem[]; nextCursor: string | null } | null> {
    type HistoryRow = Omit<LicenseLifecycleHistoryItem, 'requestedAt' | 'confirmedAt'> & {
      requestedAt: Date;
      confirmedAt: Date | null;
      cursorKey: string;
    };
    const { cursor, limit } = page;
    const { rows } = await this.pool.query<HistoryRow | { commandId: null }>(
      // Ghép lệnh với license và giới hạn quyền đọc trước khi phân trang lịch sử vòng đời.
      `SELECT command.id AS "commandId", command.command_type AS action,
              command.payload->>'reason' AS reason,
              command.payload->>'actorUserId' AS "actorUserId", actor.display_name AS "actorName",
              command.created_at AS "requestedAt", command.status,
              command.confirmed_at AS "confirmedAt", command.transaction_hash AS "transactionHash",
              ${timestampCursorKey('command.created_at')} || '/' || command.license_command_sequence::text AS "cursorKey"
       FROM licenses license
       LEFT JOIN LATERAL (
         SELECT id, command_type, payload, created_at, status, confirmed_at, transaction_hash,
                license_command_sequence, provider_user_id
         FROM chain_commands command
         WHERE command.license_id=license.id AND command.command_type=ANY($4::text[])
         ${cursor ? 'AND (created_at,license_command_sequence,id)<($6::timestamptz,$7::bigint,$8::uuid)' : ''}
         ORDER BY created_at DESC, license_command_sequence DESC, id DESC LIMIT $5
       ) command ON true
       LEFT JOIN users actor ON actor.id=command.provider_user_id
         AND actor.id::text=command.payload->>'actorUserId'
       WHERE license.id=$1 AND (
         ($3='PROVIDER_ADMIN' AND license.provider_user_id=$2) OR
         ($3='CUSTOMER' AND license.customer_user_id=$2)
       )
       ORDER BY command.created_at DESC, command.license_command_sequence DESC, command.id DESC`,
      [licenseId, actorUserId, role, LICENSE_LIFECYCLE_COMMANDS, limit + 1,
        ...(cursor ? [...lifecycleCursorKeys(cursor), cursor.id] : [])],
    );
    if (rows.length === 0) return null;
    const history = rows.filter((row): row is HistoryRow => row.commandId !== null);
    const { items, nextCursor } = paginate(history, limit, (row) => ({ k: row.cursorKey, id: row.commandId }));
    return {
      items: items.map(({ action, actorName, actorUserId, commandId, confirmedAt, reason, requestedAt, status, transactionHash }) => ({
        action, actorName, actorUserId, commandId, reason, status, transactionHash,
        requestedAt: requestedAt.toISOString(),
        confirmedAt: confirmedAt?.toISOString() ?? null,
      })),
      nextCursor,
    };
  }

  /** Đọc dữ liệu bảo mật làm cơ sở kiểm tra thao tác license. */
  async findSecurity(
    licenseId: string,
    actorUserId?: string,
  ): Promise<LicenseSecurityRecord | null> {
    const result = await this.pool.query<Record<string, unknown>>(
      `SELECT id, provider_user_id, customer_user_id, status, expires_at,
              max_active_devices, activation_commitment, activation_key_version
       FROM licenses
       WHERE id=$1 AND ($2::uuid IS NULL OR customer_user_id=$2 OR provider_user_id=$2)`,
      [licenseId, actorUserId ?? null],
    );
    const row = result.rows[0];
    if (!row || !Buffer.isBuffer(row.activation_commitment)) return null;
    return {
      activationCommitment: `0x${row.activation_commitment.toString('hex')}`,
      activationKeyVersion: Number(row.activation_key_version),
      customerUserId: String(row.customer_user_id),
      expiresAt: new Date(String(row.expires_at)),
      id: String(row.id),
      maxActiveDevices: Number(row.max_active_devices),
      providerUserId: String(row.provider_user_id),
      status: String(row.status),
    };
  }

  /** Tìm license tương ứng với dữ liệu dùng trong luồng kích hoạt. */
  async findActivationLicense(activationCommitment: Hex): Promise<LicenseSecurityRecord | null> {
    const result = await this.pool.query<Record<string, unknown>>(
      `SELECT id, provider_user_id, customer_user_id, status, expires_at,
              max_active_devices, activation_commitment, activation_key_version
       FROM licenses
       WHERE activation_commitment=$1`,
      [Buffer.from(activationCommitment.slice(2), 'hex')],
    );
    const row = result.rows[0];
    if (!row || !Buffer.isBuffer(row.activation_commitment)) return null;
    return {
      activationCommitment: `0x${row.activation_commitment.toString('hex')}`,
      activationKeyVersion: Number(row.activation_key_version),
      customerUserId: String(row.customer_user_id),
      expiresAt: new Date(String(row.expires_at)),
      id: String(row.id),
      maxActiveDevices: Number(row.max_active_devices),
      providerUserId: String(row.provider_user_id),
      status: String(row.status),
    };
  }

  /** Tìm thiết bị theo tham chiếu trong một license. */
  async findDevice(
    licenseId: string,
    deviceRef: string,
  ): Promise<{ id: string; status: string; devicePublicKey: string; bindingGeneration: number } | null> {
    const result = await this.pool.query<Record<string, unknown>>(
       `SELECT id, status, device_signer_address, binding_generation, activated_at, revoked_at
        FROM license_devices WHERE license_id=$1 AND device_ref=$2`,
      [licenseId, deviceRef],
    );
    const row = result.rows[0];
    return row
      ? { id: String(row.id), status: String(row.status), devicePublicKey: String(row.device_signer_address), bindingGeneration: Number(row.binding_generation) }
      : null;
  }

  /** Tìm thiết bị theo ID trong phạm vi license được chỉ định. */
  async findDeviceById(licenseId: string, deviceId: string) {
    const result = await this.pool.query<Record<string, unknown>>(
       `SELECT id, device_ref, status, device_signer_address, binding_generation,
               activated_at, revoked_at
        FROM license_devices
        WHERE license_id=$1 AND id=$2`,
      [licenseId, deviceId],
    );
    const row = result.rows[0];
    return row
       ? { id: String(row.id), deviceRef: String(row.device_ref), status: String(row.status), devicePublicKey: String(row.device_signer_address), bindingGeneration: Number(row.binding_generation), activatedAt: row.activated_at, revokedAt: row.revoked_at }
       : null;
  }

  /** Khóa license và thiết bị khi kiểm tra số chỗ và tạo lệnh liên kết. */
  async createDeviceCommand(
    actorUserId: string | null,
    licenseId: string,
    deviceRef: string,
    devicePublicKey: string,
    deviceId: string,
    expectedBindingGeneration: number,
    config: LicenseCommandConfig,
    verifiedKey?: { commitment: Hex; keyVersion: number },
  ): Promise<DeviceMutationResult> {
    // Giữ khóa license khi kiểm tra thiết bị và số chỗ để hai kích hoạt không cùng dùng chỗ cuối.
    return this.transaction(async (client) => {
      const license = await this.lockLicense(client, licenseId);
      if (actorUserId) this.requireCustomer(license, actorUserId);
      if (verifiedKey && (
        verifiedKey.commitment !== license.activationCommitment ||
        verifiedKey.keyVersion !== license.activationKeyVersion
      )) throw new Error('INVALID_KEY_VERSION');
      this.requireUsableLicense(license);

      const currentDevice = await client.query<Record<string, unknown>>(
        `SELECT id, status, binding_generation FROM license_devices WHERE license_id=$1 AND device_ref=$2 FOR UPDATE`,
        [licenseId, deviceRef],
      );
      const currentStatus = currentDevice.rows[0]?.status;
      if (currentStatus === 'ACTIVE') {
        // Idempotent replay: the device row is already ACTIVE, so no aggregate
        // changed and no SYNC_DEVICE_COUNT command was created. Reporting a
        // chain command id here would be a lie, so the command id stays null.
        const existingDeviceId = String(currentDevice.rows[0]?.id);
        return {
          commandId: null,
          deviceId: existingDeviceId,
          licenseId,
          status: 'ACTIVE',
          reused: true,
        };
      }
      const nextBindingGeneration = currentDevice.rows[0]
        ? Number(currentDevice.rows[0].binding_generation) + 1
        : 1;
      if (nextBindingGeneration !== expectedBindingGeneration) throw new Error('STALE_DEVICE_GENERATION');

      const activeDevices = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM license_devices
         WHERE license_id=$1 AND status='ACTIVE'`,
        [licenseId],
      );
      const activeCount = Number(activeDevices.rows[0]?.count ?? 0);
      if (activeCount >= license.maxActiveDevices) throw new Error('DEVICE_QUOTA_EXCEEDED');

      const existingDeviceId = currentDevice.rows[0]?.id;
      const storedDeviceId = typeof existingDeviceId === 'string' ? existingDeviceId : deviceId;
      if (!currentDevice.rows[0]) {
        await client.query(
          `INSERT INTO license_devices (id, license_id, device_ref, device_signer_address, status, binding_generation, activated_at)
           VALUES ($1, $2, $3, $4, 'ACTIVE', $5, now())`,
          [storedDeviceId, licenseId, deviceRef, devicePublicKey.toLowerCase(), expectedBindingGeneration],
        );
      } else {
        await client.query(
          `UPDATE license_devices SET status='ACTIVE', device_signer_address=$3,
             binding_generation=$4, activated_at=now(), revoked_at=NULL, updated_at=now()
           WHERE id=$1 AND license_id=$2`,
          [storedDeviceId, licenseId, devicePublicKey.toLowerCase(), expectedBindingGeneration],
        );
      }
      const activeDeviceCount = activeCount + 1;
      const stateVersion = await this.bumpDeviceState(client, licenseId, activeDeviceCount);
      const commandId = randomUUID();
      const payload = {
        activeDeviceCount,
        commandId,
        deviceStateVersion: stateVersion,
        licenseId,
        protocolVersion: 2,
      };
      const command = await this.insertCommand(client, commandId, 'SYNC_DEVICE_COUNT', license, null, payload, config);
      return { commandId: command.commandId, deviceId: storedDeviceId, licenseId, status: command.status };
    });
  }

  /** Khóa trạng thái thiết bị khi tạo lệnh thu hồi. */
  async createDeviceRevokeCommand(
    actorUserId: string,
    licenseId: string,
    deviceRef: string,
    deviceId: string,
    expectedBindingGeneration: number,
    config: LicenseCommandConfig,
  ): Promise<DeviceMutationResult> {
    return this.transaction(async (client) => {
      const license = await this.lockLicense(client, licenseId);
      this.requireCustomer(license, actorUserId);
      const device = await client.query<Record<string, unknown>>(
        `SELECT id, status, binding_generation FROM license_devices WHERE license_id=$1 AND device_ref=$2 FOR UPDATE`,
        [licenseId, deviceRef],
      );
      const row = device.rows[0];
      if (!row) throw new Error('DEVICE_NOT_FOUND');
      if (String(row.status) === 'REVOKED') {
        return { commandId: null, deviceId: String(row.id), licenseId, status: 'REVOKED', reused: true };
      }
      if (String(row.status) !== 'ACTIVE') throw new Error('DEVICE_NOT_ACTIVE');
      if (Number(row.binding_generation) !== expectedBindingGeneration) throw new Error('STALE_DEVICE_GENERATION');
      await client.query(
        `UPDATE license_devices SET status='REVOKED', revoked_at=now(), updated_at=now() WHERE id=$1 AND license_id=$2`,
        [String(row.id), licenseId],
      );
      const activeCount = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM license_devices WHERE license_id=$1 AND status='ACTIVE'`,
        [licenseId],
      );
      const activeDeviceCount = Number(activeCount.rows[0]?.count ?? 0);
      const stateVersion = await this.bumpDeviceState(client, licenseId, activeDeviceCount);
      const commandId = randomUUID();
      const payload = {
        activeDeviceCount,
        commandId,
        deviceStateVersion: stateVersion,
        licenseId,
        protocolVersion: 2,
      };
      const command = await this.insertCommand(client, commandId, 'SYNC_DEVICE_COUNT', license, null, payload, config);
      return { commandId: command.commandId, deviceId: String(row.id), licenseId, status: command.status };
    });
  }

  /** Tạo lệnh xoay khóa trên cơ sở phiên bản và trạng thái hiện tại. */
  async createRotationCommand(
    actorUserId: string,
    licenseId: string,
    commitment: Hex,
    nextVersion: number,
    config: LicenseCommandConfig,
    secret?: string,
  ): Promise<LicenseCommandResult> {
    return this.transaction(async (client) => {
      const license = await this.lockLicense(client, licenseId);
      this.requireCustomer(license, actorUserId);
      this.requireUsableLicense(license);
      if (!/^0x[0-9a-fA-F]{64}$/.test(commitment)) throw new Error('INVALID_ACTIVATION_COMMITMENT');
      if (nextVersion !== license.activationKeyVersion + 1) throw new Error('INVALID_KEY_VERSION');
      const existing = await client.query<Record<string, unknown>>(
        `SELECT id, status, license_device_id, license_id FROM chain_commands
         WHERE license_id=$1 AND command_type='ROTATE_KEY'
           AND status IN ('PENDING','SUBMITTED','SUBMITTED_UNKNOWN','RETRYABLE_FAILED')
         ORDER BY created_at DESC LIMIT 1`,
        [licenseId],
      );
      if (existing.rows[0]) return { ...mapCommand(existing.rows[0]), reused: true };
      const commandId = randomUUID();
      const payload = {
        activationCommitment: commitment,
        commandId,
        keyVersion: nextVersion,
        licenseId,
        previousActivationCommitment: license.activationCommitment,
        previousKeyVersion: license.activationKeyVersion,
        protocolVersion: 1,
      };
      const command = await this.insertCommand(client, commandId, 'ROTATE_KEY', license, null, payload, config);
      await client.query(
        `UPDATE licenses SET pending_activation_commitment=decode($2,'hex'),
           pending_activation_key_version=$3, pending_activation_command_id=$4,
           updated_at=now() WHERE id=$1`,
        [licenseId, commitment.slice(2), nextVersion, commandId],
      );
      if (this.handoff && await this.handoff.deliveries.mode(licenseId,client)==='PROVIDER_HANDOFF') {
        if (!secret) throw new Error('PROVIDER_KEY_STORAGE_REQUIRED');
        await this.handoff.persistKey(client,{licenseId,commandId,keyVersion:nextVersion,commitment,secret});
      }
      return command;
    });
  }

  /** Tạo lệnh vòng đời theo thứ tự hiện tại và trạng thái license. */
  async createLifecycleCommand(
    actorUserId: string,
    licenseId: string,
    commandType: LicenseLifecycleCommand,
    config: LicenseCommandConfig,
    reason: string,
  ): Promise<LicenseCommandResult> {
    return this.transaction(async (client) => {
      const license = await this.lockLicense(client, licenseId);
      if (license.providerUserId !== actorUserId) throw new Error('LICENSE_NOT_PROVIDER_OWNED');
      if (commandType === 'SUSPEND_LICENSE' && (license.status !== 'ACTIVE' || license.expiresAt.getTime() <= Date.now())) throw new Error('LICENSE_STATE_INVALID');
      if (commandType === 'RESUME_LICENSE' && license.status !== 'SUSPENDED') throw new Error('LICENSE_STATE_INVALID');
      if (commandType === 'REVOKE_LICENSE' && !['ACTIVE', 'SUSPENDED'].includes(license.status)) throw new Error('LICENSE_STATE_INVALID');
      const existing = await client.query<Record<string, unknown>>(
        `SELECT id, status, license_device_id, license_id FROM chain_commands
         WHERE license_id=$1 AND command_type=$2
           AND status IN ('PENDING','SUBMITTED','SUBMITTED_UNKNOWN','RETRYABLE_FAILED')
         ORDER BY created_at DESC LIMIT 1`,
        [licenseId, commandType],
      );
      if (existing.rows[0]) return mapCommand(existing.rows[0]);
      const commandId = randomUUID();
      const payload = { commandId, licenseId, protocolVersion: 1, actorUserId, reason };
      const command = await this.insertCommand(client, commandId, commandType, license, null, payload, config);
      return command;
    });
  }

  private async lockLicense(client: PoolClient, licenseId: string): Promise<LicenseSecurityRecord> {
    const result = await client.query<Record<string, unknown>>(
      // Khóa license để tuần tự hóa thao tác thiết bị, xoay khóa và thay đổi vòng đời.
      `SELECT id, provider_user_id, customer_user_id, status, expires_at,
              max_active_devices, activation_commitment, activation_key_version
       FROM licenses WHERE id=$1 FOR UPDATE`,
      [licenseId],
    );
    const row = result.rows[0];
    if (!row || !Buffer.isBuffer(row.activation_commitment)) throw new Error('LICENSE_NOT_FOUND');
    return {
      activationCommitment: `0x${row.activation_commitment.toString('hex')}`,
      activationKeyVersion: Number(row.activation_key_version),
      customerUserId: String(row.customer_user_id),
      expiresAt: new Date(String(row.expires_at)),
      id: String(row.id),
      maxActiveDevices: Number(row.max_active_devices),
      providerUserId: String(row.provider_user_id),
      status: String(row.status),
    };
  }

  private requireCustomer(license: LicenseSecurityRecord, actorUserId: string) {
    if (license.customerUserId !== actorUserId) throw new Error('LICENSE_NOT_CUSTOMER_OWNED');
  }

  private requireUsableLicense(license: LicenseSecurityRecord) {
    if (license.status !== 'ACTIVE' || license.expiresAt.getTime() <= Date.now()) throw new Error('LICENSE_NOT_ACTIVE');
  }

  private async bumpDeviceState(client: PoolClient, licenseId: string, activeDeviceCount: number): Promise<number> {
    const result = await client.query<{ device_state_version: string }>(
      `UPDATE licenses
       SET active_device_count=$2,
           device_state_version=device_state_version + 1,
           latest_requested_device_sync_version=device_state_version + 1,
           device_sync_status='PENDING', updated_at=now()
       WHERE id=$1
       RETURNING device_state_version`,
      [licenseId, activeDeviceCount],
    );
    return Number(result.rows[0]?.device_state_version);
  }

  private async insertCommand(
    client: PoolClient,
    commandId: string,
    commandType: string,
    license: LicenseSecurityRecord,
    deviceId: string | null,
    payload: Record<string, unknown>,
    config: LicenseCommandConfig,
  ): Promise<LicenseCommandResult> {
    const predecessor = await client.query<{
      basis_chain_event_id: string | null;
      id: string;
      license_command_sequence: string;
      network: string;
      chain_id: string;
      contract_address: string;
    }>(
      // Đọc thứ tự lệnh, registry gốc và event canonical làm cơ sở cho lệnh mới.
      `SELECT latest.id, latest.license_command_sequence, issue.network, issue.chain_id, issue.contract_address,
              (
                SELECT confirmed.confirmation_chain_event_id
                FROM chain_commands confirmed
                WHERE confirmed.license_id=latest.license_id
                  AND confirmed.status='CONFIRMED'
                  AND confirmed.license_command_sequence <= latest.license_command_sequence
                ORDER BY confirmed.license_command_sequence DESC
                LIMIT 1
              ) AS basis_chain_event_id
       FROM chain_commands latest
       JOIN LATERAL (
         SELECT issuance.network, issuance.chain_id, issuance.contract_address FROM chain_commands issuance
         WHERE issuance.license_id=latest.license_id AND issuance.command_type='ISSUE_LICENSE'
         ORDER BY issuance.license_command_sequence LIMIT 1
       ) issue ON true
       WHERE latest.license_id=$1
       ORDER BY latest.license_command_sequence DESC
       LIMIT 1
       FOR UPDATE OF latest`,
      [license.id],
    );
    const previous = predecessor.rows[0];
    if (!previous || !previous.basis_chain_event_id) {
      throw new Error('LICENSE_CANONICAL_BASIS_NOT_FOUND');
    }
    if (Number(previous.chain_id) !== config.chainId || previous.network.toLowerCase() !== config.network.toLowerCase()) {
      throw new Error('LICENSE_ORIGINAL_CHAIN_NOT_CONFIGURED');
    }
    const commandSequence = Number(previous.license_command_sequence) + 1;
    const result = await client.query<Record<string, unknown>>(
      `INSERT INTO chain_commands
        (id, idempotency_key, command_type, provider_user_id, license_id,
         license_device_id, license_command_sequence, predecessor_command_id,
         basis_chain_event_id, network, chain_id, contract_address, payload, payload_hash)
       VALUES ($1,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,decode($13,'hex'))
       RETURNING id, license_id, license_device_id, status`,
      [
        commandId,
        commandType,
        license.providerUserId,
        license.id,
        deviceId,
        commandSequence,
        previous.id,
        previous.basis_chain_event_id,
        previous.network.toLowerCase(),
        Number(previous.chain_id),
        previous.contract_address.toLowerCase(),
        JSON.stringify(payload),
        hashPayload(payload).slice(2),
      ],
    );
    return mapCommand(result.rows[0]!);
  }

  private transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTransaction(this.pool, work);
  }
}
