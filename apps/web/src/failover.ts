import { sortSourcesForPlayback, type Source } from "@bootleague/domain";
import { isPlayableSource } from "./playable-source.ts";

export type FailoverContext = {
  sources: readonly Source[];
  attemptedSourceIds: ReadonlySet<string>;
  failedSourceIds: ReadonlySet<string>;
  manualSourcePick: boolean;
};

/**
 * Elige la siguiente fuente automática sin repetir intentos en la misma pasada
 * ni saltar el pin manual del usuario.
 */
export function pickFailoverSource(ctx: FailoverContext): Source | null {
  if (ctx.manualSourcePick) return null;
  const ordered = sortSourcesForPlayback(ctx.sources, ctx.failedSourceIds).filter(isPlayableSource);
  const next = ordered.find((source) => !ctx.attemptedSourceIds.has(source.id));
  return next ?? null;
}

export function sourcesForChannel(
  catalogSources: readonly Source[],
  channelId: string,
  failedIds?: Iterable<string>,
): Source[] {
  const channelSources = catalogSources.filter((source) => source.channelId === channelId);
  return sortSourcesForPlayback(channelSources, failedIds);
}