// Điều phối những bước cần thực hiện khi tiến trình dừng.
import { withDeadline } from './with-deadline.js';

interface ShutdownOperations {
  drain?: () => Promise<unknown>;
  close: (force: boolean) => Promise<unknown>;
  flush: () => Promise<void>;
}

type ShutdownStage = 'drain' | 'close' | 'telemetry';

/** Gom yêu cầu dừng và thực hiện đóng tài nguyên theo thứ tự. */
export function createShutdownCoordinator(operations: ShutdownOperations) {
  let shutdown: Promise<ShutdownStage[]> | undefined;
  // The API can use the worker's drain budget to finish open HTTP connections.
  const closeTimeoutMs = operations.drain ? 2_000 : 7_000;

  async function run(): Promise<ShutdownStage[]> {
    const failures: ShutdownStage[] = [];
    if (operations.drain) {
      try {
        await withDeadline(operations.drain, 5_000, 'SHUTDOWN_DRAIN_TIMEOUT');
      } catch {
        failures.push('drain');
      }
    }

    try {
      await withDeadline(() => operations.close(failures.length > 0), closeTimeoutMs, 'SHUTDOWN_CLOSE_TIMEOUT');
    } catch {
      failures.push('close');
    }
    try {
      await withDeadline(operations.flush, 1_500, 'SHUTDOWN_TELEMETRY_TIMEOUT');
    } catch {
      failures.push('telemetry');
    }
    return failures;
  }

  return () => shutdown ??= run();
}
