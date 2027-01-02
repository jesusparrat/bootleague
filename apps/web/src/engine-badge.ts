import { dom } from "./dom.ts";
import { fetchWithTimeout, type FetchLike } from "./net-retry.ts";
import type { SessionRole } from "./session-role.ts";

const HEALTH_POLL_INTERVAL_MS = 10_000;
const HEALTH_TIMEOUT_MS = 6_000;

export type EngineBadgeController = {
  setRole(role: SessionRole | null): void;
  stop(): void;
  isActive(): boolean;
};

export type EngineBadgeControllerOptions = {
  target?: { textContent: string | null };
  fetch?: FetchLike;
  getAuthHeader?: () => string | null;
  pollIntervalMs?: number;
  timeoutMs?: number;
  doc?: Pick<Document, "hidden" | "addEventListener" | "removeEventListener">;
  win?: Pick<Window, "addEventListener" | "removeEventListener">;
};

/**
 * Controla la consulta periódica de `/health` exclusivamente cuando la sesión
 * confirmada tiene rol `admin`. En sesiones `lector` o sin autenticar nunca
 * lanza peticiones a `/health` (evitando 404 en el listener público).
 */
export function createEngineBadgeController(
  opts: EngineBadgeControllerOptions = {},
): EngineBadgeController {
  const fetchImpl: FetchLike = opts.fetch ?? ((input, init) => fetch(input, init));
  const pollIntervalMs = opts.pollIntervalMs ?? HEALTH_POLL_INTERVAL_MS;
  const timeoutMs = opts.timeoutMs ?? HEALTH_TIMEOUT_MS;
  const doc = opts.doc ?? (typeof document !== "undefined" ? document : undefined);
  const win = opts.win ?? (typeof window !== "undefined" ? window : undefined);
  const getTarget = () => opts.target ?? dom.engine;

  let active = false;
  let inFlight = false;
  let generation = 0;
  let intervalId: ReturnType<typeof setInterval> | null = null;

  async function refreshEngine(gen: number): Promise<void> {
    if (!active || inFlight || gen !== generation) return;
    inFlight = true;
    try {
      const authHeader = opts.getAuthHeader?.();
      const response = await fetchWithTimeout(
        fetchImpl,
        "/health",
        authHeader
          ? { credentials: "same-origin", headers: { authorization: authHeader } }
          : { credentials: "same-origin" },
        timeoutMs,
      );
      if (!active || gen !== generation) return;
      if (!response.ok) {
        getTarget().textContent = "Motor sin respuesta";
        return;
      }
      const body = await response.json() as { engine?: { ok?: boolean; version?: string | null } };
      if (!active || gen !== generation) return;
      getTarget().textContent = body.engine?.ok
        ? `Motor en línea, ${body.engine.version ?? "sin versión"}`
        : "Motor sin respuesta";
    } catch {
      if (active && gen === generation) {
        getTarget().textContent = "Motor sin respuesta";
      }
    } finally {
      inFlight = false;
    }
  }

  const onVisibilityChange = () => {
    if (active && doc && !doc.hidden) {
      void refreshEngine(generation);
    }
  };

  const onOnline = () => {
    if (active) {
      void refreshEngine(generation);
    }
  };

  function start(): void {
    if (active) return;
    active = true;
    generation += 1;
    const gen = generation;
    void refreshEngine(gen);
    intervalId = setInterval(() => {
      if (!active || (doc && doc.hidden)) return;
      void refreshEngine(gen);
    }, pollIntervalMs);
    doc?.addEventListener("visibilitychange", onVisibilityChange);
    win?.addEventListener("online", onOnline);
  }

  function stop(): void {
    if (!active && intervalId === null) return;
    active = false;
    generation += 1;
    if (intervalId !== null) {
      clearInterval(intervalId);
      intervalId = null;
    }
    doc?.removeEventListener("visibilitychange", onVisibilityChange);
    win?.removeEventListener("online", onOnline);
  }

  return {
    setRole(role) {
      if (role === "admin") {
        start();
      } else {
        stop();
      }
    },
    stop,
    isActive() {
      return active;
    },
  };
}
