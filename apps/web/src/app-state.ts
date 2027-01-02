import type { AgendaEvent, Catalog, Channel, Section, Source } from "@bootleague/domain";
import type { AgendaDayFilter, AgendaSportGroup } from "./agenda-view.ts";
import type { Api } from "./api.ts";
import type { ChannelCategoryFilter } from "./channel-taxonomy.ts";
import type { Player, PlayerState } from "./player.ts";
import type { SessionRole } from "./session-role.ts";

export type DeskTab = "channels" | "agenda" | "admin";
export type SectionFilter = "all" | Section;

export type AppState = {
  catalog: Catalog;
  query: string;
  section: SectionFilter;
  group: string;
  channelCategory: ChannelCategoryFilter;
  channelSubcategory: string;
  expandedSecondaryDials: boolean;
  favoriteChannelIds: Set<string>;
  activeDeskTab: DeskTab;
  lastContentDeskTab: "channels" | "agenda";
  editingChannelId: string | null;
  agendaEvents: AgendaEvent[];
  agendaDay: AgendaDayFilter;
  agendaSportGroup: AgendaSportGroup;
  agendaCompetition: string;
  agendaQuery: string;
  agendaChannelId: string | null;
  agendaFrom: string;
  agendaTo: string;
  agendaShowFinished: boolean;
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
  /** Un solo reintento de auth HLS por ronda de reproducción (nuevo canal o Reintentar). */
  hlsAuthRecoveryUsed: boolean;
  /** Rol devuelto por GET /v1/me; null si aún no se conoce o la respuesta no es válida. */
  sessionRole: SessionRole | null;
  /** Identificador del dispositivo actual devuelto por GET /v1/me (null para clave maestra o si no se conoce). */
  currentDeviceId: string | null;
  /** Identificador de la cuenta familiar asociada a la sesión actual (null para clave maestra o dispositivos legacy). */
  currentAccountId: string | null;
  /** Error de operación sobre el catálogo (p. ej. borrar canal) que sobrevive a renderList(). */
  catalogOpError: string;
};

export function createAppState(): AppState {
  return {
    catalog: { version: 1, channels: [], sources: [], events: [] },
    query: "",
    section: "all",
    group: "Todos",
    channelCategory: "all",
    channelSubcategory: "",
    expandedSecondaryDials: false,
    favoriteChannelIds: new Set(),
    activeDeskTab: "channels",
    lastContentDeskTab: "channels",
    editingChannelId: null,
    agendaEvents: [],
    agendaDay: "today",
    agendaSportGroup: "",
    agendaCompetition: "",
    agendaQuery: "",
    agendaChannelId: null,
    agendaFrom: "",
    agendaTo: "",
    agendaShowFinished: false,
    agendaLoading: false,
    agendaError: "",
    activeChannelId: null,
    activeSourceId: null,
    pendingRemove: null,
    api: null,
    player: null,
    playerState: {
      phase: "idle",
      message: "",
      telemetry: null,
      hasPlayedCurrentGeneration: false,
      rebufferStalled: false,
      rebufferAnnounced: false,
    },
    manualSourcePick: false,
    attemptedSourceIds: new Set(),
    failedSourceIds: new Set(),
    failoverInFlight: false,
    healthReportedForAttempt: false,
    playbackRoundAt: 0,
    playbackAttemptId: 0,
    hlsAuthRecoveryUsed: false,
    sessionRole: null,
    currentDeviceId: null,
    currentAccountId: null,
    catalogOpError: "",
  };
}

export type ActiveSelection = {
  channel: Channel;
  source: Source;
  sources: Source[];
};