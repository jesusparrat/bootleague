import { ApiError } from "./api.ts";
import type { SessionRole } from "./session-role.ts";

const ADMIN_NETWORK_HINT =
  "Sin conexión con el servidor. Si estás fuera de casa, comprueba que Tailscale esté activo y desactiva Retransmisión privada de iCloud en Safari.";
const GUEST_NETWORK_HINT =
  "Sin conexión con el servidor. Comprueba tu conexión y reintenta en unos segundos.";
const ADMIN_TIMEOUT_HINT =
  "El servidor tarda demasiado en responder. Comprueba que el equipo de casa esté encendido y Tailscale conectado.";
const GUEST_TIMEOUT_HINT =
  "El servidor tarda demasiado en responder. Comprueba tu conexión y reintenta en unos segundos.";

export function shouldClearTokenOnCatalogError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

export function isRecoverableCatalogError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.status === 0
    || error.status === 408
    || error.status === 429
    || error.status >= 500
    || error.code === "invalid_json";
}

export function catalogEnterErrorMessage(
  error: unknown,
  role?: SessionRole | null,
): string {
  const isAdmin = role === "admin";
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403) {
      return "La clave no vale.";
    }
    if (error.code === "timeout") {
      return isAdmin ? ADMIN_TIMEOUT_HINT : GUEST_TIMEOUT_HINT;
    }
    if (error.code === "invalid_json") {
      return "Respuesta inesperada del servidor. Prueba a recargar sin caché.";
    }
    if (error.status === 0 || error.code === "network") {
      return isAdmin ? ADMIN_NETWORK_HINT : GUEST_NETWORK_HINT;
    }
    if (error.status === 429) {
      return "El servidor está ocupado. Espera un momento y reintenta.";
    }
    if (error.status === 408) {
      return "El servidor ha tardado demasiado en responder. Reintenta en unos segundos.";
    }
    if (error.status >= 500) {
      return `El servidor no ha podido entregar el catálogo (HTTP ${error.status}). Reintenta en unos segundos.`;
    }
  }
  if (error instanceof TypeError) {
    return isAdmin ? ADMIN_NETWORK_HINT : GUEST_NETWORK_HINT;
  }
  return "No se ha podido abrir el catálogo.";
}

export function capabilitiesBootErrorMessage(
  error: unknown,
  role?: SessionRole | null,
): string {
  const isAdmin = role === "admin";
  if (error instanceof ApiError) {
    if (error.status === 429) return "El servidor está ocupado. Espera un momento y reintenta.";
    if (error.status === 408) return "El servidor ha tardado demasiado en responder. Reintenta en unos segundos.";
    if (error.status === 0 || error.code === "network" || error.code === "timeout") {
      return isAdmin ? ADMIN_NETWORK_HINT : GUEST_NETWORK_HINT;
    }
    if (error.status >= 500) {
      return `El servidor no ha podido responder (HTTP ${error.status}). Reintenta en unos segundos.`;
    }
    return "No se han podido leer las capacidades del servidor. Reintenta en unos segundos.";
  }
  return "No se ha podido contactar con el servidor. Reintenta en unos segundos.";
}