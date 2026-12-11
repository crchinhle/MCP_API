// Cung cấp tra cứu license, xác minh công khai và giao khóa kích hoạt.
import {
  ForbiddenException,
  BadRequestException,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Redis } from 'ioredis';

import { parsePagination, type Pagination } from '../../../platform/http/cursor-pagination.js';
import { enforceFixedWindowRateLimit } from '../../../platform/redis/fixed-window-rate-limit.js';
import type { AuthPrincipal } from '../../identity-access/identity.types.js';
import { canReceiveProviderKey } from '../../licensing/domain/provider-delivery-policy.js';
import type { LicenseProjectionRepository } from '../infrastructure/license-projection.repository.js';
import { existingActivationEnvelopes } from '../infrastructure/redis-activation-envelope.js';
import type { ActivationEnvelopePort } from './ports/activation-envelope.port.js';
import type { ActivationDeliveryRepository } from '../infrastructure/activation-delivery.repository.js';
import type { ChainEventRpcPort } from '../infrastructure/viem-chain-event-source.js';

type LicenseProjection = NonNullable<
  Awaited<ReturnType<LicenseProjectionRepository['findCustomer']>>
>;

/** Áp dụng quyền đọc và kiểm tra finality trước khi trả projection hoặc bí mật. */
export class LicenseQueryService {
  constructor(
    private readonly repository: LicenseProjectionRepository,
    private readonly envelopes: ActivationEnvelopePort,
    private readonly redis: Redis,
    private readonly publicVerifyRateLimit = 30,
    private readonly deliveries?: ActivationDeliveryRepository,
    private readonly handoff?: import('../../licensing/application/provider-handoff.service.js').ProviderHandoffService,
    private readonly minPublicVerifyIdLength = 20,
    private readonly chainRpc?: Pick<ChainEventRpcPort, 'blockHash' | 'blockTimestamp' | 'blockMetadata'>,
  ) {}

  /** Phân trang projection license theo vai trò và quyền sở hữu. */
  async list(actor: AuthPrincipal, page: Pagination = parsePagination({})) {
    if (actor.role === 'PROVIDER_ADMIN') return this.repository.listProvider(actor.sub, page);
    if (actor.role !== 'CUSTOMER') throw new ForbiddenException();

    const { items, nextCursor } = await this.repository.listCustomer(actor.sub, page);
    const commandIds = items.flatMap(({ activationCommandId, receiptAvailable }) =>
      activationCommandId && receiptAvailable ? [activationCommandId] : [],
    );
    const existing = await existingActivationEnvelopes(this.redis, commandIds);
    return {
      items: items.map(({ license, activationCommandId, receiptAvailable }) => {
        if (license.fulfillmentMode !== 'PROVIDER_HANDOFF') {
          return {
            ...license,
            activationKeyAvailable: receiptAvailable && activationCommandId !== null && existing.has(activationCommandId),
          };
        }
        const acceptedRevision = license.providerDeliveryStatus === 'DELIVERED' ? license.providerRevision : null;
        const available = receiptAvailable && acceptedRevision !== null && canReceiveProviderKey({
          status: String(license.status),
          trust: license.activationKeyTrustStatus,
          expiresAt: license.expiresAt instanceof Date ? license.expiresAt : new Date(String(license.expiresAt)),
          revision: license.providerRevision,
          acceptedRevision,
        });
        return {
          ...license,
          providerDeliveryStatus: license.providerDeliveryStatus ?? 'PENDING',
          providerAcceptedRevision: acceptedRevision,
          keyAvailable: available,
          activationKeyAvailable: available,
        };
      }),
      nextCursor,
    };
  }

  /** Đọc license trong phạm vi khách hàng hoặc nhà cung cấp. */
  async find(actor: AuthPrincipal, id: string) {
    const license =
      actor.role === 'PROVIDER_ADMIN'
        ? await this.repository.findProvider(actor.sub, id)
        : actor.role === 'CUSTOMER'
          ? await this.repository.findCustomer(actor.sub, id)
          : null;
    if (!license) this.notFound();
    if (actor.role === 'CUSTOMER') {
      const [enriched] = await this.withActivationAvailability(actor, [license]);
      return enriched ?? license;
    }
    return license;
  }

  /** Đọc thiết bị của license thuộc quyền khách hàng. */
  async listDevices(actor: AuthPrincipal, id: string) {
    if (actor.role !== 'CUSTOMER') throw new ForbiddenException();
    if (await this.handoff?.customerInfo(actor.sub, id)) {
      await this.handoff!.rejectProductUse(id);
    }
    return this.repository.listCustomerDevices(actor.sub, id);
  }

  /** Kiểm tra license công khai và đối chiếu lịch sử với block hash khi cần. */
  async verify(publicId: string, requester: string) {
    const trimmed = publicId.trim();
    const isHexKey = /^0x[0-9a-fA-F]{64}$/.test(trimmed);
    if (!isHexKey && trimmed.length < this.minPublicVerifyIdLength) {
      throw new BadRequestException({
        code: 'PUBLIC_LICENSE_ID_INVALID',
        message: 'Public license identifier is invalid.',
      });
    }
    const key = `public-license-verify:${requester}`;
    try {
      await enforceFixedWindowRateLimit(this.redis, key, this.publicVerifyRateLimit, 60);
    } catch (error) {
      if (!(error instanceof HttpException) || error.getStatus() !== 429) throw error;
      throw new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS);
    }
    const result = await this.repository.findPublic(trimmed);
    if (!result) return { state: 'NOT_FOUND' as const };
    return this.enrichOnChainVerification(result);
  }

  private async enrichOnChainVerification<
    T extends NonNullable<Awaited<ReturnType<LicenseProjectionRepository['findPublic']>>>,
  >(result: T): Promise<T> {
    const history = result.history ?? [];
    const minedEvents = history.filter(
      (evt) => typeof evt.blockNumber === 'number' && evt.blockNumber > 0,
    );
    if (!this.chainRpc || minedEvents.length === 0) {
      return {
        ...result,
        rpcStatus: minedEvents.length > 0 ? 'INDEXED_FALLBACK' : undefined,
      };
    }

    try {
      const uniqueBlocks = [
        ...new Set(
          minedEvents
            .map((evt) => evt.blockNumber)
            .filter((block): block is number => typeof block === 'number'),
        ),
      ].slice(-10);

      const blockTimestamps = new Map<number, string>();
      const blockHashes = new Map<number, string>();

      await Promise.all(
        uniqueBlocks.map(async (blockNum) => {
          const rpc = this.chainRpc!;
          const { hash, timestamp } = rpc.blockMetadata
            ? await rpc.blockMetadata(blockNum)
            : await Promise.all([rpc.blockHash(blockNum), rpc.blockTimestamp(blockNum)])
              .then(([hash, timestamp]) => ({ hash, timestamp }));
          blockHashes.set(blockNum, hash.toLowerCase());
          blockTimestamps.set(blockNum, timestamp.toISOString());
        }),
      );

      let reorgDetected = false;
      const enrichedHistory = history.map((evt) => {
        if (typeof evt.blockNumber !== 'number') return evt;
        const onChainHash = blockHashes.get(evt.blockNumber);
        const onChainTs = blockTimestamps.get(evt.blockNumber) ?? evt.blockTimestamp ?? null;
        if (
          onChainHash &&
          typeof evt.blockHash === 'string' &&
          evt.blockHash.toLowerCase() !== onChainHash
        ) {
          reorgDetected = true;
          return {
            ...evt,
            status: 'REORGED' as const,
            blockTimestamp: onChainTs,
          };
        }
        return {
          ...evt,
          blockTimestamp: onChainTs,
        };
      });

      return {
        ...result,
        state: reorgDetected ? 'REORGED' : result.state,
        rpcStatus: 'VERIFIED',
        historySource: reorgDetected ? result.historySource : 'ONCHAIN_VERIFIED',
        history: enrichedHistory,
      };
    } catch {
      return {
        ...result,
        rpcStatus: 'INDEXED_FALLBACK',
        historyNote:
          result.historyNote ??
          'Đang hiển thị bằng chứng sự kiện Blockchain đã đồng bộ; kết nối trực tiếp tới node RPC tạm thời gián đoạn.',
      };
    }
  }

  /** Giữ quyền nhận khóa với khoảng retry hữu hạn dưới cùng delivery ID. */
  async retrieveActivation(actor: AuthPrincipal, id: string, deliveryId: string) {
    if (actor.role !== 'CUSTOMER') throw new ForbiddenException();
    const handoffInfo = await this.handoff?.customerInfo(actor.sub,id);
    if (handoffInfo) {
      const envelope = await this.handoff!.readCustomerKey(actor.sub,id);
      if (!this.deliveries) throw new ServiceUnavailableException();
      const receipt = await this.deliveries.claim({licenseId:id,customerId:actor.sub,commandId:envelope.commandId,keyVersion:envelope.keyVersion,deliveryId,ttlSeconds:300});
      return {activationKey:envelope.secret,keyVersion:envelope.keyVersion,deliveryId,retryUntil:receipt.retryUntil.toISOString()};
    }
    const command = await this.repository.activationCommand(actor.sub, id);
    if (!command) this.notFound();
    const envelope = await this.envelopes.read(command.command_id);
    if (
      !envelope ||
      envelope.licenseId !== command.license_id ||
      envelope.keyVersion !== Number(command.key_version) ||
      envelope.commitment !== command.commitment
    ) {
      throw new NotFoundException({
        code: 'ACTIVATION_KEY_UNAVAILABLE',
        message: 'Activation key is unavailable or was already retrieved.',
      });
    }
    if (!this.deliveries) throw new ServiceUnavailableException({ code: 'KEY_DELIVERY_NOT_CONFIGURED' });
    const ttlSeconds = await this.envelopes.remainingTtl(command.command_id);
    if (ttlSeconds < 1) throw new NotFoundException({ code: 'KEY_UNAVAILABLE' });
    const receipt = await this.deliveries.claim({ licenseId: id, customerId: actor.sub,
      commandId: command.command_id, keyVersion: envelope.keyVersion, deliveryId, ttlSeconds });
    return { activationKey: envelope.secret, keyVersion: envelope.keyVersion, deliveryId, retryUntil: receipt.retryUntil.toISOString() };
  }

  /** Ghi xác nhận đã nhận khóa để kết thúc việc giao. */
  async acknowledgeActivation(actor: AuthPrincipal, id: string, deliveryId: string, keyVersion: number) {
    if (actor.role !== 'CUSTOMER') throw new ForbiddenException();
    if (!this.deliveries) throw new ServiceUnavailableException();
    const commandId = await this.deliveries.acknowledge(actor.sub,id,keyVersion,deliveryId);
    // Receipt is durable before deletion: Redis failure cannot reopen delivery.
    if (!await this.handoff?.customerInfo(actor.sub,id)) await this.envelopes.consume(commandId).catch(() => null);
    return { acknowledged: true };
  }

  private async withActivationAvailability(
    actor: AuthPrincipal,
    licenses: LicenseProjection[],
  ): Promise<(LicenseProjection & { activationKeyAvailable: boolean })[]> {
    return Promise.all(
      licenses.map(async (license) => {
        const provider = await this.handoff?.customerInfo(actor.sub,String(license.id));
        if (provider) {
          const available = provider.keyAvailable && (!this.deliveries || await this.deliveries.available(String(license.id),provider.keyVersion,actor.sub));
          return {...license,...provider,keyAvailable:available,activationKeyAvailable:available};
        }
        const command = await this.repository.activationCommand(actor.sub, String(license.id));
        return {
          ...license,
          activationKeyAvailable: command ? await this.envelopes.exists(command.command_id) &&
            (!this.deliveries || await this.deliveries.available(String(license.id), Number(command.key_version), actor.sub)) : false,
        };
      }),
    );
  }

  private notFound(): never {
    throw new NotFoundException({
      code: 'LICENSE_NOT_FOUND',
      message: 'License was not found.',
    });
  }

}
