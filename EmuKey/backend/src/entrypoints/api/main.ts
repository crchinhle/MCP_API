// Khởi động tiến trình API cùng telemetry và cơ chế tắt có điều phối.
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createShutdownCoordinator } from '../../platform/lifecycle/shutdown-coordinator.js';
import { waitForShutdown } from '../../platform/lifecycle/wait-for-shutdown.js';
import { startTelemetry } from '../../platform/observability/instrumentation.js';

const telemetry = await startTelemetry(process.env);
const { Logger } = await import('@nestjs/common');
const { ConfigService } = await import('@nestjs/config');
const { createApiApplication } = await import('./create-api-application.js');

let app: NestExpressApplication | undefined;
const shutdown = createShutdownCoordinator({
  close: async () => app?.close(),
  flush: () => telemetry.shutdown(),
});

try {
  app = await createApiApplication();
  const config = app.get(ConfigService);
  await app.listen(config.getOrThrow<number>('PORT'), '0.0.0.0');
  await waitForShutdown();
} finally {
  const failures = await shutdown();
  if (failures.length > 0) {
    new Logger('ApiBootstrap').error({ event: 'api.shutdown.failed', stages: failures });
    process.exit(1);
  }
}
