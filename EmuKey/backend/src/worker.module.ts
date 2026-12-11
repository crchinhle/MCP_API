// Lắp ráp các module nghiệp vụ và hạ tầng của tiến trình worker.
import { Module } from '@nestjs/common';
import { LicensingWorkerModule } from './modules/licensing/licensing-worker.module.js';
import { BullModule } from '@nestjs/bullmq';
import { CommerceModule } from './modules/commerce-payment/commerce.module.js';
import { OperationsWorkerModule } from './modules/operations/operations-worker.module.js';
import { ORDER_TIMEOUT_QUEUE, OrderTimeoutProcessor } from './modules/commerce-payment/worker/order-timeout.processor.js';

import { PlatformCoreModule } from './platform/platform-core.module.js';
import { BlockchainModule } from './modules/blockchain/blockchain.module.js';
import { BlockchainWorkerModule } from './modules/blockchain/blockchain-worker.module.js';
import { AssistanceWorkerModule } from './modules/assistance-support/assistance-worker.module.js';

const workerImports =
  process.env.NODE_ENV === 'test'
    ? [BlockchainModule]
    : [BlockchainWorkerModule, CommerceModule, OperationsWorkerModule, LicensingWorkerModule, AssistanceWorkerModule, BullModule.registerQueue({ name: ORDER_TIMEOUT_QUEUE })];

/** Đăng ký các thành phần cần thiết cho các tác vụ nền. */
@Module({
  imports: [PlatformCoreModule, ...workerImports],
  providers: process.env.NODE_ENV === 'test' ? [] : [OrderTimeoutProcessor],
})
export class WorkerModule {}
