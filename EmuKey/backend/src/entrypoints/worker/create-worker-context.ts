// Lắp ráp context NestJS và tài nguyên riêng cho tiến trình worker.
import { Global, Module, type INestApplicationContext } from '@nestjs/common';
import { DiscoveryModule, NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';

import { USE_WORKER_POOL } from '../../platform/database/database-pool.js';
import { WorkerModule } from '../../worker.module.js';

/** Cung cấp cấu hình tài nguyên đặc thù cho tiến trình worker. */
@Global()
@Module({
  imports: [WorkerModule, DiscoveryModule],
  providers: [{ provide: USE_WORKER_POOL, useValue: true }],
  exports: [USE_WORKER_POOL],
})
class WorkerRuntimeModule {}

export interface CreateWorkerContextOptions {
  logger?: false;
}

/** Khởi tạo context NestJS cho tác vụ nền không cần máy chủ HTTP. */
export async function createWorkerContext(
  options: CreateWorkerContextOptions = {},
): Promise<INestApplicationContext> {
  const loggingOptions =
    options.logger === false
      ? ({ logger: false } as const)
      : ({ bufferLogs: true } as const);
  const context = await NestFactory.createApplicationContext(
    WorkerRuntimeModule,
    { abortOnError: false, ...loggingOptions },
  );
  if (options.logger !== false) {
    context.useLogger(context.get(Logger));
  }
  return context;
}
