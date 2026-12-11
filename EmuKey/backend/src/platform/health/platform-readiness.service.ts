// Tổng hợp kết quả kiểm tra các phụ thuộc hạ tầng của backend.
import { withDeadline } from '../lifecycle/with-deadline.js';

const PROBE_TIMEOUT_MS = 3_000;
const CACHE_TTL_MS = 3_000;

export interface ReadinessProbe {
  readonly name: string;
  check(signal?: AbortSignal): Promise<void>;
}

export interface ReadinessResult {
  status: 'ok' | 'degraded';
  dependencies: Record<string, 'up' | 'down'>;
}

/** Gom các probe thành kết quả readiness dùng chung cho API. */
export class PlatformReadinessService {
  private readonly activeProbes = new Map<ReadinessProbe, Promise<void>>();
  private inFlight: Promise<ReadinessResult> | undefined;
  private cache?: { result: ReadinessResult; expiresAt: number };

  constructor(private readonly probes: readonly ReadinessProbe[]) {}

  /** Kiểm tra quyền truy cập hiện tại theo thiết bị đã liên kết. */
  check(): Promise<ReadinessResult> {
    if (this.cache && performance.now() < this.cache.expiresAt) {
      return Promise.resolve(this.cache.result);
    }

    return this.inFlight ??= this.runChecks().then((result) => {
      this.cache = { result, expiresAt: performance.now() + CACHE_TTL_MS };
      return result;
    }).finally(() => {
      this.inFlight = undefined;
    });
  }

  private async runChecks(): Promise<ReadinessResult> {
    const results = await Promise.all(
      this.probes.map(async (probe) => {
        try {
          await this.checkProbe(probe);
          return [probe.name, 'up'] as const;
        } catch {
          return [probe.name, 'down'] as const;
        }
      }),
    );
    const dependencies = Object.fromEntries(results);
    const status = results.every(([, result]) => result === 'up')
      ? 'ok'
      : 'degraded';

    return { status, dependencies };
  }

  private checkProbe(probe: ReadinessProbe): Promise<void> {
    const active = this.activeProbes.get(probe);
    if (active) return active;

    // Some clients cannot abort a pending operation. Reuse it until it settles.
    const check = withDeadline(
      (signal) => Promise.resolve().then(() => probe.check(signal)).finally(() => {
        this.activeProbes.delete(probe);
      }),
      PROBE_TIMEOUT_MS,
      'READINESS_PROBE_TIMEOUT',
    );
    this.activeProbes.set(probe, check);
    return check;
  }
}
