import type { Incident } from "./diagnostics.ts";
import { sanitizeDetail } from "./diagnostics.ts";

const ACTION_BY_CAUSE: Record<Incident["cause"], string> = {
  no_peers:
    "El motor no encuentra pares: prueba otra fuente del canal o vuelve a intentarlo en unos minutos.",
  engine_error:
    "El motor no responde bien: reinicia el contenedor del motor o elige otra fuente.",
  gateway_session_or_auth:
    "El gateway ha rechazado la sesión: revisa la clave en Ajustes, vuelve a entrar o espera si hay muchas reproducciones a la vez.",
  player_error:
    "El reproductor no ha podido seguir el directo: prueba otra fuente, recarga la página o cambia de red.",
  unknown:
    "No ha llegado vídeo estable: prueba otra fuente o pulsa Reintentar.",
};

/**
 * Una frase clara para el escenario, con el detalle saneado si aporta contexto.
 */
export function stageDiagnosisMessage(incident: Incident | null, fallbackMessage: string): string {
  const base = incident ? ACTION_BY_CAUSE[incident.cause] : fallbackMessage.trim();
  if (!incident?.detail) return base || ACTION_BY_CAUSE.unknown;
  const detail = sanitizeDetail(incident.detail);
  if (!detail || base.includes(detail)) return base;
  return `${base} (${detail})`;
}