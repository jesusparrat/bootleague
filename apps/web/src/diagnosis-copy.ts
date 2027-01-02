import type { Incident } from "./diagnostics.ts";
import { sanitizeDetail } from "./diagnostics.ts";
import { DIRECT_HLS_NOT_CONNECTED_MESSAGE } from "./playable-source.ts";
import { AUTO_FAILOVER_BUDGET_MESSAGE } from "./playback-controller.ts";
import type { SessionRole } from "./session-role.ts";

const EXPLICIT_STAGE_ERRORS = new Set([
  DIRECT_HLS_NOT_CONNECTED_MESSAGE,
  "Ninguna fuente de este canal ha respondido.",
  AUTO_FAILOVER_BUDGET_MESSAGE,
]);

export function isExplicitStageError(message: string): boolean {
  return EXPLICIT_STAGE_ERRORS.has(message.trim());
}

const ACTION_BY_CAUSE: Record<Incident["cause"], string> = {
  no_peers:
    "El motor no encuentra pares: prueba otra fuente del canal o vuelve a intentarlo en unos minutos.",
  engine_error:
    "El motor no responde bien: reinicia el contenedor del motor o elige otra fuente.",
  gateway_session_or_auth:
    "El servidor ha rechazado la sesión: revisa la clave en Ajustes, vuelve a entrar o espera si hay muchas reproducciones a la vez.",
  player_error:
    "El reproductor no ha podido seguir el directo: prueba otra fuente, recarga la página o cambia de red.",
  unknown:
    "No ha llegado vídeo estable: prueba otra fuente o pulsa Reintentar.",
};

const READER_ACTION_BY_CAUSE: Record<Incident["cause"], string> = {
  no_peers:
    "Esta fuente no tiene señal disponible ahora mismo. Prueba otra fuente o pulsa Reintentar.",
  engine_error:
    "Esta fuente no responde ahora mismo. Prueba otra fuente o pulsa Reintentar.",
  gateway_session_or_auth:
    "No se ha podido validar el acceso. Vuelve a entrar o reintenta en unos segundos.",
  player_error:
    "No se ha podido seguir el directo. Comprueba tu conexión, prueba otra fuente o pulsa Reintentar.",
  unknown:
    "No ha llegado vídeo estable. Prueba otra fuente o pulsa Reintentar.",
};

/**
 * Una frase clara para el escenario, con el detalle saneado si aporta contexto.
 */
export function stageDiagnosisMessage(
  incident: Incident | null,
  fallbackMessage: string,
  role?: SessionRole | null,
): string {
  const fallback = fallbackMessage.trim();
  if (isExplicitStageError(fallback)) return fallback;
  const table = role === "lector" ? READER_ACTION_BY_CAUSE : ACTION_BY_CAUSE;
  const base = incident ? table[incident.cause] : fallback;
  if (role === "lector") {
    return base || READER_ACTION_BY_CAUSE.unknown;
  }
  if (!incident?.detail) return base || ACTION_BY_CAUSE.unknown;
  const detail = sanitizeDetail(incident.detail);
  if (!detail || base.includes(detail)) return base;
  return `${base} (${detail})`;
}