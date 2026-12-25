import type { Clock } from "./clock.ts";

export const DEFAULT_HEALTH_REPORT_THROTTLE_MS = 10_000;

export type HealthReportThrottleOptions = {
  clock: Clock;
  windowMs?: number;
  maxEntries?: number;
};

export type HealthReportThrottle = {
  tryConsume(deviceId: string, sourceId: string): { ok: true } | { ok: false; retryAfterSec: number };
};

export function createHealthReportThrottle(opts: HealthReportThrottleOptions): HealthReportThrottle {
  const windowMs = opts.windowMs ?? DEFAULT_HEALTH_REPORT_THROTTLE_MS;
  const maxEntries = opts.maxEntries ?? 5_000;
  const lastReport = new Map<string, number>();

  function prune(now: number) {
    if (lastReport.size <= maxEntries) return;
    for (const [key, at] of lastReport) {
      if (now - at >= windowMs) lastReport.delete(key);
    }
    while (lastReport.size > maxEntries) {
      const oldest = lastReport.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      lastReport.delete(oldest);
    }
  }

  return {
    tryConsume(deviceId, sourceId) {
      if (windowMs <= 0) return { ok: true };
      const now = opts.clock.now();
      prune(now);
      const key = `${deviceId}\0${sourceId}`;
      const prev = lastReport.get(key);
      if (prev !== undefined && now - prev < windowMs) {
        const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - prev)) / 1000));
        return { ok: false, retryAfterSec };
      }
      lastReport.set(key, now);
      return { ok: true };
    },
  };
}
