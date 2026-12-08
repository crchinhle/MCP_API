import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { Redis } from 'ioredis';

import { CHAIN_COMMAND_QUEUE, CHAIN_RECONCILIATION_JOB } from './chain-command.processor.js';
import { CHAIN_RPC_INDEXER, type ReconciliationIndexer } from '../application/rpc-chain-indexer.service.js';

@Injectable()
export class ChainCommandScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ChainCommandScheduler.name);
  private readonly recoverPollers = () => {
    void this.registerPollers().catch(() => this.logger.error({ event: 'blockchain.pollers.restore.failed' }));
  };

  constructor(
    @InjectQueue(CHAIN_COMMAND_QUEUE) private readonly queue: Queue,
    private readonly redis: Redis,
    @Inject(CHAIN_RPC_INDEXER) private readonly indexer: ReconciliationIndexer,
  ) {}

  async onModuleInit(): Promise<void> {
    this.redis.on('ready', this.recoverPollers);
    await this.indexer.initialize?.().catch(() => this.logger.warn({ event: 'blockchain.registry.startup_discovery.failed' }));
    await this.registerPollers();
  }

  onModuleDestroy(): void {
    this.redis.off('ready', this.recoverPollers);
  }

  private async registerPollers(): Promise<void> {
    await this.queue.setGlobalConcurrency(1);
    const job = {
      name: 'poll-postgres',
      data: {},
      opts: { removeOnComplete: 100, removeOnFail: 100 },
    };
    await Promise.all([
      this.queue.upsertJobScheduler('durable-chain-command-poller', { every: 1_000 }, job),
      this.queue.upsertJobScheduler('durable-chain-reconciliation-poller', { every: 10_000 },
        { ...job, name: CHAIN_RECONCILIATION_JOB }),
    ]);
  }
}
