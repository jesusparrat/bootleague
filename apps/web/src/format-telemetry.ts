import type { SessionTelemetry } from "./api.ts";

export function formatTelemetry(telemetry: SessionTelemetry | null): string {
  if (!telemetry) return "";
  const parts: string[] = [];
  if (telemetry.status === "prebuf") {
    parts.push(telemetry.progress !== null && telemetry.progress > 0 ? `Preparando ${Math.round(telemetry.progress)} %` : "Preparando");
  } else if (telemetry.status === "dl") {
    parts.push("Recibiendo señal");
  } else if (telemetry.status) {
    parts.push(telemetry.status);
  }
  if (telemetry.peers !== null) {
    parts.push(`${telemetry.peers} ${telemetry.peers === 1 ? "par" : "pares"}`);
  }
  if (telemetry.speedDown !== null && telemetry.speedDown > 0) {
    parts.push(`${Math.round(telemetry.speedDown)} KB/s`);
  }
  return parts.join(" · ");
}