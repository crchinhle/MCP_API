// Cấu hình dependency của module blockchain, gồm RPC, registry và kho dữ liệu.
import { Module } from '@nestjs/common';
import { ProviderHandoffModule } from '../licensing/provider-handoff.module.js';
import { ProviderHandoffService } from '../licensing/application/provider-handoff.service.js';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { Pool } from 'pg';

import { IdentityModule } from '../identity-access/identity.module.js';
import { OperationsModule } from '../operations/operations.module.js';
import { NotificationWriter } from '../operations/application/notification-writer.js';
import { ChainCommandService } from './application/chain-command.service.js';
import { ActivationEnvelopeRecoveryService } from './application/activation-envelope-recovery.service.js';
import { BlockchainReconciliationService } from './application/blockchain-reconciliation.service.js';
import { ChainIndexerService } from './application/chain-indexer.service.js';
import {
  CHAIN_RPC_INDEXER,
  CompositeChainRpcIndexer,
  RpcChainIndexerService,
  type ReconciliationIndexer,
  type RegistryIndexerRegistration,
} from './application/rpc-chain-indexer.service.js';
import { LicenseProjectionReader } from './application/license-projection-reader.js';
import { LicenseQueryService } from './application/license-query.service.js';
import {
  ACTIVATION_ENVELOPE,
  type ActivationEnvelopePort,
} from './application/ports/activation-envelope.port.js';
import {
  CHAIN_RELAYER,
  type ChainRelayerPort,
} from './application/ports/chain-relayer.port.js';
import { ChainCommandRepository } from './infrastructure/chain-command.repository.js';
import { ChainEventRepository } from './infrastructure/chain-event.repository.js';
import { ChainIndexerCheckpointRepository } from './infrastructure/chain-indexer-checkpoint.repository.js';
import { ActivationDeliveryRepository } from './infrastructure/activation-delivery.repository.js';
import { LicenseProjectionRepository } from './infrastructure/license-projection.repository.js';
import { RedisActivationEnvelope } from './infrastructure/redis-activation-envelope.js';
import { BlockchainOperationsController } from './presentation/blockchain-operations.controller.js';
import {
  LicenseController,
  PublicLicenseController,
} from './presentation/license.controller.js';

/** Ghép adapter theo cấu hình với các dịch vụ truy vấn, xử lý lệnh và đối soát. */
@Module({
  imports: [IdentityModule, OperationsModule, ProviderHandoffModule],
  controllers: [
    BlockchainOperationsController,
    LicenseController,
    PublicLicenseController,
  ],
  providers: [
    { provide: ActivationDeliveryRepository, inject: [Pool, LicenseProjectionRepository], useFactory: (pool: Pool, projections: LicenseProjectionRepository) => new ActivationDeliveryRepository(pool, projections) },
    { provide: LicenseProjectionReader, useExisting: LicenseProjectionRepository },
    {
      provide: ACTIVATION_ENVELOPE,
      inject: [Redis, ConfigService],
      useFactory: (
        redis: Redis,
        config: ConfigService,
      ): ActivationEnvelopePort => {
        if (
          config.getOrThrow<string>('ACTIVATION_ENVELOPE_ADAPTER') !== 'redis'
        ) {
          throw new Error(
            'Only the Redis activation envelope adapter is configured',
          );
        }
        return new RedisActivationEnvelope(
          redis,
          config.getOrThrow<string>('ACTIVATION_ENVELOPE_KEY'),
        );
      },
    },
    {
      provide: CHAIN_RELAYER,
      inject: [ConfigService, ChainIndexerCheckpointRepository],
      useFactory: async (config: ConfigService, checkpoints: ChainIndexerCheckpointRepository): Promise<ChainRelayerPort> => {
        const adapter = config.getOrThrow<string>('EVM_ADAPTER');
        if (adapter !== 'viem') {
          throw new Error(`EVM adapter ${adapter} is not configured`);
        }
        const [{ LocalPrivateKeyChainSigner }, { ViemChainRelayer }] =
          await Promise.all([
            import('./infrastructure/local-private-key-chain-signer.js'),
            import('./infrastructure/viem-chain-relayer.js'),
          ]);
        const signer = new LocalPrivateKeyChainSigner(
          config.getOrThrow<string>('EVM_RELAYER_PRIVATE_KEY'),
        );
        const fallbackRpcUrl = config.get<string>('EVM_RPC_FALLBACK_HTTP_URL');
        return new ViemChainRelayer({
          chainId: config.getOrThrow<number>('EVM_CHAIN_ID'),
          ...(fallbackRpcUrl ? { fallbackRpcUrl } : {}),
          network: config.getOrThrow<string>('EVM_NETWORK'),
          rpcUrl: config.getOrThrow<string>('EVM_RPC_HTTP_URL'),
          ...(config.get<string>('EVM_NAMESPACE_CONTRACT_ADDRESS') ? { namespaceContractAddress: config.getOrThrow<string>('EVM_NAMESPACE_CONTRACT_ADDRESS') } : {}),
          namespaceRegistryAddresses: async () => (await checkpoints.namespaceRegistryOrigins({
            network: config.getOrThrow<string>('EVM_NETWORK'), chainId: config.getOrThrow<number>('EVM_CHAIN_ID'),
          })).map((owner) => owner.contractAddress),
          signer,
        });
      },
    },
    {
      provide: ChainCommandRepository,
      inject: [Pool],
      useFactory: (pool: Pool) => new ChainCommandRepository(pool),
    },
    {
      provide: ChainEventRepository,
      inject: [Pool,NotificationWriter,ProviderHandoffService],
      useFactory: (pool: Pool,notifications:NotificationWriter,handoff:ProviderHandoffService) => new ChainEventRepository(pool,notifications,handoff),
    },
    {
      provide: ChainIndexerCheckpointRepository,
      inject: [Pool],
      useFactory: (pool: Pool) => new ChainIndexerCheckpointRepository(pool),
    },
    {
      provide: LicenseProjectionRepository,
      inject: [Pool],
      useFactory: (pool: Pool) => new LicenseProjectionRepository(pool),
    },
    {
      provide: ChainCommandService,
      inject: [
        ChainCommandRepository,
        CHAIN_RELAYER,
        ACTIVATION_ENVELOPE,
        ActivationEnvelopeRecoveryService,
        ProviderHandoffService,
      ],
      useFactory: (
        repository: ChainCommandRepository,
        relayer: ChainRelayerPort,
        envelopes: ActivationEnvelopePort,
        recovery: ActivationEnvelopeRecoveryService,
        handoff: ProviderHandoffService,
      ) => new ChainCommandService(repository, relayer, envelopes, recovery, handoff),
    },
    {
      provide: ActivationEnvelopeRecoveryService,
      inject: [ChainCommandRepository, ACTIVATION_ENVELOPE, ProviderHandoffService],
      useFactory: (
        repository: ChainCommandRepository,
        envelopes: ActivationEnvelopePort,
        handoff: ProviderHandoffService,
      ) => new ActivationEnvelopeRecoveryService(repository, envelopes, handoff),
    },
    {
      provide: ChainIndexerService,
      inject: [ChainEventRepository, ConfigService],
      useFactory: (repository: ChainEventRepository, config: ConfigService) =>
        new ChainIndexerService(
          repository,
          config.getOrThrow<number>('EVM_CONFIRMATIONS'),
        ),
    },
    {
      provide: CHAIN_RPC_INDEXER,
      inject: [
        ConfigService,
        ChainIndexerCheckpointRepository,
        ChainIndexerService,
      ],
      useFactory: async (
        config: ConfigService,
        checkpoints: ChainIndexerCheckpointRepository,
        indexer: ChainIndexerService,
      ): Promise<ReconciliationIndexer> => {
        const adapter = config.getOrThrow<string>('EVM_ADAPTER');
        if (adapter !== 'viem') {
          throw new Error(`EVM indexer adapter ${adapter} is not configured`);
        }
        const { ViemChainEventSource } =
          await import('./infrastructure/viem-chain-event-source.js');
        const fallbackRpcUrl = config.get<string>('EVM_RPC_FALLBACK_HTTP_URL');
        const options = {
          batchSize: config.getOrThrow<number>('EVM_INDEXER_BATCH_SIZE'),
          chainId: config.getOrThrow<number>('EVM_CHAIN_ID'),
          contractAddress: config.getOrThrow<string>('EVM_CONTRACT_ADDRESS'),
          deploymentBlock: config.getOrThrow<number>('EVM_DEPLOYMENT_BLOCK'),
          maxBatchSize: config.getOrThrow<number>('EVM_INDEXER_MAX_BATCH_SIZE'),
          network: config.getOrThrow<string>('EVM_NETWORK'),
          requiredConfirmations: config.getOrThrow<number>('EVM_CONFIRMATIONS'),
        };
        const createIndexer = (owner: typeof options) => new RpcChainIndexerService(checkpoints, indexer, new ViemChainEventSource({
          chainId: owner.chainId, contractAddress: owner.contractAddress as `0x${string}`,
          ...(fallbackRpcUrl ? { fallbackRpcUrl } : {}), network: owner.network,
          rpcUrl: config.getOrThrow<string>('EVM_RPC_HTTP_URL'),
        }), owner);
        const legacy = createIndexer(options);
        const namespaceAddress = config.get<string>('EVM_NAMESPACE_CONTRACT_ADDRESS');
        const configured: [RegistryIndexerRegistration, ...RegistryIndexerRegistration[]] = [{ owner: options, indexer: legacy }];
        if (namespaceAddress) {
          const namespaceOptions = { ...options, contractAddress: namespaceAddress, deploymentBlock: config.getOrThrow<number>('EVM_NAMESPACE_DEPLOYMENT_BLOCK') };
          configured.push({ owner: namespaceOptions, indexer: createIndexer(namespaceOptions) });
        }
        return new CompositeChainRpcIndexer(configured, {
          knownRegistries: () => checkpoints.namespaceRegistryOrigins(options),
          // Existing cursors resume with their normal overlap. If an origin has
          // no cursor, replay from genesis rather than invent a deployment bound.
          createIndexer: (owner) => createIndexer({ ...options, ...owner, deploymentBlock: 0 }),
        }, checkpoints);
      },
    },
    {
      provide: LicenseQueryService,
      inject: [LicenseProjectionRepository, ACTIVATION_ENVELOPE, Redis, ConfigService, ActivationDeliveryRepository, ProviderHandoffService],
      useFactory: async (
        repository: LicenseProjectionRepository,
        envelopes: ActivationEnvelopePort,
        redis: Redis,
        config: ConfigService,
        deliveries: ActivationDeliveryRepository,
        handoff: ProviderHandoffService,
      ) => {
        const adapter = config.get<string>('EVM_ADAPTER');
        const rpcUrl = config.get<string>('EVM_RPC_HTTP_URL');
        const fallbackRpcUrl = config.get<string>('EVM_RPC_FALLBACK_HTTP_URL');
        const contractAddress = config.get<string>('EVM_CONTRACT_ADDRESS');
        const chainId = config.get<number>('EVM_CHAIN_ID');
        const network = config.get<string>('EVM_NETWORK');
        let chainRpc;
        if (adapter === 'viem' && rpcUrl && contractAddress && chainId && network) {
          const { ViemChainEventSource } = await import('./infrastructure/viem-chain-event-source.js');
          chainRpc = new ViemChainEventSource({
            chainId,
            contractAddress: contractAddress as `0x${string}`,
            ...(fallbackRpcUrl ? { fallbackRpcUrl } : {}),
            network,
            rpcUrl,
          });
        }
        return new LicenseQueryService(
          repository,
          envelopes,
          redis,
          config.getOrThrow<number>('PUBLIC_VERIFY_RATE_LIMIT_PER_MINUTE'),
          deliveries,
          handoff,
          config.get<number>('PUBLIC_VERIFY_ID_MIN_LENGTH') ?? 20,
          chainRpc,
        );
      },
    },
    {
      provide: BlockchainReconciliationService,
      inject: [
        Pool,
        ChainCommandService,
        CHAIN_RPC_INDEXER,
        ChainEventRepository,
      ],
      useFactory: (
        pool: Pool,
        commands: ChainCommandService,
        indexer: ReconciliationIndexer,
        projections: ChainEventRepository,
      ) =>
        new BlockchainReconciliationService(
          pool,
          commands,
          indexer,
          projections,
        ),
    },
  ],
  exports: [
    ACTIVATION_ENVELOPE,
    ActivationEnvelopeRecoveryService,
    ChainCommandService,
    ChainIndexerService,
    CHAIN_RPC_INDEXER,
    BlockchainReconciliationService,
    LicenseQueryService,
    LicenseProjectionRepository,
    LicenseProjectionReader,
  ],
})
export class BlockchainModule {}
