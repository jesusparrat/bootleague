import {
  CatalogError,
  normalizeAceId,
  recordSourceHealth,
  type Catalog,
  type ReportSourceHealthResponse,
} from "@bootlyga/domain";
import type { CatalogStore } from "./catalogStore.ts";
import type { Clock } from "./clock.ts";
import { log } from "./log.ts";

export const DEFAULT_HEALTH_DEBOUNCE_MS = 15_000;
export const DEFAULT_FAILURE_COOLDOWN_MS = 30_000;
export const DEFAULT_FAILURE_COOLDOWN_THRESHOLD = 2;

type PendingUpdate =
  | { kind: "source"; sourceId: string; ok: boolean; atIso: string }
  | { kind: "ace"; aceId: string; ok: boolean; atIso: string };

type FailureState = {
  consecutive: number;
  cooldownUntil: number;
  lastFailureAt: number;
};

export type HealthTrackerOptions = {
  catalog: CatalogStore;
  clock: Clock;
  debounceMs?: number;
  failureCooldownMs?: number;
  failureCooldownThreshold?: number;
};

export type HealthTracker = {
  recordOpenOutcome(aceId: string, ok: boolean): void;
  reportSource(sourceId: string, ok: boolean, atIso?: string): Promise<ReportSourceHealthResponse>;
  readCatalog(): Promise<Catalog>;
  pruneSources(catalog: Catalog): void;
  failureStateCount(): number;
  flush(): Promise<void>;
  dispose(): Promise<void>;
};

export function createHealthTracker(opts: HealthTrackerOptions): HealthTracker {
  const debounceMs = opts.debounceMs ?? DEFAULT_HEALTH_DEBOUNCE_MS;
  const failureCooldownMs = opts.failureCooldownMs ?? DEFAULT_FAILURE_COOLDOWN_MS;
  const failureCooldownThreshold = opts.failureCooldownThreshold ?? DEFAULT_FAILURE_COOLDOWN_THRESHOLD;

  const pending: PendingUpdate[] = [];
  const failureStates = new Map<string, FailureState>();
  let timer: { cancel(): void } | null = null;
  let flushChain: Promise<void> = Promise.resolve();
  let disposed = false;

  function pruneFailureStates(now: number, liveAceIds?: Set<string>) {
    for (const [key, state] of failureStates) {
      const cooldownExpired = state.cooldownUntil > 0 && now >= state.cooldownUntil;
      const stale = state.cooldownUntil === 0 && now - state.lastFailureAt >= failureCooldownMs;
      const removed = liveAceIds !== undefined && !liveAceIds.has(key);
      if (cooldownExpired || stale || removed) {
        failureStates.delete(key);
      }
    }
  }

  function pruneSources(catalog: Catalog) {
    const liveAceIds = new Set(catalog.sources.map((source) => source.acestreamId));
    pruneFailureStates(opts.clock.now(), liveAceIds);
  }

  function shouldRecord(key: string, ok: boolean, now: number): boolean {
    pruneFailureStates(now);
    if (ok) {
      failureStates.delete(key);
      return true;
    }
    const state = failureStates.get(key) ?? { consecutive: 0, cooldownUntil: 0, lastFailureAt: now };
    if (state.consecutive >= failureCooldownThreshold && now < state.cooldownUntil) {
      return false;
    }
    state.consecutive += 1;
    state.lastFailureAt = now;
    if (state.consecutive >= failureCooldownThreshold) {
      state.cooldownUntil = now + failureCooldownMs;
    }
    failureStates.set(key, state);
    return true;
  }

  function scheduleFlush() {
    if (timer || disposed) return;
    timer = opts.clock.schedule(() => flush(), debounceMs);
  }

  function applyUpdates(base: Catalog, updates: readonly PendingUpdate[]): { catalog: Catalog; changed: boolean } {
    let next = base;
    let changed = false;
    for (const item of updates) {
      if (item.kind === "source") {
        if (!next.sources.some((source) => source.id === item.sourceId)) continue;
        next = recordSourceHealth(next, item.sourceId, item.ok, item.atIso).catalog;
        changed = true;
        continue;
      }
      const matching = next.sources.filter((source) => source.acestreamId === item.aceId);
      for (const source of matching) {
        next = recordSourceHealth(next, source.id, item.ok, item.atIso).catalog;
        changed = true;
      }
    }
    return { catalog: next, changed };
  }

  function flush(): Promise<void> {
    timer?.cancel();
    timer = null;
    if (pending.length === 0) return flushChain;
    const batch = pending.splice(0, pending.length);
    const run = flushChain.then(async () => {
      try {
        const snapshot = await opts.catalog.read();
        pruneSources(snapshot);
        if (!applyUpdates(snapshot, batch).changed) return;
        await opts.catalog.change((current) => {
          const applied = applyUpdates(current, batch);
          return { catalog: applied.catalog, value: undefined };
        });
      } catch (error) {
        // Reencolar el lote delante de los nuevos eventos para no perder mediciones reales.
        pending.unshift(...batch);
        log("warn", "no se pudo guardar salud de fuentes", {
          message: error instanceof Error ? error.message : "error",
        });
        scheduleFlush();
      }
    });
    flushChain = run.then(() => undefined, () => undefined);
    return run;
  }

  async function readCatalog(): Promise<Catalog> {
    await flushChain;
    const base = await opts.catalog.read();
    pruneSources(base);
    if (pending.length === 0) return base;
    return applyUpdates(base, pending).catalog;
  }

  return {
    recordOpenOutcome(aceId, ok) {
      if (ok) return;
      const normalized = normalizeAceId(aceId);
      if (!normalized) return;
      const now = opts.clock.now();
      if (!shouldRecord(normalized, false, now)) return;
      pending.push({
        kind: "ace",
        aceId: normalized,
        ok: false,
        atIso: new Date(now).toISOString(),
      });
      scheduleFlush();
    },

    async reportSource(sourceId, ok, atIso) {
      const now = opts.clock.now();
      if (atIso !== undefined && Number.isNaN(new Date(atIso).getTime())) {
        throw new CatalogError("lastOkAt no es una fecha.");
      }
      const stamp = atIso ?? new Date(now).toISOString();

      const current = await readCatalog();
      const existing = current.sources.find((source) => source.id === sourceId);
      if (!existing) {
        throw new CatalogError("No existe esa fuente.", "not_found");
      }

      if (!shouldRecord(existing.acestreamId, ok, now)) {
        return { catalog: current, source: existing };
      }

      const updated = recordSourceHealth(current, sourceId, ok, stamp);
      pending.push({ kind: "source", sourceId, ok, atIso: stamp });
      scheduleFlush();
      return updated;
    },

    readCatalog,
    pruneSources,
    failureStateCount: () => failureStates.size,
    flush,

    async dispose() {
      disposed = true;
      await flush();
    },
  };
}
