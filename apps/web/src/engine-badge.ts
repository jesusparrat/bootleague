import { dom } from "./dom.ts";

export function startEngineBadgeRefresh(): void {
  void refreshEngine();
  setInterval(() => void refreshEngine(), 10_000);
}

async function refreshEngine(): Promise<void> {
  try {
    const response = await fetch("/health");
    const body = await response.json() as { engine?: { ok?: boolean; version?: string | null } };
    dom.engine.textContent = body.engine?.ok
      ? `Motor en línea, ${body.engine.version ?? "sin versión"}`
      : "Motor sin respuesta";
  } catch {
    dom.engine.textContent = "Motor sin respuesta";
  }
}