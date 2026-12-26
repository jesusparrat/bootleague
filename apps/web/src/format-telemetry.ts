import type { SessionTelemetry } from "./api.ts";

export function formatEngineStatus(
  status: string | null | undefined,
  progress: number | null = null,
): string | null {
  if (!status) return null;
  const normalized = status.trim().toLowerCase();
  if (!normalized || normalized === "idle") return null;
  if (normalized === "check") return "Comprobando fuente";
  if (normalized === "prebuf") {
    return progress !== null && progress > 0
      ? `Preparando señal ${Math.round(progress)} %`
      : "Preparando señal";
  }
  if (normalized === "dl") return "Recibiendo señal";
  if (normalized === "buf") return "Esperando buffer";
  if (normalized === "wait") return "Esperando velocidad suficiente";
  if (
    normalized === "err"
    || normalized.startsWith("err ")
    || normalized.startsWith("err:")
    || normalized.startsWith("err;")
  ) {
    return "Error del motor";
  }
  return null;
}

export function formatTelemetry(telemetry: SessionTelemetry | null): string {
  if (!telemetry) return "";
  const parts: string[] = [];
  const statusLabel = formatEngineStatus(telemetry.status, telemetry.progress);
  if (statusLabel) {
    parts.push(statusLabel);
  }
  if (telemetry.peers !== null) {
    parts.push(`${telemetry.peers} ${telemetry.peers === 1 ? "par" : "pares"}`);
  }
  if (telemetry.speedDown !== null) {
    parts.push(`${Math.max(0, Math.round(telemetry.speedDown))} KB/s`);
  }
  return parts.join(" · ");
}