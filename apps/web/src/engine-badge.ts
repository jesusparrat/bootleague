import { dom } from "./dom.ts";
import { fetchWithTimeout } from "./net-retry.ts";

const HEALTH_POLL_INTERVAL_MS = 10_000;
const HEALTH_TIMEOUT_MS = 6_000;

let inFlight = false;

export function startEngineBadgeRefresh(): void {
  void refreshEngine();
  setInterval(() => {
    if (typeof document !== "undefined" && document.hidden) return;
    void refreshEngine();
  }, HEALTH_POLL_INTERVAL_MS);

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) void refreshEngine();
    });
  }
  if (typeof window !== "undefined") {
    window.addEventListener("online", () => {
      void refreshEngine();
    });
  }
}

async function refreshEngine(): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  try {
    const response = await fetchWithTimeout(
      (input, init) => fetch(input, init),
      "/health",
      { credentials: "same-origin" },
      HEALTH_TIMEOUT_MS,
    );
    if (!response.ok) {
      dom.engine.textContent = "Motor sin respuesta";
      return;
    }
    const body = await response.json() as { engine?: { ok?: boolean; version?: string | null } };
    dom.engine.textContent = body.engine?.ok
      ? `Motor en línea, ${body.engine.version ?? "sin versión"}`
      : "Motor sin respuesta";
  } catch {
    dom.engine.textContent = "Motor sin respuesta";
  } finally {
    inFlight = false;
  }
}