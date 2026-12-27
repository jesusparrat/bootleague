import { randomUUID } from "node:crypto";
import {
  importM3u,
  type Catalog,
  type M3uSourceRecord,
  type RefreshM3uSourceResponse,
  type UpsertM3uSourceRequest,
} from "@bootleague/domain";
import type { Clock } from "./clock.ts";
import { HttpError } from "./errors.ts";
import { log } from "./log.ts";
import {
  MAX_M3U_SOURCE_NAME_LEN,
  MAX_M3U_SOURCES,
  sanitizeM3uSourceGroups,
  validateM3uSourceUrl,
  validateRefreshIntervalMinutes,
  type M3uSourcesStore,
} from "./m3uSourcesStore.ts";
import { validateM3uImport } from "./payloads.ts";
import { SafeFetchError, safeFetchText, type SafeFetchOptions, type SafeFetchResult } from "./safeFetch.ts";

export type M3uSourceFetcher = (url: string, options?: SafeFetchOptions) => Promise<SafeFetchResult>;

export type M3uSourcesManagerOptions = {
  store: M3uSourcesStore;
  clock: Clock;
  mutateCatalog<T>(fn: (current: Catalog) => { catalog: Catalog; value: T }): Promise<T>;
  fetchText?: M3uSourceFetcher;
  fetchOptions?: SafeFetchOptions;
};

export type M3uSourcesManager = {
  start(): Promise<void>;
  list(): Promise<M3uSourceRecord[]>;
  create(input: UpsertM3uSourceRequest): Promise<M3uSourceRecord>;
  update(id: string, input: UpsertM3uSourceRequest): Promise<M3uSourceRecord>;
  remove(id: string): Promise<void>;
  refresh(id: string): Promise<RefreshM3uSourceResponse>;
  dispose(): Promise<void>;
};

const MAX_ERROR_LEN = 200;

function sanitizeErrorMessage(error: unknown): string {
  if (error instanceof SafeFetchError) return error.message.slice(0, MAX_ERROR_LEN);
  if (error instanceof HttpError) return error.message.slice(0, MAX_ERROR_LEN);
  if (error instanceof Error) return error.message.slice(0, MAX_ERROR_LEN);
  return "No se ha podido actualizar la fuente M3U.";
}

function validateSourceInput(input: UpsertM3uSourceRequest): {
  name: string;
  url: string;
  groups: string[];
  refreshIntervalMinutes: number | null;
} {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length < 1 || name.length > MAX_M3U_SOURCE_NAME_LEN) {
    throw new HttpError(400, `El nombre tiene que tener entre 1 y ${MAX_M3U_SOURCE_NAME_LEN} caracteres.`);
  }
  const url = validateM3uSourceUrl(typeof input.url === "string" ? input.url : "");
  const groups = sanitizeM3uSourceGroups(input.groups);
  const refreshIntervalMinutes = validateRefreshIntervalMinutes(input.refreshIntervalMinutes);
  return { name, url, groups, refreshIntervalMinutes };
}

export function createM3uSourcesManager(options: M3uSourcesManagerOptions): M3uSourcesManager {
  const { store, clock, mutateCatalog } = options;
  const fetchText = options.fetchText ?? safeFetchText;
  const timers = new Map<string, { cancel(): void }>();
  const inFlight = new Map<string, Promise<RefreshM3uSourceResponse>>();
  const activeAborts = new Map<string, AbortController>();
  const generations = new Map<string, number>();
  const sourceQueues = new Map<string, Promise<void>>();
  let disposed = false;

  class StaleRefreshError extends Error {
    readonly status: number;
    readonly code: string;

    constructor(status: number, message: string, code: string) {
      super(message);
      this.name = "StaleRefreshError";
      this.status = status;
      this.code = code;
    }
  }

  function getGeneration(id: string): number {
    return generations.get(id) ?? 0;
  }

  function bumpGeneration(id: string): number {
    const next = getGeneration(id) + 1;
    generations.set(id, next);
    return next;
  }

  function abortFetch(id: string): void {
    const controller = activeAborts.get(id);
    if (!controller) return;
    controller.abort();
  }

  function buildFetchOptions(controller: AbortController): SafeFetchOptions {
    const base = options.fetchOptions;
    if (!base?.signal) {
      return { ...base, signal: controller.signal };
    }
    return { ...base, signal: AbortSignal.any([base.signal, controller.signal]) };
  }

  async function runSourceExclusive<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = sourceQueues.get(id) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => gate);
    sourceQueues.set(id, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (sourceQueues.get(id) === tail) {
        sourceQueues.delete(id);
      }
    }
  }

  function cancelTimer(id: string): void {
    const existing = timers.get(id);
    if (!existing) return;
    existing.cancel();
    timers.delete(id);
  }

  function scheduleSource(source: M3uSourceRecord): void {
    cancelTimer(source.id);
    if (disposed || source.refreshIntervalMinutes === null) return;
    const delayMs = source.refreshIntervalMinutes * 60_000;
    const handle = clock.schedule(() => {
      timers.delete(source.id);
      if (disposed) return;
      return refreshInternal(source.id, true).catch((error: unknown) => {
        if (error instanceof HttpError && (error.code === "source_stale" || error.code === "source_not_found")) {
          return;
        }
        log("warn", "fallo en actualización programada de fuente m3u", {
          id: source.id,
          message: sanitizeErrorMessage(error),
        });
      });
    }, delayMs);
    timers.set(source.id, handle);
  }

  async function refreshInternal(id: string, isScheduled: boolean): Promise<RefreshM3uSourceResponse> {
    const running = inFlight.get(id);
    if (running) return running;

    const promise = (async (): Promise<RefreshM3uSourceResponse> => {
      const { target, expectedGeneration } = await runSourceExclusive(id, async () => {
        const all = await store.read();
        const found = all.find((item) => item.id === id);
        if (!found) throw new HttpError(404, "No existe esa fuente M3U.", "source_not_found");
        return { target: found, expectedGeneration: getGeneration(id) };
      });

      const nowIso = new Date(clock.now()).toISOString();
      const controller = new AbortController();
      activeAborts.set(id, controller);
      try {
        let fetched: SafeFetchResult;
        try {
          fetched = await fetchText(target.url, buildFetchOptions(controller));
        } finally {
          if (activeAborts.get(id) === controller) {
            activeAborts.delete(id);
          }
        }

        const published = await runSourceExclusive(id, async () => {
          if (getGeneration(id) !== expectedGeneration) {
            const current = await store.read();
            if (!current.some((item) => item.id === id)) {
              throw new StaleRefreshError(404, "No existe esa fuente M3U.", "source_not_found");
            }
            throw new StaleRefreshError(
              409,
              "La fuente M3U se ha modificado mientras se actualizaba.",
              "source_stale",
            );
          }

          const currentSources = await store.read();
          if (!currentSources.some((item) => item.id === id)) {
            throw new StaleRefreshError(404, "No existe esa fuente M3U.", "source_not_found");
          }

          validateM3uImport(fetched.body, { groups: target.groups });
          const imported = await mutateCatalog((current) => {
            const result = importM3u(current, fetched.body, { groups: target.groups });
            return { catalog: result.catalog, value: result };
          });

          const updatedSource = await store.change((sources) => {
            const existing = sources.find((item) => item.id === id);
            if (!existing) throw new StaleRefreshError(404, "No existe esa fuente M3U.", "source_not_found");
            const updated: M3uSourceRecord = {
              ...existing,
              lastRefreshedAt: nowIso,
              lastStatus: "ok",
              lastError: null,
              lastAddedChannels: imported.addedChannels,
              lastAddedSources: imported.addedSources,
              lastSkipped: imported.skipped,
              updatedAt: nowIso,
            };
            return {
              sources: sources.map((item) => (item.id === id ? updated : item)),
              value: updated,
            };
          });

          if (!disposed) scheduleSource(updatedSource);
          return {
            source: updatedSource,
            catalog: imported.catalog,
            addedChannels: imported.addedChannels,
            addedSources: imported.addedSources,
            skipped: imported.skipped,
          };
        });

        return published;
      } catch (error) {
        if (error instanceof StaleRefreshError) {
          throw new HttpError(error.status, error.message, error.code);
        }

        const message = sanitizeErrorMessage(error);
        let updatedSource: M3uSourceRecord | null = null;
        try {
          updatedSource = await runSourceExclusive(id, async () => {
            if (getGeneration(id) !== expectedGeneration) return null;
            return store.change((sources) => {
              const existing = sources.find((item) => item.id === id);
              if (!existing) return { sources, value: null };
              const updated: M3uSourceRecord = {
                ...existing,
                lastRefreshedAt: nowIso,
                lastStatus: "error",
                lastError: message,
                updatedAt: nowIso,
              };
              return {
                sources: sources.map((item) => (item.id === id ? updated : item)),
                value: updated,
              };
            });
          });
        } catch {
          // Si falla la persistencia del error, no enmascaramos el error original.
        }
        if (updatedSource && !disposed) scheduleSource(updatedSource);
        if (isScheduled) throw error;
        if (error instanceof HttpError) throw error;
        if (error instanceof SafeFetchError) {
          const status = error.code === "invalid_url" || error.code === "protocol_not_allowed" || error.code === "credentials_not_allowed"
            ? 400
            : 502;
          throw new HttpError(status, message, error.code);
        }
        throw new HttpError(502, message);
      }
    })();

    inFlight.set(id, promise);
    try {
      return await promise;
    } finally {
      inFlight.delete(id);
    }
  }

  return {
    async start() {
      const sources = await store.read();
      for (const source of sources) {
        scheduleSource(source);
      }
    },

    list() {
      return store.read();
    },

    async create(input) {
      const clean = validateSourceInput(input);
      const nowIso = new Date(clock.now()).toISOString();
      const record = await store.change((sources) => {
        if (sources.length >= MAX_M3U_SOURCES) {
          throw new HttpError(400, `Demasiadas fuentes M3U guardadas (máximo ${MAX_M3U_SOURCES}).`);
        }
        const created: M3uSourceRecord = {
          id: randomUUID(),
          name: clean.name,
          url: clean.url,
          groups: clean.groups,
          refreshIntervalMinutes: clean.refreshIntervalMinutes,
          lastRefreshedAt: null,
          lastStatus: "never",
          lastError: null,
          lastAddedChannels: 0,
          lastAddedSources: 0,
          lastSkipped: 0,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        return { sources: [...sources, created], value: created };
      });
      scheduleSource(record);
      return record;
    },

    async update(id, input) {
      const clean = validateSourceInput(input);
      const nowIso = new Date(clock.now()).toISOString();
      return runSourceExclusive(id, async () => {
        const record = await store.change((sources) => {
          const existing = sources.find((item) => item.id === id);
          if (!existing) throw new HttpError(404, "No existe esa fuente M3U.");
          bumpGeneration(id);
          const updated: M3uSourceRecord = {
            ...existing,
            name: clean.name,
            url: clean.url,
            groups: clean.groups,
            refreshIntervalMinutes: clean.refreshIntervalMinutes,
            updatedAt: nowIso,
          };
          return {
            sources: sources.map((item) => (item.id === id ? updated : item)),
            value: updated,
          };
        });
        abortFetch(id);
        scheduleSource(record);
        return record;
      });
    },

    async remove(id) {
      await runSourceExclusive(id, async () => {
        await store.change((sources) => {
          if (!sources.some((item) => item.id === id)) {
            throw new HttpError(404, "No existe esa fuente M3U.");
          }
          bumpGeneration(id);
          return {
            sources: sources.filter((item) => item.id !== id),
            value: undefined,
          };
        });
        cancelTimer(id);
        abortFetch(id);
      });
    },

    refresh(id) {
      return refreshInternal(id, false);
    },

    async dispose() {
      disposed = true;
      for (const timer of timers.values()) {
        timer.cancel();
      }
      timers.clear();
      for (const controller of activeAborts.values()) {
        controller.abort();
      }
      await Promise.allSettled([...inFlight.values()]);
    },
  };
}
