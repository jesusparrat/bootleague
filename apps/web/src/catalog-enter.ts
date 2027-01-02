import { ApiError } from "./api.ts";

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

export function catalogEnterErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403) {
      return "La clave no vale.";
    }
    if (error.code === "timeout") {
      return "El servidor tarda demasiado en responder. Comprueba que el equipo de casa esté encendido y Tailscale conectado.";
    }
    if (error.code === "invalid_json") {
      return "Respuesta inesperada del servidor. Prueba a recargar sin caché.";
    }
    if (error.status === 0 || error.code === "network") {
      return "Sin conexión con el servidor. Si estás fuera de casa, comprueba que Tailscale esté activo y desactiva Retransmisión privada de iCloud en Safari.";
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
    return "Sin conexión con el servidor. Si estás fuera de casa, comprueba que Tailscale esté activo y desactiva Retransmisión privada de iCloud en Safari.";
  }
  return "No se ha podido abrir el catálogo.";
}