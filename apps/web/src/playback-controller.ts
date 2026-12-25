import type { Channel, Source } from "@bootleague/domain";
import type { AppState } from "./app-state.ts";
import { activeSelection } from "./catalog-view.ts";
import { writeLastChannel } from "./continue-watching.ts";
import { setIncidentPlaybackRound } from "./diagnostics.ts";
import { pickFailoverSource } from "./failover.ts";
import { DIRECT_HLS_NOT_CONNECTED_MESSAGE, isPlayableSource } from "./playable-source.ts";
import type { PlayerState } from "./player.ts";

export type PlaybackUi = {
  renderList(): void;
  renderStage(): void;
};

export function resetPlaybackRound(state: AppState, manual: boolean): void {
  state.manualSourcePick = manual;
  state.attemptedSourceIds = new Set();
  state.failedSourceIds = new Set();
  state.failoverInFlight = false;
  state.healthReportedForAttempt = false;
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
  if (
    playerState.phase === "playing"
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
    };
    ui.renderList();
    ui.renderStage();
    return;
  }
  state.playerState = { phase: "connecting", message: "El motor está buscando pares.", telemetry: null };
  ui.renderList();
  ui.renderStage();
  await state.player.play(source.acestreamId, channel.name);
}

export async function handlePlaybackFailure(state: AppState, ui: PlaybackUi): Promise<void> {
  if (state.failoverInFlight) return;
  state.failoverInFlight = true;

  const selection = activeSelection(state);
  const failedSourceId = selection?.source.id ?? state.activeSourceId;
  if (failedSourceId && state.api) {
    void state.api.reportSourceHealth(failedSourceId, false);
    state.failedSourceIds.add(failedSourceId);
  }

  if (!selection || state.manualSourcePick) {
    state.playerState = {
      phase: "error",
      message: state.playerState.message || "El motor no ha entregado vídeo.",
      telemetry: state.playerState.telemetry,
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

  if (!next) {
    state.playerState = {
      phase: "error",
      message: "Ninguna fuente de este canal ha respondido.",
      telemetry: state.playerState.telemetry,
    };
    state.failoverInFlight = false;
    ui.renderStage();
    return;
  }

  state.playerState = {
    phase: "connecting",
    message: "Cambiando a otra fuente del canal.",
    telemetry: state.playerState.telemetry,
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
  state.playerState = { phase: "idle", message: "", telemetry: null };
  ui.renderList();
  ui.renderStage();
}
