// Quản lý cấu hình, thông tin xác thực và kiểm tra kết nối của nhà cung cấp.
import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  ProviderIntegrationRepository,
  type ProviderIntegrationRow,
} from '../infrastructure/provider-integration.repository.js';
import { LicenseSecretCodec } from '../infrastructure/license-secret-codec.js';
import { ProviderTransportError, type ProviderLicenseGatewayPort } from './ports/provider-license-gateway.port.js';

/** Điều phối lưu cấu hình mã hóa và xác minh phiên bản trước khi cho phép tích hợp hoạt động. */
export class ProviderIntegrationService {
  constructor(
    private readonly repository: ProviderIntegrationRepository,
    private readonly codec: LicenseSecretCodec,
    private readonly gateway: ProviderLicenseGatewayPort,
  ) {}

  /** Trả cấu hình tích hợp ở dạng dành cho người dùng. */
  async get(providerId: string) {
    const row = await this.repository.find(providerId);
    return row
      ? {
          endpointUrl: row.endpoint_url,
          configVersion: row.config_version,
          status: row.status,
          verifiedAt: row.verified_at?.toISOString() ?? null,
          authorizedAt: row.authorized_at.toISOString(),
          hasCredential: true,
        }
      : {
          endpointUrl: '',
          configVersion: 0,
          status: 'DISABLED',
          verifiedAt: null,
          authorizedAt: null,
          hasCredential: false,
        };
  }
  /** Kiểm tra endpoint và lưu cấu hình với thông tin xác thực được bảo vệ. */
  async save(
    providerId: string,
    input: {
      endpointUrl: string;
      token?: string;
      configVersion: number;
      authorized: boolean;
    },
  ) {
    if (input.authorized !== true)
      throw new BadRequestException({
        code: 'PROVIDER_AUTHORIZATION_REQUIRED',
      });
    try {
      this.gateway.validateEndpoint(input.endpointUrl);
    } catch {
      throw new BadRequestException({ code: 'PROVIDER_URL_INVALID' });
    }
    if (input.configVersion === 0 && !input.token)
      throw new BadRequestException({ code: 'PROVIDER_CREDENTIAL_REQUIRED' });
    const secret = input.token
      ? this.codec.encrypt(input.token, `provider:${providerId}`)
      : null;
    if (
      !(await this.repository.save(
        providerId,
        input.endpointUrl,
        secret,
        input.configVersion,
      ))
    )
      throw new ConflictException({ code: 'PROVIDER_CONFIG_CHANGED' });
    return this.get(providerId);
  }
  /** Lấy thông tin xác thực từ cấu hình đã lưu để gọi nhà cung cấp. */
  credential(row: ProviderIntegrationRow): string {
    return this.codec.decrypt(
      {
        ciphertext: row.credential_ciphertext,
        iv: row.credential_iv,
        authTag: row.credential_tag,
        keyId: row.encryption_key_id,
      },
      `provider:${row.provider_user_id}`,
    );
  }
  /** Đọc dữ liệu kết nối của cấu hình tích hợp đủ điều kiện. */
  connection(row: ProviderIntegrationRow): string {
    try {
      this.gateway.validateEndpoint(row.endpoint_url);
    } catch {
      throw new ProviderTransportError('PROVIDER_URL_INVALID');
    }
    try {
      const credential = this.credential(row);
      if (!/^[\x21-\x7e]+$/.test(credential)) throw new Error();
      return credential;
    } catch {
      throw new ProviderTransportError('PROVIDER_CREDENTIAL_INVALID');
    }
  }

  /** Kiểm tra khả năng kết nối bằng cấu hình đã lưu. */
  probe(row: ProviderIntegrationRow) {
    return this.probeEndpoint(row.provider_user_id, row.endpoint_url, this.connection(row));
  }

  /** Gọi endpoint kiểm tra để xác nhận hệ thống đích phản hồi đúng giao thức. */
  async probeEndpoint(providerId: string, endpointUrl: string, credential: string): Promise<boolean> {
    const nonce = randomUUID();
    const reply = await this.gateway.send(
      endpointUrl,
      credential,
      { schemaVersion: 1, type: 'CONNECTION_TEST', providerId, nonce },
      nonce,
    );
    const result = reply as Record<string, unknown> | null;
    if (
      !result ||
      result.schemaVersion !== 1 ||
      result.type !== 'CONNECTION_TEST_ACK' ||
      result.providerId !== providerId ||
      result.nonce !== nonce
    )
      throw new ProviderTransportError('PROVIDER_PROBE_INVALID');
    return Array.isArray(result.capabilities) && result.capabilities.includes('activation-management-v1');
  }

  /** Lấy kết nối dùng cho các thao tác quản lý ở hệ thống nhà cung cấp. */
  async managementConnection(providerId: string) {
    const row = await this.repository.find(providerId);
    if (!row || row.status !== 'ENABLED' || row.verified_config_version !== row.config_version) return null;
    const token = this.connection(row);
    const endpoint = new URL(row.endpoint_url);
    if (!endpoint.pathname.endsWith('/receive')) return null;
    if (!await this.probeEndpoint(providerId, row.endpoint_url, token)) return null;
    return { endpoint, token };
  }

  /** Kiểm tra cấu hình và ghi nhận phiên bản đã xác minh. */
  async test(providerId: string, expectedVersion?: number) {
    const row = await this.repository.find(providerId);
    if (!row)
      throw new ConflictException({ code: 'PROVIDER_INTEGRATION_REQUIRED' });
    if (expectedVersion !== undefined && row.config_version !== expectedVersion)
      throw new ConflictException({ code: 'PROVIDER_CONFIG_CHANGED' });
    try {
      await this.probe(row);
    } catch (error) {
      throw new BadRequestException({
        code: error instanceof ProviderTransportError && ['PROVIDER_URL_INVALID', 'PROVIDER_CREDENTIAL_INVALID', 'PROVIDER_PROBE_INVALID'].includes(error.code)
          ? error.code : 'PROVIDER_CONNECTION_TEST_FAILED',
      });
    }
    if (!(await this.repository.verify(providerId, row.config_version)))
      throw new ConflictException({ code: 'PROVIDER_CONFIG_CHANGED' });
    return this.get(providerId);
  }
  /** Bật hoặc tắt tích hợp theo điều kiện trạng thái hiện tại. */
  async state(providerId: string, version: number, enabled: boolean) {
    if (!(await this.repository.setEnabled(providerId, version, enabled)))
      throw new ConflictException({ code: 'PROVIDER_CONFIG_NOT_VERIFIED' });
    return this.get(providerId);
  }
}
