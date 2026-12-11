// Khởi động worker và xử lý vòng đời của tiến trình nền.
import { startTelemetry } from '../../platform/observability/instrumentation.js';
import { waitForShutdown } from '../../platform/lifecycle/wait-for-shutdown.js';
import type { INestApplicationContext } from '@nestjs/common';

const telemetry = await startTelemetry(process.env);
const { Logger } = await import('@nestjs/common');
const { createWorkerContext } = await import('./create-worker-context.js');
const { createWorkerShutdown } = await import('./create-worker-shutdown.js');
const logger = new Logger('WorkerBootstrap');

let context: INestApplicationContext | undefined;
try {
  context = await createWorkerContext();
  logger.log({ event: 'worker.started' });
  await waitForShutdown();
} finally {
  const failures = await createWorkerShutdown(context, telemetry)();
  if (failures.length > 0) {
    logger.error({ event: 'worker.shutdown.failed', stages: failures });
    process.exit(1);
  }
}
