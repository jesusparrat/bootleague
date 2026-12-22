import { ApiError } from "./api.ts";

export function shouldClearTokenOnCatalogError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

export function catalogEnterErrorMessage(error: unknown): string {
  if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
    return "La clave no vale.";
  }
  return "No se ha podido abrir el catálogo.";
}