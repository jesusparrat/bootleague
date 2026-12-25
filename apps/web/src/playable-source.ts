import type { Source } from "@bootleague/domain";

/** Mensaje cuando el usuario elige a mano un HLS directo sin Acestream. */
export const DIRECT_HLS_NOT_CONNECTED_MESSAGE =
  "Las fuentes HLS directas aún no tienen reproducción conectada en este gateway.";

/**
 * Fuente que el gateway puede abrir hoy: Acestream o HLS respaldado por identificador.
 * El HLS directo (sin identificador) queda fuera del arranque y del failover automático.
 */
export function isPlayableSource(source: Source): boolean {
  if (source.kind === "hls" && !source.acestreamId) return false;
  return Boolean(source.acestreamId);
}

export function firstPlayableSource(sources: readonly Source[]): Source | undefined {
  return sources.find(isPlayableSource);
}