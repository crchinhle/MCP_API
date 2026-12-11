// Điều phối giao khóa, tra cứu kích hoạt và quản lý thiết bị qua hệ thống nhà cung cấp.
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { AuthPrincipal } from '../../identity-access/identity.types.js';
import type { PoolClient } from 'pg';
import { activationCommitment } from '../../../platform/crypto/license-crypto.js';
import type { Pagination } from '../../../platform/http/cursor-pagination.js';
import { NotificationWriter } from '../../operations/application/notification-writer.js';
import { ProviderDeliveryRepository } from '../infrastructure/provider-delivery.repository.js';
import { ProviderIntegrationRepository, type ProviderIntegrationRow } from '../infrastructure/provider-integration.repository.js';
import { LicenseSecretCodec } from '../infrastructure/license-secret-codec.js';
import {
  ProviderTransportError,
  type ProviderLicenseGatewayPort,
} from './ports/provider-license-gateway.port.js';
import { ProviderIntegrationService } from './provider-integration.service.js';
import {
  canReceiveProviderKey,
  deliveryRetryDelay,
  validProviderReceipt,
  type ProviderLicenseMessage,
  type ProviderKeyActivation,
} from '../domain/provider-delivery-policy.js';

/** Published application boundary used by commerce and blockchain in their transaction. */
/** Kết hợp trạng thái license, cấu hình tích hợp và hàng đợi để giao khóa theo đúng phiên bản. */
export class ProviderHandoffService {
  private readonly logger = new Logger(ProviderHandoffService.name);
  constructor(
    readonly deliveries: ProviderDeliveryRepository,
    private readonly integrations: ProviderIntegrationRepository,
    private readonly codec: LicenseSecretCodec,
    private readonly gateway: ProviderLicenseGatewayPort,
    private readonly config: ProviderIntegrationService,
    private readonly notifications: NotificationWriter,
    readonly enabled = true,
  ) {}

  /** Yêu cầu nhà cung cấp có tích hợp đủ điều kiện dùng cho checkout. */
  async requireReady(tx: PoolClient, providerId: string): Promise<void> {
    if (!this.enabled)
      throw new ConflictException({ code: 'PROVIDER_HANDOFF_DISABLED' });
    const integration = await this.deliveries.requireReady(tx, providerId);
    await this.validateReadiness(integration, false);
  }

  /** Kiểm tra kết nối và lấy phiên bản tích hợp trước transaction checkout. */
  async probeCheckout(providerId: string): Promise<number> {
    if (!this.enabled) throw new ConflictException({ code: 'PROVIDER_HANDOFF_DISABLED' });
    const integration = await this.integrations.find(providerId);
    if (!integration || integration.status !== 'ENABLED' || integration.verified_config_version !== integration.config_version) {
      throw new Error('PROVIDER_INTEGRATION_NOT_READY');
    }
    await this.validateReadiness(integration, true);
    return integration.config_version;
  }

  /** Đối chiếu phiên bản đã kiểm tra với cấu hình hiện tại dưới khóa. */
  async checkoutVersionIsCurrent(tx: PoolClient, providerId: string, version: number): Promise<boolean> {
    if (!this.enabled) throw new ConflictException({ code: 'PROVIDER_HANDOFF_DISABLED' });
    const { rows: [integration] } = await tx.query<Pick<ProviderIntegrationRow, 'status' | 'config_version' | 'verified_config_version'>>(
      `SELECT status, config_version, verified_config_version FROM provider_integrations
       WHERE provider_user_id = $1 FOR SHARE`, [providerId],
    );
    if (integration && integration.config_version !== version) return false;
    if (!integration || integration.status !== 'ENABLED' || integration.verified_config_version !== version) {
      throw new Error('PROVIDER_INTEGRATION_NOT_READY');
    }
    return true;
  }

  private async validateReadiness(integration: ProviderIntegrationRow, probe: boolean): Promise<void> {
    try {
      if (probe) await this.config.probe(integration);
      else this.config.connection(integration);
    } catch (error) {
      this.logger.warn({
        event: 'provider.checkout.not_ready',
        providerId: integration.provider_user_id,
        configVersion: integration.config_version,
        code: error instanceof ProviderTransportError ? error.code : 'PROVIDER_DELIVERY_INTERNAL_ERROR',
      });
      throw new Error('PROVIDER_INTEGRATION_NOT_READY', { cause: error });
    }
  }

  /** Nhận diện license cần dùng luồng bàn giao của nhà cung cấp. */
  async isProviderManaged(licenseId: string): Promise<boolean> {
    return (await this.deliveries.mode(licenseId)) === 'PROVIDER_HANDOFF';
  }

  private async providerForCustomerDeviceManagement(customerId: string, licenseId: string) {
    const license = await this.deliveries.customerBasis(customerId, licenseId);
    if (license?.fulfillment_mode !== 'PROVIDER_HANDOFF') throw new NotFoundException();
    return license.provider_user_id;
  }

  /** Đọc chi tiết kích hoạt cho khách hàng từ tích hợp phù hợp. */
  async customerActivationDetail(customerId: string, licenseId: string) {
    const providerId = await this.providerForCustomerDeviceManagement(customerId, licenseId);
    return this.activationStatus(providerId, [licenseId], true);
  }

  /** Gỡ thiết bị do nhà cung cấp quản lý sau khi kiểm tra quyền khách hàng. */
  async removeCustomerDevice(customerId: string, licenseId: string, keyVersion: number, deviceId: string) {
    const providerId = await this.providerForCustomerDeviceManagement(customerId, licenseId);
    return this.removeProviderDevice(providerId, licenseId, keyVersion, deviceId);
  }

  /** Đọc trạng thái kích hoạt và thiết bị cho người có quyền quản lý. */
  async activationStatus(providerId: string, licenseIds: string[], includeDevices = false) {
    const keys = await this.deliveries.managedKeys(providerId, licenseIds);
    const items: ProviderKeyActivation[] = keys.map(key => ({
      ...key, firstActivatedAt: null, trackingComplete: null, activeDevices: null, revision: null,
    }));
    if (!items.length) return items;
    try {
      const connection = await this.config.managementConnection(providerId);
      if (!connection) return items;
      connection.endpoint.pathname = connection.endpoint.pathname.replace(/receive$/, 'activation-status');
      const response = await this.gateway.send(
        connection.endpoint.href, connection.token, { items: keys, includeDevices }, randomUUID(),
      ) as { items?: ProviderKeyActivation[] } | null;
      const results = Array.isArray(response?.items) ? response.items : [];
      return items.map(item => {
        const match = results.find(row => row?.licenseId === item.licenseId && row.keyVersion === item.keyVersion);
        if (!match || typeof match.trackingComplete !== 'boolean' ||
          typeof match.revision !== 'number' || !Number.isSafeInteger(match.revision) || match.revision < 1 ||
          (match.firstActivatedAt !== null && (typeof match.firstActivatedAt !== 'string' || !Number.isFinite(Date.parse(match.firstActivatedAt)))) ||
          (match.activeDevices !== null && (typeof match.activeDevices !== 'number' || !Number.isSafeInteger(match.activeDevices) || match.activeDevices < 0))) {
          return item;
        }
        const devices = includeDevices && Array.isArray(match.devices) ? match.devices
          .filter(device => device && typeof device.id === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(device.id) &&
            typeof device.registeredAt === 'string' && Number.isFinite(Date.parse(device.registeredAt)))
          .map(({ id, registeredAt, deviceName, lastSeenAt }) => ({
            id,
            registeredAt,
            deviceName: typeof deviceName === 'string' ? deviceName.trim().slice(0, 80) || null : null,
            lastSeenAt: typeof lastSeenAt === 'string' && Number.isFinite(Date.parse(lastSeenAt)) ? lastSeenAt : null,
          })) : undefined;
        return {
          ...item, firstActivatedAt: match.firstActivatedAt, trackingComplete: match.trackingComplete,
          activeDevices: match.activeDevices, revision: match.revision,
          ...(devices ? { devices } : {}),
        };
      });
    } catch {
      return items;
    }
  }

  /** Yêu cầu hệ thống đích gỡ thiết bị sau khi xác minh phạm vi license. */
  async removeProviderDevice(providerId: string, licenseId: string, keyVersion: number, deviceId: string) {
    const [key] = await this.deliveries.managedKeys(providerId, [licenseId]);
    if (!key || key.keyVersion !== keyVersion) throw new NotFoundException();
    try {
      const connection = await this.config.managementConnection(providerId);
      if (!connection) throw new Error('Unsupported provider integration');
      connection.endpoint.pathname = connection.endpoint.pathname.replace(/receive$/, 'remove-device');
      const result = await this.gateway.send(connection.endpoint.href, connection.token, { ...key, deviceId }, randomUUID()) as { removed?: boolean };
      if (result?.removed !== true) throw new Error('Missing result');
      return { removed: true };
    } catch (error) {
      if (error instanceof ProviderTransportError && error.code === 'PROVIDER_HTTP_404') throw new NotFoundException();
      throw new ServiceUnavailableException({ code: 'PROVIDER_DEVICE_MANAGEMENT_UNAVAILABLE' });
    }
  }

  /** Phân trang lần giao khóa trong phạm vi được phép. */
  async listDeliveries(actor: AuthPrincipal, status?: string, offset = 0, page?: Pagination) {
    if (
      !['PROVIDER_ADMIN', 'SYSTEM_ADMIN', 'SUPPORT_STAFF'].includes(actor.role)
    )
      throw new ForbiddenException();
    const providerId = actor.role === 'PROVIDER_ADMIN' ? actor.sub : undefined;
    if (page?.mode === 'page') return this.deliveries.listPage(providerId, status, page);
    return { items: await this.deliveries.list(providerId, status, offset), nextCursor: null };
  }

  /** Kiểm tra quyền và điều kiện để đưa lần giao trở lại hàng đợi. */
  async retryDelivery(actor: AuthPrincipal, id: string, reason: string) {
    if (!['PROVIDER_ADMIN', 'SYSTEM_ADMIN'].includes(actor.role))
      throw new ForbiddenException();
    const trimmed = reason.trim();
    if (trimmed.length < 3 || trimmed.length > 1000)
      throw new BadRequestException({
        code: 'PROVIDER_DELIVERY_REASON_REQUIRED',
      });
    if (
      !(await this.deliveries.retry(
        id,
        actor.role === 'PROVIDER_ADMIN' ? actor.sub : null,
        trimmed,
        actor.sub,
      ))
    )
      throw new ConflictException({
        code: 'PROVIDER_DELIVERY_RETRY_NOT_ALLOWED',
      });
    return { queued: true };
  }

  /** Kiểm tra lệnh đã có khóa lưu bền vững để dùng khi xử lý lại. */
  async hasDurableCommandKey(command: {
    commandId: string;
    licenseId: string;
    payload: Record<string, unknown>;
  }): Promise<boolean> {
    if ((await this.deliveries.mode(command.licenseId)) !== 'PROVIDER_HANDOFF')
      return false;
    const version = Number(command.payload.keyVersion);
    const row = await this.deliveries.keyMaterial(command.licenseId, version);
    if (!row || row.command_id !== command.commandId)
      throw new Error('PROVIDER_KEY_MATERIAL_MISSING');
    const secret = this.codec.decrypt(
      {
        ciphertext: row.ciphertext,
        iv: row.iv,
        authTag: row.auth_tag,
        keyId: row.encryption_key_id,
      },
      `${command.licenseId}:${version}`,
    );
    if (
      activationCommitment(secret as `0x${string}`) !==
      command.payload.activationCommitment
    )
      throw new Error('PROVIDER_KEY_COMMITMENT_MISMATCH');
    return true;
  }

  /** Mã hóa và lưu khóa gắn với lệnh bằng kết nối transaction của caller. */
  async persistKey(
    tx: PoolClient,
    input: {
      licenseId: string;
      commandId: string;
      keyVersion: number;
      commitment: string;
      secret: string;
    },
  ) {
    if (
      (await this.deliveries.mode(input.licenseId, tx)) !== 'PROVIDER_HANDOFF'
    )
      return;
    if (
      activationCommitment(input.secret as `0x${string}`) !== input.commitment
    )
      throw new Error('KEY_COMMITMENT_MISMATCH');
    await this.deliveries.storeKey(
      tx,
      input,
      this.codec.encrypt(
        input.secret,
        `${input.licenseId}:${input.keyVersion}`,
      ),
    );
  }

  /** Tạo snapshot giao khóa dựa trên trạng thái license và cấu hình tích hợp. */
  async publish(tx: PoolClient, licenseId: string, eventType: string) {
    const row = await this.deliveries.snapshotBasis(tx, licenseId);
    if (!row) return;
    const revision = Number(row.provider_revision) + 1;
    if (!Number.isSafeInteger(revision))
      throw new Error('PROVIDER_REVISION_OVERFLOW');
    const publishedType =
      (
        {
          LICENSE_ISSUED: 'ISSUED',
          LICENSE_RENEWED: 'RENEWED',
          KEY_ROTATED: 'KEY_REPLACED',
          LICENSE_SUSPENDED: 'SUSPENDED',
          LICENSE_RESUMED: 'RESUMED',
          LICENSE_REVOKED: 'REVOKED',
        } as Record<string, string>
      )[eventType] ?? 'TRUST_CHANGED';
    const message: Omit<ProviderLicenseMessage, 'licenseKey'> = {
      schemaVersion: 1,
      deliveryId: randomUUID(),
      eventType: publishedType,
      revision,
      providerId: String(row.provider_user_id),
      productId: String(row.product_id),
      licenseId,
      publicLicenseId: String(row.public_license_id),
      keyVersion: Number(row.activation_key_version),
      plan: {
        id: String(row.plan_id),
        version: Number(row.plan_version_snapshot),
        ...(typeof row.plan_name_snapshot === 'string' && row.plan_name_snapshot
          ? { name: row.plan_name_snapshot }
          : {}),
        entitlements: row.entitlements_snapshot as Record<string, unknown>,
        maxDevices: Number(row.max_active_devices),
      },
      periodStart: new Date(String(row.period_start)).toISOString(),
      expiresAt: new Date(String(row.expires_at)).toISOString(),
      status:
        row.status === 'PENDING_ONCHAIN' ? 'SUSPENDED' : String(row.status),
      usable:
        row.status === 'ACTIVE' &&
        row.activation_key_trust_status === 'TRUSTED' &&
        new Date(String(row.expires_at)) > new Date(),
    };
    await this.deliveries.recordSnapshot(
      tx,
      licenseId,
      eventType,
      row,
      message,
    );
  }

  /** Chặn sử dụng một số luồng EmuKey khi license được nhà cung cấp quản lý. */
  async rejectProductUse(licenseId: string) {
    if ((await this.deliveries.mode(licenseId)) === 'PROVIDER_HANDOFF')
      throw new GoneException({ code: 'LICENSE_USE_MANAGED_BY_PROVIDER' });
  }

  /** Trả thông tin bàn giao khả dụng cho khách hàng. */
  async customerInfo(customerId: string, licenseId: string) {
    const row = await this.deliveries.customerBasis(customerId, licenseId);
    if (!row || row.fulfillment_mode !== 'PROVIDER_HANDOFF') return null;
    const ready =
      row.delivery_status === 'DELIVERED' &&
      canReceiveProviderKey({
        status: String(row.status),
        trust: String(row.activation_key_trust_status),
        expiresAt: new Date(String(row.expires_at)),
        revision: Number(row.provider_revision),
        acceptedRevision: Number(row.accepted_revision),
      });
    return {
      fulfillmentMode: 'PROVIDER_HANDOFF' as const,
      providerDeliveryStatus: row.delivery_status ?? 'PENDING',
      providerRevision: Number(row.provider_revision),
      providerAcceptedRevision:
        row.delivery_status === 'DELIVERED'
          ? Number(row.accepted_revision)
          : null,
      providerAcceptedAt: row.accepted_at
        ? new Date(String(row.accepted_at)).toISOString()
        : null,
      keyAvailable: ready,
      keyVersion: Number(row.activation_key_version),
    };
  }

  /** Đọc khóa khi dữ liệu bàn giao hiện tại đáp ứng điều kiện công bố. */
  async readCustomerKey(customerId: string, licenseId: string) {
    const info = await this.customerInfo(customerId, licenseId);
    if (!info?.keyAvailable)
      throw new ConflictException({ code: 'PROVIDER_DELIVERY_NOT_READY' });
    const row = await this.deliveries.keyMaterial(licenseId, info.keyVersion);
    if (!row) throw new NotFoundException({ code: 'KEY_UNAVAILABLE' });
    return {
      commandId: String(row.command_id),
      keyVersion: info.keyVersion,
      licenseId,
      commitment: `0x${row.commitment.toString('hex')}`,
      secret: this.codec.decrypt(
        {
          ciphertext: row.ciphertext,
          iv: row.iv,
          authTag: row.auth_tag,
          keyId: row.encryption_key_id,
        },
        `${licenseId}:${info.keyVersion}`,
      ),
    };
  }

  /** Nhận một lần giao, theo dõi biên nhận và quyết định retry nếu gửi thất bại. */
  async runOne(): Promise<boolean> {
    const row = await this.deliveries.claim();
    if (!row) return false;
    const started = Date.now();
    try {
      const integration = await this.integrations.find(row.provider_user_id);
      if (!integration || integration.config_version !== row.config_version || integration.status !== 'ENABLED')
        throw new ProviderTransportError('PROVIDER_CONFIG_CHANGED');
      // Đọc đúng phiên bản khóa của snapshot để worker không gửi khóa mới với revision cũ.
      const key = await this.deliveries.keyMaterial(
        row.license_id,
        row.key_version,
      );
      if (!key) throw new ProviderTransportError('KEY_MATERIAL_MISSING');
      const secret = this.codec.decrypt(
        {
          ciphertext: key.ciphertext,
          iv: key.iv,
          authTag: key.auth_tag,
          keyId: key.encryption_key_id,
        },
        `${row.license_id}:${row.key_version}`,
      );
      const message = { ...row.snapshot, licenseKey: secret };
      const receipt = await this.gateway.send(
        integration.endpoint_url,
        this.config.connection(integration),
        message,
        row.id,
      );
      // So khớp biên nhận với thông điệp để phản hồi từ lần gửi khác không hoàn tất nhầm công việc.
      if (!validProviderReceipt(receipt, message))
        throw new ProviderTransportError('PROVIDER_RECEIPT_INVALID');
      const completed = await this.deliveries.complete(
        row,
        receipt.receiptId,
        async (tx) => {
          const owner = await this.deliveries.customerForCurrentRevision(
            tx,
            row.license_id,
            Number(row.revision),
          );
          if (!owner) return;
          await this.notifications.enqueueInTransaction(tx, {
            userId: owner,
            channel: 'IN_APP',
            type: 'LICENSE_PROVIDER_ACCEPTED',
            title: 'Nhà cung cấp đã nhận bản quyền',
            content:
              'Thông tin bản quyền đã được đồng bộ. Mở bản quyền để xem trạng thái hiện tại.',
            eventKey: `provider:${row.id}:accepted`,
            data: { licenseId: row.license_id },
          });
        },
      );
      this.logger.log({
        event: completed
          ? 'provider.delivery.accepted'
          : 'provider.delivery.stale_ack',
        deliveryId: row.id,
        licenseId: row.license_id,
        revision: Number(row.revision),
        attempt: row.attempt_count,
        durationMs: Date.now() - started,
      });
    } catch (error) {
      const known = error instanceof ProviderTransportError;
      // Chỉ retry lỗi vận chuyển được đánh dấu có thể phục hồi và tôn trọng thời gian chờ bên nhận.
      const delay =
        known && error.retryable ? deliveryRetryDelay(row.attempt_count) : null;
      const code = known ? error.code : 'PROVIDER_DELIVERY_INTERNAL_ERROR';
      await this.deliveries.fail(
        row,
        code,
        delay === null
          ? null
          : Math.max(delay, known ? (error.retryAfterMs ?? 0) : 0),
      );
      this.logger.warn({
        event: 'provider.delivery.failed',
        deliveryId: row.id,
        licenseId: row.license_id,
        revision: Number(row.revision),
        attempt: row.attempt_count,
        code,
        retryScheduled: delay !== null,
        durationMs: Date.now() - started,
      });
    }
    return true;
  }
}
