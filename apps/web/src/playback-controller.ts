import type { Channel, Source } from "@bootleague/domain";
import type { AppState } from "./app-state.ts";
import { activeSelection } from "./catalog-view.ts";
import { writeLastChannel } from "./continue-watching.ts";
import { setIncidentPlaybackRound } from "./diagnostics.ts";
import { pickFailoverSource } from "./failover.ts";
import { DIRECT_HLS_NOT_CONNECTED_MESSAGE, isPlayableSource } from "./playable-source.ts";
import type { PlayerFailure, PlayerState } from "./player.ts";

export const MAX_AUTO_FAILOVER_SOURCES = 3;
export const AUTO_FAILOVER_BUDGET_MESSAGE =
  "Se han probado 3 fuentes sin respuesta. Pulsa Reintentar o Cambiar fuente.";

export type SessionProbeResult = "valid" | "invalid" | "unknown";

export type PlaybackUi = {
  renderList(): void;
  renderStage(): void;
  onUnauthorized?(message: string): void;
  confirmSession?: () => Promise<SessionProbeResult>;
  recoverPlaybackAuth?: () => Promise<void>;
};

export function resetPlaybackRound(state: AppState, manual: boolean): void {
  state.manualSourcePick = manual;
  state.attemptedSourceIds = new Set();
  state.failedSourceIds = new Set();
  state.failoverInFlight = false;
  state.healthReportedForAttempt = false;
}

export function formatSourceProgressLabel(state: AppState): string | null {
  const selection = activeSelection(state);
  if (!selection) return null;
  const playable = selection.sources.filter(isPlayableSource);
  const total = playable.length;
  if (total <= 1) return null;
  if (!state.manualSourcePick && state.attemptedSourceIds.size > 0) {
    const attempt = Math.min(total, Math.max(1, state.attemptedSourceIds.size));
    return `Fuente ${attempt} de ${total}`;
  }
  const idx = playable.findIndex((item) => item.id === selection.source.id);
  const pos = idx >= 0 ? idx + 1 : 1;
  return `Fuente ${pos} de ${total}`;
}

export function handlePlayerState(
  state: AppState,
  ui: Pick<PlaybackUi, "renderStage">,
  playerState: PlayerState,
): void {
  const selection = activeSelection(state);
  if (selection && !isPlayableSource(selection.source)) {
    if (
      playerState.phase === "playing"
      || playerState.phase === "paused"
      || playerState.phase === "buffering"
      || playerState.phase === "ready"
      || playerState.phase === "connecting"
    ) {
      ui.renderStage();
      return;
    }
    if (playerState.phase === "idle" && state.playerState.phase === "error") {
      ui.renderStage();
      return;
    }
  }

  state.playerState = playerState;
  const hasRealPlayback =
    playerState.phase === "playing"
    && playerState.hasPlayedCurrentGeneration;
  if (
    hasRealPlayback
    && !state.healthReportedForAttempt
    && state.activeSourceId
    && state.api
    && selection
    && isPlayableSource(selection.source)
  ) {
    state.healthReportedForAttempt = true;
    const reportedId = state.activeSourceId;
    if (
      selection
      && state.activeChannelId === selection.channel.id
      && state.activeSourceId === selection.source.id
      && isPlayableSource(selection.source)
    ) {
      writeLastChannel({ channelId: selection.channel.id, sourceId: selection.source.id });
    }
    void state.api.reportSourceHealth(reportedId, true).then((result) => {
      if (!result?.source) return;
      state.catalog = {
        ...state.catalog,
        sources: state.catalog.sources.map((item) => (item.id === result.source.id ? result.source : item)),
      };
      ui.renderStage();
    });
  }
  ui.renderStage();
}

export async function playSource(
  state: AppState,
  ui: PlaybackUi,
  channel: Channel,
  source: Source,
  options: { manual?: boolean; keepRound?: boolean } = {},
): Promise<void> {
  if (!state.player) return;
  const manual = options.manual ?? false;
  const myAttempt = ++state.playbackAttemptId;
  if (!options.keepRound) {
    resetPlaybackRound(state, manual);
    state.playbackRoundAt += 1;
    state.hlsAuthRecoveryUsed = false;
    setIncidentPlaybackRound(state.playbackRoundAt);
  } else {
    state.manualSourcePick = manual;
    state.healthReportedForAttempt = false;
  }

  state.activeChannelId = channel.id;
  state.activeSourceId = source.id;
  state.attemptedSourceIds.add(source.id);
  if (source.kind === "hls" && !source.acestreamId) {
    await state.player.stop();
    if (
      myAttempt !== state.playbackAttemptId
      || state.activeChannelId !== channel.id
      || state.activeSourceId !== source.id
    ) {
      return;
    }
    state.healthReportedForAttempt = true;
    state.playerState = {
      phase: "error",
      message: DIRECT_HLS_NOT_CONNECTED_MESSAGE,
      telemetry: null,
      hasPlayedCurrentGeneration: false,
      rebufferStalled: false,
      rebufferAnnounced: false,
    };
    ui.renderList();
    ui.renderStage();
    return;
  }
  const progressLabel = formatSourceProgressLabel(state);
  state.playerState = {
    phase: "connecting",
    message: progressLabel
      ? (options.keepRound
        ? `${progressLabel} · Probando otra fuente...`
        : `${progressLabel} · Conectando señal...`)
      : "Conectando señal...",
    telemetry: null,
    hasPlayedCurrentGeneration: false,
    rebufferStalled: false,
    rebufferAnnounced: false,
  };
  ui.renderList();
  ui.renderStage();
  await state.player.play(source.acestreamId, channel.name);
}

export async function handlePlaybackFailure(
  state: AppState,
  ui: PlaybackUi,
  failure?: PlayerFailure,
): Promise<void> {
  if (state.failoverInFlight) return;
  state.failoverInFlight = true;

  const message = failure?.message || state.playerState.message || "El motor no ha entregado vídeo.";
  const telemetry = failure ? failure.telemetry : state.playerState.telemetry;
  const kind = failure?.kind ?? "stream";

  // Errores de autenticación, permisos, cuota/rate-limit o red no son culpa de la fuente.
  if (kind === "auth" || kind === "forbidden" || kind === "rate_limit" || kind === "network") {
    state.playerState = {
      phase: "error",
      message,
      telemetry,
      hasPlayedCurrentGeneration: false,
      rebufferStalled: false,
      rebufferAnnounced: false,
    };
    state.failoverInFlight = false;
    if (kind === "auth") {
      if (ui.confirmSession) {
        const session = await ui.confirmSession();
        if (session === "valid") {
          if (ui.recoverPlaybackAuth && !state.hlsAuthRecoveryUsed) {
            state.hlsAuthRecoveryUsed = true;
            await ui.recoverPlaybackAuth();
            return;
          }
          ui.renderStage();
          return;
        }
        if (session === "unknown") {
          ui.renderStage();
          return;
        }
      }
      if (ui.onUnauthorized) {
        ui.onUnauthorized(message);
        return;
      }
    }
    ui.renderStage();
    return;
  }

  const selection = activeSelection(state);
  const failedSourceId = selection?.source.id ?? state.activeSourceId;
  if (failedSourceId) {
    // Un timeout de arranque (sin respuesta a tiempo) no penaliza la salud de la fuente;
    // solo se registra salud negativa ante errores reales del motor o del stream.
    if (state.api && kind !== "timeout") {
      void state.api.reportSourceHealth(failedSourceId, false);
    }
    state.failedSourceIds.add(failedSourceId);
  }

  if (!selection || state.manualSourcePick) {
    state.playerState = {
      phase: "error",
      message,
      telemetry,
      hasPlayedCurrentGeneration: false,
      rebufferStalled: false,
      rebufferAnnounced: false,
    };
    state.failoverInFlight = false;
    ui.renderStage();
    return;
  }

  const next = pickFailoverSource({
    sources: selection.sources,
    attemptedSourceIds: state.attemptedSourceIds,
    failedSourceIds: state.failedSourceIds,
    manualSourcePick: state.manualSourcePick,
  });

  if (next && state.attemptedSourceIds.size >= MAX_AUTO_FAILOVER_SOURCES) {
    state.playerState = {
      phase: "error",
      message: AUTO_FAILOVER_BUDGET_MESSAGE,
      telemetry,
      hasPlayedCurrentGeneration: false,
      rebufferStalled: false,
      rebufferAnnounced: false,
    };
    state.failoverInFlight = false;
    ui.renderStage();
    return;
  }

  if (!next) {
    const playableCount = selection.sources.filter(isPlayableSource).length;
    state.playerState = {
      phase: "error",
      message: playableCount > 1
        ? "Ninguna fuente de este canal ha respondido."
        : (failure?.message || "Ninguna fuente de este canal ha respondido."),
      telemetry,
      hasPlayedCurrentGeneration: false,
      rebufferStalled: false,
      rebufferAnnounced: false,
    };
    state.failoverInFlight = false;
    ui.renderStage();
    return;
  }

  const nextPlayableCount = selection.sources.filter(isPlayableSource).length;
  const nextAttemptNumber = Math.min(nextPlayableCount, state.attemptedSourceIds.size + 1);
  state.playerState = {
    phase: "connecting",
    message: nextPlayableCount > 1
      ? `Fuente ${nextAttemptNumber} de ${nextPlayableCount} · Probando otra fuente...`
      : "Cambiando a otra fuente del canal.",
    telemetry,
    hasPlayedCurrentGeneration: false,
    rebufferStalled: false,
    rebufferAnnounced: false,
  };
  ui.renderStage();
  state.failoverInFlight = false;
  await playSource(state, ui, selection.channel, next, { manual: false, keepRound: true });
}

export async function stopPlayback(state: AppState, ui: PlaybackUi): Promise<void> {
  const stopAttempt = ++state.playbackAttemptId;
  await state.player?.stop();
  if (stopAttempt !== state.playbackAttemptId) return;
  resetPlaybackRound(state, false);
  state.playbackRoundAt = 0;
  setIncidentPlaybackRound(0);
  state.activeChannelId = null;
  state.activeSourceId = null;
  state.playerState = {
    phase: "idle",
    message: "",
    telemetry: null,
    hasPlayedCurrentGeneration: false,
    rebufferStalled: false,
    rebufferAnnounced: false,
  };
  ui.renderList();
  ui.renderStage();
}
