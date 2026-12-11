// Lập lịch lấy lệnh và đối soát blockchain trong worker.
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { Redis } from 'ioredis';

import {
  CHAIN_COMMAND_JOB, CHAIN_COMMAND_QUEUE, CHAIN_FAST_JOB, CHAIN_FAST_QUEUE,
  CHAIN_RECONCILIATION_JOB, CHAIN_RECONCILIATION_QUEUE,
} from './chain-command.processor.js';
import { CHAIN_RPC_INDEXER, type ReconciliationIndexer } from '../application/rpc-chain-indexer.service.js';

const DISPATCH_POLL_INTERVAL_MS = 1_000;
const RECONCILIATION_POLL_INTERVAL_MS = 10_000;
const FAST_RECEIPT_POLL_INTERVAL_MS = 1_000;
const RECONCILIATION_SCHEDULER = 'durable-chain-reconciliation-poller';

/** Đăng ký các job định kỳ và quản lý vòng đời lập lịch. */
@Injectable()
export class ChainCommandScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ChainCommandScheduler.name);
  private readonly recoverPollers = () => {
    void this.registerPollers().catch(() => this.logger.error({ event: 'blockchain.pollers.restore.failed' }));
  };

  constructor(
    @InjectQueue(CHAIN_COMMAND_QUEUE) private readonly queue: Queue,
    @InjectQueue(CHAIN_RECONCILIATION_QUEUE) private readonly reconciliationQueue: Queue,
    @InjectQueue(CHAIN_FAST_QUEUE) private readonly fastQueue: Queue,
    private readonly redis: Redis,
    @Inject(CHAIN_RPC_INDEXER) private readonly indexer: ReconciliationIndexer,
  ) {}

  /** Khởi động lịch xử lý và đối soát khi module sẵn sàng. */
  async onModuleInit(): Promise<void> {
    this.redis.on('ready', this.recoverPollers);
    await this.indexer.initialize?.().catch(() => this.logger.warn({ event: 'blockchain.registry.startup_discovery.failed' }));
    await this.registerPollers();
  }

  /** Dừng bộ lập lịch khi worker được tắt. */
  onModuleDestroy(): void {
    this.redis.off('ready', this.recoverPollers);
  }

  private async registerPollers(): Promise<void> {
    await Promise.all([this.queue, this.reconciliationQueue, this.fastQueue].map((queue) => queue.setGlobalConcurrency(1)));
    await Promise.all([
      this.queue.removeJobScheduler(RECONCILIATION_SCHEDULER),
      this.reconciliationQueue.removeJobScheduler('durable-chain-receipt-poller'),
      this.reconciliationQueue.removeJobScheduler('durable-chain-receipt-indexer'),
    ]);
    const job = (name: string) => ({ name, data: {}, opts: { removeOnComplete: 100, removeOnFail: 100 } });
    await Promise.all([
      this.queue.upsertJobScheduler('durable-chain-command-poller', { every: DISPATCH_POLL_INTERVAL_MS }, job(CHAIN_COMMAND_JOB)),
      this.reconciliationQueue.upsertJobScheduler(RECONCILIATION_SCHEDULER, { every: RECONCILIATION_POLL_INTERVAL_MS }, job(CHAIN_RECONCILIATION_JOB)),
      this.fastQueue.upsertJobScheduler('durable-chain-fast-poller', { every: FAST_RECEIPT_POLL_INTERVAL_MS }, job(CHAIN_FAST_JOB)),
    ]);
  }
}
