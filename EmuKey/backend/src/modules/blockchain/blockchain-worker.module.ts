// Lắp ghép processor và bộ lập lịch xử lý công việc blockchain.
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { BlockchainModule } from './blockchain.module.js';
import {
  ChainCommandProcessor,
  ChainFastProcessor,
  ChainReconciliationProcessor,
  CHAIN_COMMAND_QUEUE,
  CHAIN_FAST_QUEUE,
  CHAIN_RECONCILIATION_QUEUE,
} from './worker/chain-command.processor.js';
import { ChainCommandScheduler } from './worker/chain-command.scheduler.js';

/** Đăng ký các queue và tiến trình gửi lệnh, đối soát trên worker. */
@Module({
  imports: [
    BlockchainModule,
    BullModule.registerQueue({ name: CHAIN_COMMAND_QUEUE }, { name: CHAIN_RECONCILIATION_QUEUE }, { name: CHAIN_FAST_QUEUE }),
  ],
  providers: [ChainCommandProcessor, ChainReconciliationProcessor, ChainFastProcessor, ChainCommandScheduler],
})
export class BlockchainWorkerModule {}
