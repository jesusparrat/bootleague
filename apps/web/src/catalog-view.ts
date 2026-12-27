import {
  channelSection,
  matchesQuery,
  normalize,
  sortChannelsForDisplay,
  type Catalog,
  type Channel,
  type Source,
} from "@bootleague/domain";
import type { ActiveSelection, AppState } from "./app-state.ts";
import { sourcesForChannel } from "./failover.ts";
import { firstPlayableSource } from "./playable-source.ts";

export function channelSources(catalog: Catalog, channelId: string, failedIds?: Iterable<string>): Source[] {
  return sourcesForChannel(catalog.sources, channelId, failedIds);
}

export function activeSelection(state: AppState): ActiveSelection | null {
  if (!state.activeChannelId) return null;
  const channel = state.catalog.channels.find((item) => item.id === state.activeChannelId);
  if (!channel) return null;
  const sources = channelSources(state.catalog, channel.id, state.failedSourceIds);
  const pinned = sources.find((item) => item.id === state.activeSourceId);
  const source = pinned ?? firstPlayableSource(sources) ?? sources[0];
  if (!source) return null;
  return { channel, source, sources };
}

export function visibleChannels(state: AppState): { channel: Channel; primary: Source; sources: Source[] }[] {
  const orderedChannels = sortChannelsForDisplay(state.catalog.channels, state.favoriteChannelIds);
  let rows = orderedChannels.flatMap((channel) => {
    const sources = channelSources(state.catalog, channel.id);
    const primary = firstPlayableSource(sources) ?? sources[0];
    return primary ? [{ channel, primary, sources }] : [];
  }).filter((item) => matchesQuery(item.channel, state.query));
  if (state.section !== "all") {
    rows = rows.filter((item) => channelSection(item.channel) === state.section);
  }
  if (state.group === "Todos") return rows;
  const targetGroup = normalize(state.group);
  return rows.filter((item) => normalize(item.channel.group) === targetGroup);
}

export function agendaPlaySource(sources: readonly Source[]): Source | undefined {
  return firstPlayableSource(sources);
}

export function nextSourceForActive(state: AppState): { channel: Channel; source: Source } | null {
  const current = activeSelection(state);
  if (!current || current.sources.length <= 1) return null;
  const index = current.sources.findIndex((item) => item.id === current.source.id);
  const next = current.sources[(index + 1) % current.sources.length];
  return next ? { channel: current.channel, source: next } : null;
}