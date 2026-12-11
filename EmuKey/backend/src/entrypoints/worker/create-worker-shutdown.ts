// Nối các bước dừng worker vào cơ chế điều phối shutdown.
import { WorkerHost } from '@nestjs/bullmq';
import type { INestApplicationContext } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';

import { createShutdownCoordinator } from '../../platform/lifecycle/shutdown-coordinator.js';
import type { TelemetryHandle } from '../../platform/observability/instrumentation.js';

/** Tạo bộ điều phối đóng worker và các tài nguyên gắn với worker. */
export function createWorkerShutdown(
  context: INestApplicationContext | undefined,
  telemetry: TelemetryHandle,
) {
  const workers = new Set(
    context?.get(DiscoveryService).getProviders()
      .map(({ instance }: { instance: unknown }) => instance)
      .filter((instance): instance is WorkerHost => instance instanceof WorkerHost)
      .map((host) => host.worker),
  );

  return createShutdownCoordinator({
    drain: () => Promise.all([...workers].map((worker) => worker.pause())),
    close: async (force) => {
      // Start force-close before Nest's BullMQ hook calls close on the same workers.
      const forced = force ? [...workers].map((worker) => worker.close(true)) : [];
      await Promise.all([...forced, context?.close()]);
    },
    flush: () => telemetry.shutdown(),
  });
}
