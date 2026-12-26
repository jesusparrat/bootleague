import { sourceHealthTier, type Source, type SourceHealth } from "@bootleague/domain";
import { formatSourceHealth, sourceHealthTierLabel } from "./agenda-helpers.ts";
import type { AppState } from "./app-state.ts";
import { activeSelection } from "./catalog-view.ts";
import { readLastChannel, resolveContinueTarget } from "./continue-watching.ts";
import { getLastIncidentSince } from "./diagnostics.ts";
import { isExplicitStageError, stageDiagnosisMessage } from "./diagnosis-copy.ts";
import { dom } from "./dom.ts";
import { shouldShowOverlaySettings } from "./session-role.ts";
import { formatTelemetry } from "./format-telemetry.ts";

export type StageActions = {
  onPickSource(channelId: string, sourceId: string): void;
};

function updateContinueWatching(state: AppState): void {
  const target = resolveContinueTarget(state.catalog, readLastChannel());
  if (!target) {
    dom.continueWatching.hidden = true;
    dom.continueWatching.textContent = "";
    return;
  }
  dom.continueWatching.hidden = false;
  dom.continueWatching.textContent = `Continuar viendo: ${target.channel.name}`;
}

function updateStagePeers(text: string | null): void {
  if (text) {
    dom.stagePeers.textContent = text;
    dom.stagePeers.hidden = false;
  } else {
    dom.stagePeers.textContent = "";
    dom.stagePeers.hidden = true;
  }
}

export function renderStage(state: AppState, actions: StageActions): void {
  const selection = activeSelection(state);
  const hasChannels = state.catalog.channels.length > 0;
  const telemetryLine = formatTelemetry(state.playerState.telemetry);
  const phase = selection ? state.playerState.phase : "idle";

  dom.stopButton.disabled = !selection || phase === "idle";
  dom.stageOverlay.dataset.phase = phase;
  dom.stageOverlay.hidden = phase === "playing";
  dom.stageKicker.dataset.phase = phase;

  if (!selection) {
    dom.stageKicker.textContent = hasChannels ? "En espera" : "Sin canales";
    updateStagePeers(null);
    dom.stageTitle.textContent = hasChannels ? "Elige un canal" : "Añade tus canales";
    dom.stageStatus.textContent = "";

    dom.overlayKicker.textContent = hasChannels ? "En espera" : "Catálogo vacío";
    dom.overlayTitle.textContent = hasChannels ? "Elige un canal" : "No hay canales todavía";
    dom.overlayDetail.textContent = hasChannels
      ? "Selecciona un canal de la lista para abrir el directo."
      : "Abre Ajustes para añadir un identificador o importar tu lista m3u.";
    dom.overlayPlay.hidden = true;
    dom.overlaySettings.hidden = !shouldShowOverlaySettings(state.sessionRole, hasChannels);
    dom.overlayRetry.hidden = true;
    dom.overlayNextSource.hidden = true;
    updateContinueWatching(state);
    renderSources(null, actions);
    return;
  }

  dom.continueWatching.hidden = true;

  const { channel, source, sources } = selection;
  const sourceIndex = sources.findIndex((item) => item.id === source.id);
  const sourceTag = sources.length > 1 ? `Fuente ${sourceIndex + 1} de ${sources.length}` : "Fuente única";
  const peersText = state.playerState.telemetry && state.playerState.telemetry.peers !== null
    ? `${state.playerState.telemetry.peers} ${state.playerState.telemetry.peers === 1 ? "par" : "pares"}`
    : null;

  dom.stageTitle.textContent = channel.name;
  dom.overlaySettings.hidden = true;
  dom.overlayPlay.hidden = true;

  if (phase === "connecting") {
    dom.stageKicker.textContent = "Buscando pares";
    updateStagePeers(peersText);
    const statusText = telemetryLine ? `${sourceTag} · ${telemetryLine}` : `${sourceTag} · ${state.playerState.message}`;
    dom.stageStatus.textContent = statusText;
    dom.overlayKicker.textContent = "Buscando pares";
    dom.overlayTitle.textContent = channel.name;
    dom.overlayDetail.textContent = telemetryLine || state.playerState.message || "El motor está buscando pares.";
    dom.overlayRetry.hidden = true;
    dom.overlayNextSource.hidden = sources.length <= 1;
  } else if (phase === "ready") {
    dom.stageKicker.textContent = "Señal lista";
    updateStagePeers(null);
    dom.stageStatus.textContent = telemetryLine
      ? `${sourceTag} · ${telemetryLine}`
      : `${sourceTag} · ${state.playerState.message || "Pulsa para reproducir."}`;
    dom.overlayKicker.textContent = "Señal lista";
    dom.overlayTitle.textContent = channel.name;
    dom.overlayDetail.textContent = state.playerState.message || "Pulsa para empezar la reproducción.";
    dom.overlayPlay.hidden = false;
    dom.overlayRetry.hidden = true;
    dom.overlayNextSource.hidden = sources.length <= 1;
  } else if (phase === "playing") {
    dom.stageKicker.textContent = "En directo";
    updateStagePeers(peersText);
    dom.stageStatus.textContent = telemetryLine
      ? `${sourceTag} · ${telemetryLine}`
      : `${sourceTag} · ${state.playerState.message || "Señal en marcha."}`;
    dom.overlayRetry.hidden = true;
    dom.overlayNextSource.hidden = true;
  } else if (phase === "paused") {
    dom.stageKicker.textContent = "En pausa";
    updateStagePeers(peersText);
    dom.stageStatus.textContent = telemetryLine
      ? `${sourceTag} · ${telemetryLine}`
      : `${sourceTag} · ${state.playerState.message || "En pausa."}`;
    dom.overlayKicker.textContent = "En pausa";
    dom.overlayTitle.textContent = channel.name;
    dom.overlayDetail.textContent = state.playerState.message || "Pulsa para reanudar la reproducción.";
    dom.overlayPlay.hidden = false;
    dom.overlayRetry.hidden = true;
    dom.overlayNextSource.hidden = sources.length <= 1;
  } else if (phase === "buffering") {
    dom.stageKicker.textContent = "Esperando buffer";
    updateStagePeers(peersText);
    dom.stageStatus.textContent = telemetryLine
      ? `${sourceTag} · ${telemetryLine}`
      : `${sourceTag} · ${state.playerState.message || "Esperando buffer."}`;
    dom.overlayKicker.textContent = "Esperando buffer";
    dom.overlayTitle.textContent = channel.name;
    dom.overlayDetail.textContent = state.playerState.message || "Esperando datos del directo.";
    dom.overlayRetry.hidden = true;
    dom.overlayNextSource.hidden = sources.length <= 1;
  } else if (phase === "ended") {
    dom.stageKicker.textContent = "Finalizado";
    updateStagePeers(null);
    dom.stageStatus.textContent = telemetryLine
      ? `${sourceTag} · ${telemetryLine}`
      : `${sourceTag} · ${state.playerState.message || "La emisión ha terminado."}`;
    dom.overlayKicker.textContent = "Finalizado";
    dom.overlayTitle.textContent = channel.name;
    dom.overlayDetail.textContent = state.playerState.message || "La emisión ha terminado.";
    dom.overlayRetry.hidden = false;
    dom.overlayNextSource.hidden = sources.length <= 1;
  } else if (phase === "error") {
    const stageMessage = state.playerState.message;
    const incident = isExplicitStageError(stageMessage)
      ? null
      : getLastIncidentSince(state.playbackRoundAt);
    const diagnosis = stageDiagnosisMessage(incident, stageMessage);
    dom.stageKicker.textContent = "Error";
    updateStagePeers(null);
    dom.stageStatus.textContent = telemetryLine ? `${diagnosis} (${telemetryLine})` : diagnosis;
    dom.overlayKicker.textContent = "Sin señal";
    dom.overlayTitle.textContent = channel.name;
    dom.overlayDetail.textContent = diagnosis;
    dom.overlayRetry.hidden = false;
    dom.overlayNextSource.hidden = sources.length <= 1;
  } else {
    dom.stageKicker.textContent = "En espera";
    updateStagePeers(null);
    dom.stageStatus.textContent = "";
    dom.overlayKicker.textContent = "En espera";
    dom.overlayTitle.textContent = channel.name;
    dom.overlayDetail.textContent = "Pulsa el canal para empezar.";
    dom.overlayRetry.hidden = false;
    dom.overlayNextSource.hidden = true;
  }

  renderSources(selection, actions);
}

function renderSources(
  selection: {
    channel: { id: string };
    source: { id: string };
    sources: (Pick<Source, "id" | "quality" | "label" | "kind" | "origin"> & { health: SourceHealth })[];
  } | null,
  actions: StageActions,
): void {
  dom.sourcesContainer.replaceChildren();
  if (!selection || selection.sources.length === 0) {
    dom.sourcesWrap.hidden = true;
    return;
  }
  dom.sourcesWrap.hidden = false;
  selection.sources.forEach((source, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "source-chip";
    const selected = source.id === selection.source.id;
    const tier = sourceHealthTier(source);
    button.setAttribute("aria-pressed", selected ? "true" : "false");
    button.dataset.healthTier = tier;

    const top = document.createElement("span");
    top.className = "source-chip-top";
    const title = document.createElement("span");
    title.className = "source-chip-name";
    title.textContent = source.label || `Fuente ${index + 1}`;
    const dot = document.createElement("span");
    dot.className = "health-dot";
    dot.dataset.tier = tier;
    dot.setAttribute("aria-hidden", "true");
    top.append(title, dot);

    const meta = document.createElement("span");
    meta.className = "source-chip-meta";
    const tierSpan = document.createElement("span");
    tierSpan.textContent = sourceHealthTierLabel(tier);
    meta.append(tierSpan);

    if (source.quality) {
      const qual = document.createElement("span");
      qual.className = "quality-pill";
      qual.textContent = source.quality;
      meta.append(qual);
    }
    if (source.kind === "hls") {
      const hlsTag = document.createElement("span");
      hlsTag.className = "origin-pill";
      hlsTag.textContent = "HLS";
      meta.append(hlsTag);
    } else if (source.origin) {
      const orig = document.createElement("span");
      orig.className = "origin-pill";
      orig.textContent = source.origin;
      meta.append(orig);
    }
    const healthText = formatSourceHealth(source.health, true);
    if (healthText) {
      const healthSpan = document.createElement("span");
      healthSpan.textContent = healthText;
      meta.append(healthSpan);
    }

    button.append(top, meta);
    button.addEventListener("click", () => {
      actions.onPickSource(selection.channel.id, source.id);
    });
    dom.sourcesContainer.append(button);
  });
}