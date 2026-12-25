import type { AgendaEvent, Catalog, Channel, Section, Source, Sport } from "@bootlyga/domain";
import type { Api } from "./api.ts";
import type { Player, PlayerState } from "./player.ts";

export type DeskTab = "channels" | "agenda";
export type SectionFilter = "all" | Section;

export type AppState = {
  catalog: Catalog;
  query: string;
  section: SectionFilter;
  group: string;
  activeDeskTab: DeskTab;
  editingChannelId: string | null;
  agendaEvents: AgendaEvent[];
  agendaSport: Sport | "";
  agendaFrom: string;
  agendaTo: string;
  agendaLoading: boolean;
  agendaError: string;
  activeChannelId: string | null;
  activeSourceId: string | null;
  pendingRemove: string | null;
  api: Api | null;
  player: Player | null;
  playerState: PlayerState;
  manualSourcePick: boolean;
  attemptedSourceIds: Set<string>;
  failedSourceIds: Set<string>;
  failoverInFlight: boolean;
  healthReportedForAttempt: boolean;
  /** Contador monótono de la ronda de reproducción actual (nuevo canal o intento sin keepRound). */
  playbackRoundAt: number;
  /** Identificador del intento de playSource en curso (evita carreras con stop() lento). */
  playbackAttemptId: number;
};

export function createAppState(): AppState {
  return {
    catalog: { version: 1, channels: [], sources: [], events: [] },
    query: "",
    section: "all",
    group: "Todos",
    activeDeskTab: "channels",
    editingChannelId: null,
    agendaEvents: [],
    agendaSport: "",
    agendaFrom: "",
    agendaTo: "",
    agendaLoading: false,
    agendaError: "",
    activeChannelId: null,
    activeSourceId: null,
    pendingRemove: null,
    api: null,
    player: null,
    playerState: { phase: "idle", message: "", telemetry: null },
    manualSourcePick: false,
    attemptedSourceIds: new Set(),
    failedSourceIds: new Set(),
    failoverInFlight: false,
    healthReportedForAttempt: false,
    playbackRoundAt: 0,
    playbackAttemptId: 0,
  };
}

export type ActiveSelection = {
  channel: Channel;
  source: Source;
  sources: Source[];
};