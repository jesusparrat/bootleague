export type LogoLoadPriority = "visible" | "normal";

export type LogoLoadOptions = {
  priority?: LogoLoadPriority;
};

export type LogoLoadResult =
  | { status: "ok"; objectUrl: string }
  | { status: "rate_limited" }
  | { status: "aborted" }
  | { status: "error" };

export type LogoLoaderOptions = {
  fetchLogo: (url: string, signal?: AbortSignal) => Promise<Blob>;
  maxEntries?: number;
  maxConcurrent?: number;
  defaultRateLimitCooldownMs?: number;
  minRateLimitCooldownMs?: number;
  maxRateLimitCooldownMs?: number;
  now?: () => number;
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
};

export type LogoLoader = {
  load(rawUrl: string, signal?: AbortSignal, options?: LogoLoadOptions): Promise<string | null>;
  loadResult(rawUrl: string, signal?: AbortSignal, options?: LogoLoadOptions): Promise<LogoLoadResult>;
  revoke(rawUrl: string): void;
  clear(): void;
  dispose(): void;
  size(): number;
  rateLimitedUntil(): number;
  isRateLimited(): boolean;
  onRateLimitClear(listener: () => void): () => void;
};

export const DEFAULT_LOGO_CACHE_SIZE = 64;
export const DEFAULT_LOGO_MAX_CONCURRENT = 3;
export const DEFAULT_LOGO_RATE_LIMIT_COOLDOWN_MS = 15_000;
const MIN_LOGO_RATE_LIMIT_COOLDOWN_MS = 2_000;
const MAX_LOGO_RATE_LIMIT_COOLDOWN_MS = 120_000;

function normalizeLogoUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username !== "" || parsed.password !== "") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function readRateLimitError(error: unknown): { is429: boolean; retryAfterSec?: number } {
  if (!error || typeof error !== "object") return { is429: false };
  const record = error as { status?: unknown; retryAfterSec?: unknown };
  if (record.status !== 429) return { is429: false };
  const retryAfterSec = typeof record.retryAfterSec === "number" && Number.isFinite(record.retryAfterSec)
    ? record.retryAfterSec
    : undefined;
  return { is429: true, retryAfterSec };
}

/**
 * Carga logos de canal mediante fetch autenticado al gateway (/v1/logo),
 * devuelve blob: URLs y mantiene:
 * - caché LRU acotada con retención activa (no revoca logos visibles en el DOM),
 * - cola global acotada (máx. 3 en vuelo) con prioridad para elementos visibles,
 * - deduplicación tanto en cola como en vuelo y cancelación limpia al abortar,
 * - backoff global ante HTTP 429 respetando Retry-After sin tormentas de reintentos.
 */
export function createLogoLoader(opts: LogoLoaderOptions): LogoLoader {
  const maxEntries = Math.max(1, opts.maxEntries ?? DEFAULT_LOGO_CACHE_SIZE);
  const maxConcurrent = Math.max(1, opts.maxConcurrent ?? DEFAULT_LOGO_MAX_CONCURRENT);
  const defaultCooldownMs = Math.max(0, opts.defaultRateLimitCooldownMs ?? DEFAULT_LOGO_RATE_LIMIT_COOLDOWN_MS);
  const minCooldownMs = Math.max(0, opts.minRateLimitCooldownMs ?? MIN_LOGO_RATE_LIMIT_COOLDOWN_MS);
  const maxCooldownMs = Math.max(minCooldownMs, opts.maxRateLimitCooldownMs ?? MAX_LOGO_RATE_LIMIT_COOLDOWN_MS);
  const now = opts.now ?? (() => Date.now());
  const createUrl = opts.createObjectURL ?? ((blob: Blob) => URL.createObjectURL(blob));
  const revokeUrl = opts.revokeObjectURL ?? ((url: string) => URL.revokeObjectURL(url));

  type CacheEntry = {
    objectUrl: string;
    activeRefs: number;
  };

  type TaskOutcome =
    | { status: "ok"; entry: CacheEntry }
    | { status: "rate_limited" }
    | { status: "aborted" }
    | { status: "error" };

  type TaskEntry = {
    key: string;
    priority: LogoLoadPriority;
    state: "queued" | "running" | "done";
    controller: AbortController;
    subscribers: number;
    retainers: Set<(entry: CacheEntry) => void>;
    resolve: (outcome: TaskOutcome) => void;
    promise: Promise<TaskOutcome>;
  };

  const cache = new Map<string, CacheEntry>();
  const tasks = new Map<string, TaskEntry>();
  const queue: TaskEntry[] = [];
  const rateLimitClearListeners = new Set<() => void>();
  let activeCount = 0;
  let rateLimitedUntilMs = 0;
  let cooldownTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  function touch(key: string, entry: CacheEntry): void {
    cache.delete(key);
    cache.set(key, entry);
  }

  function retain(entry: CacheEntry, signal?: AbortSignal): void {
    if (!signal || signal.aborted || disposed) return;
    entry.activeRefs += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      signal.removeEventListener("abort", release);
      entry.activeRefs = Math.max(0, entry.activeRefs - 1);
      if (!disposed) {
        evictIfNeeded();
      }
    };
    signal.addEventListener("abort", release, { once: true });
  }

  function evictIfNeeded(): void {
    if (cache.size <= maxEntries) return;
    for (const [key, entry] of cache) {
      if (cache.size <= maxEntries) break;
      if (entry.activeRefs > 0) continue;
      cache.delete(key);
      revokeUrl(entry.objectUrl);
    }
  }

  function clear(): void {
    for (const entry of cache.values()) {
      revokeUrl(entry.objectUrl);
    }
    cache.clear();
  }

  function isRateLimited(): boolean {
    return now() < rateLimitedUntilMs;
  }

  function clearCooldownTimer(): void {
    if (cooldownTimer !== null) {
      clearTimeout(cooldownTimer);
      cooldownTimer = null;
    }
  }

  function scheduleCooldownClear(): void {
    clearCooldownTimer();
    const delayMs = Math.max(0, rateLimitedUntilMs - now());
    cooldownTimer = setTimeout(() => {
      cooldownTimer = null;
      if (disposed) return;
      if (isRateLimited()) {
        scheduleCooldownClear();
        return;
      }
      for (const listener of [...rateLimitClearListeners]) {
        try {
          listener();
        } catch {
          // Un listener fallido no debe impedir la recuperación de otros.
        }
      }
    }, delayMs);
  }

  function recordRateLimit(retryAfterSec?: number): void {
    const rawMs = retryAfterSec !== undefined ? retryAfterSec * 1000 : defaultCooldownMs;
    const clampedMs = Math.min(maxCooldownMs, Math.max(minCooldownMs, rawMs));
    const until = now() + clampedMs;
    if (until > rateLimitedUntilMs) {
      rateLimitedUntilMs = until;
    }
    scheduleCooldownClear();
    // Drena la cola pendiente sin disparar más peticiones durante el enfriamiento.
    while (queue.length > 0) {
      const queued = queue.shift()!;
      if (queued.state !== "queued") continue;
      queued.state = "done";
      queued.retainers.clear();
      if (tasks.get(queued.key) === queued) {
        tasks.delete(queued.key);
      }
      queued.resolve({ status: "rate_limited" });
    }
  }

  function removeFromQueue(task: TaskEntry): void {
    const idx = queue.indexOf(task);
    if (idx !== -1) queue.splice(idx, 1);
  }

  function enqueueTask(task: TaskEntry): void {
    if (task.priority === "visible") {
      // Inserta detrás de otros elementos visibles pero delante de los "normal".
      let insertAt = queue.length;
      for (let i = 0; i < queue.length; i += 1) {
        if (queue[i]!.priority !== "visible") {
          insertAt = i;
          break;
        }
      }
      queue.splice(insertAt, 0, task);
    } else {
      queue.push(task);
    }
  }

  function promoteQueuedTask(task: TaskEntry): void {
    if (task.state !== "queued" || task.priority === "visible") return;
    task.priority = "visible";
    removeFromQueue(task);
    enqueueTask(task);
  }

  function pumpQueue(): void {
    if (disposed || isRateLimited()) return;
    while (activeCount < maxConcurrent && queue.length > 0) {
      const task = queue.shift()!;
      if (task.state !== "queued") continue;
      if (disposed || task.controller.signal.aborted) {
        task.state = "done";
        task.retainers.clear();
        if (tasks.get(task.key) === task) tasks.delete(task.key);
        task.resolve({ status: "aborted" });
        continue;
      }
      if (isRateLimited()) {
        task.state = "done";
        task.retainers.clear();
        if (tasks.get(task.key) === task) tasks.delete(task.key);
        task.resolve({ status: "rate_limited" });
        continue;
      }
      runTask(task);
    }
  }

  function runTask(task: TaskEntry): void {
    task.state = "running";
    activeCount += 1;
    void (async () => {
      try {
        const blob = await opts.fetchLogo(task.key, task.controller.signal);
        if (disposed || task.controller.signal.aborted) {
          task.resolve({ status: "aborted" });
          return;
        }
        if (blob.size === 0) {
          task.resolve({ status: "error" });
          return;
        }
        const objectUrl = createUrl(blob);
        if (disposed || task.controller.signal.aborted) {
          revokeUrl(objectUrl);
          task.resolve({ status: "aborted" });
          return;
        }
        const existing = cache.get(task.key);
        if (existing && existing.objectUrl !== objectUrl && existing.activeRefs === 0) {
          revokeUrl(existing.objectUrl);
        }
        const cacheEntry: CacheEntry = { objectUrl, activeRefs: 0 };
        touch(task.key, cacheEntry);
        for (const onReady of task.retainers) {
          onReady(cacheEntry);
        }
        task.retainers.clear();
        evictIfNeeded();
        task.resolve({ status: "ok", entry: cacheEntry });
      } catch (error) {
        if (disposed || task.controller.signal.aborted) {
          task.resolve({ status: "aborted" });
          return;
        }
        const rateLimit = readRateLimitError(error);
        if (rateLimit.is429) {
          recordRateLimit(rateLimit.retryAfterSec);
          task.resolve({ status: "rate_limited" });
          return;
        }
        task.resolve({ status: "error" });
      } finally {
        task.state = "done";
        task.retainers.clear();
        if (tasks.get(task.key) === task) {
          tasks.delete(task.key);
        }
        activeCount = Math.max(0, activeCount - 1);
        pumpQueue();
      }
    })();
  }

  function getOrCreateTask(key: string, priority: LogoLoadPriority): TaskEntry {
    const existing = tasks.get(key);
    if (existing) {
      if (priority === "visible") {
        promoteQueuedTask(existing);
      }
      return existing;
    }
    const controller = new AbortController();
    let resolveFn!: (outcome: TaskOutcome) => void;
    const promise = new Promise<TaskOutcome>((resolve) => {
      resolveFn = resolve;
    });
    const task: TaskEntry = {
      key,
      priority,
      state: "queued",
      controller,
      subscribers: 0,
      retainers: new Set(),
      resolve: resolveFn,
      promise,
    };
    tasks.set(key, task);
    enqueueTask(task);
    pumpQueue();
    return task;
  }

  function cancelTaskIfUnused(task: TaskEntry): void {
    if (task.subscribers > 0 || task.state === "done") return;
    task.controller.abort();
    if (task.state === "queued") {
      removeFromQueue(task);
      task.state = "done";
      task.retainers.clear();
      if (tasks.get(task.key) === task) {
        tasks.delete(task.key);
      }
      task.resolve({ status: "aborted" });
    } else if (tasks.get(task.key) === task) {
      tasks.delete(task.key);
    }
  }

  function loadResult(rawUrl: string, signal?: AbortSignal, options?: LogoLoadOptions): Promise<LogoLoadResult> {
    if (disposed || signal?.aborted) return Promise.resolve({ status: "aborted" });
    const key = normalizeLogoUrl(rawUrl);
    if (!key) return Promise.resolve({ status: "error" });

    const cached = cache.get(key);
    if (cached) {
      touch(key, cached);
      retain(cached, signal);
      return Promise.resolve({ status: "ok", objectUrl: cached.objectUrl });
    }

    if (isRateLimited()) {
      return Promise.resolve({ status: "rate_limited" });
    }

    const priority: LogoLoadPriority = options?.priority ?? "normal";
    const task = getOrCreateTask(key, priority);
    task.subscribers += 1;

    if (!signal) {
      return task.promise.then((outcome) => {
        task.subscribers = Math.max(0, task.subscribers - 1);
        if (disposed) return { status: "aborted" };
        if (outcome.status === "ok") return { status: "ok", objectUrl: outcome.entry.objectUrl };
        return { status: outcome.status };
      });
    }

    return new Promise<LogoLoadResult>((resolve) => {
      let settled = false;

      const onReady = (cacheEntry: CacheEntry) => {
        retain(cacheEntry, signal);
      };
      task.retainers.add(onReady);

      const finish = (value: LogoLoadResult) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        task.retainers.delete(onReady);
        task.subscribers = Math.max(0, task.subscribers - 1);
        resolve(value);
      };

      const onAbort = () => {
        if (settled) return;
        finish({ status: "aborted" });
        cancelTaskIfUnused(task);
      };

      signal.addEventListener("abort", onAbort, { once: true });

      void task.promise.then((outcome) => {
        if (disposed || signal.aborted) {
          finish({ status: "aborted" });
          return;
        }
        if (outcome.status === "ok") {
          finish({ status: "ok", objectUrl: outcome.entry.objectUrl });
          return;
        }
        finish({ status: outcome.status });
      });
    });
  }

  return {
    load(rawUrl, signal, options) {
      return loadResult(rawUrl, signal, options).then((res) => (res.status === "ok" ? res.objectUrl : null));
    },

    loadResult,

    revoke(rawUrl) {
      const key = normalizeLogoUrl(rawUrl);
      if (!key) return;
      const entry = cache.get(key);
      if (!entry) return;
      cache.delete(key);
      revokeUrl(entry.objectUrl);
    },

    clear,

    dispose() {
      disposed = true;
      clearCooldownTimer();
      rateLimitClearListeners.clear();
      queue.length = 0;
      for (const task of tasks.values()) {
        task.controller.abort();
        task.state = "done";
        task.retainers.clear();
        task.resolve({ status: "aborted" });
      }
      tasks.clear();
      clear();
    },

    size() {
      return cache.size;
    },

    rateLimitedUntil() {
      return rateLimitedUntilMs;
    },

    isRateLimited,

    onRateLimitClear(listener) {
      if (disposed) return () => {};
      rateLimitClearListeners.add(listener);
      return () => {
        rateLimitClearListeners.delete(listener);
      };
    },
  };
}
