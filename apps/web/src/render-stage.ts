import { sourceHealthTier, type SourceHealth } from "@bootlyga/domain";
import { formatSourceChipLabel } from "./agenda-helpers.ts";
import type { AppState } from "./app-state.ts";
import { activeSelection } from "./catalog-view.ts";
import { dom } from "./dom.ts";
import { formatTelemetry } from "./format-telemetry.ts";

export type StageActions = {
  onPickSource(channelId: string, sourceId: string): void;
};

let stagePeersEl: HTMLParagraphElement | null = null;

function ensureStagePeersEl(): HTMLParagraphElement {
  if (!stagePeersEl) {
    stagePeersEl = document.createElement("p");
    stagePeersEl.className = "stage-peers";
    stagePeersEl.hidden = true;
    dom.stageKicker.after(stagePeersEl);
  }
  return stagePeersEl;
}

function updateStagePeers(text: string | null): void {
  const el = ensureStagePeersEl();
  if (text) {
    el.textContent = text;
    el.hidden = false;
  } else {
    el.textContent = "";
    el.hidden = true;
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
    dom.overlaySettings.hidden = hasChannels;
    dom.overlayRetry.hidden = true;
    dom.overlayNextSource.hidden = true;
    renderSources(null, actions);
    return;
  }

  const { channel, source, sources } = selection;
  const sourceIndex = sources.findIndex((item) => item.id === source.id);
  const sourceTag = sources.length > 1 ? `Fuente ${sourceIndex + 1} de ${sources.length}` : "Fuente única";

  dom.stageTitle.textContent = channel.name;
  dom.overlaySettings.hidden = true;
  dom.overlayPlay.hidden = true;

  const peersText = state.playerState.telemetry && state.playerState.telemetry.peers !== null
    ? `${state.playerState.telemetry.peers} ${state.playerState.telemetry.peers === 1 ? "par" : "pares"}`
    : null;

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
  } else if (phase === "error") {
    dom.stageKicker.textContent = "Error";
    updateStagePeers(null);
    dom.stageStatus.textContent = telemetryLine ? `${state.playerState.message} (${telemetryLine})` : state.playerState.message;
    dom.overlayKicker.textContent = "Sin señal";
    dom.overlayTitle.textContent = channel.name;
    dom.overlayDetail.textContent = state.playerState.message || "El motor no ha entregado vídeo.";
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
    sources: { id: string; quality: string | null; label: string | null; health: SourceHealth }[];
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
    button.setAttribute("aria-pressed", selected ? "true" : "false");
    button.dataset.healthTier = sourceHealthTier(source);
    button.textContent = formatSourceChipLabel(source, index);
    button.addEventListener("click", () => {
      actions.onPickSource(selection.channel.id, source.id);
    });
    dom.sourcesContainer.append(button);
  });
}