import { sourceHealthTier, type Source, type SourceHealth } from "@bootleague/domain";
import { formatSourceHealth, sourceHealthTierLabel } from "./agenda-helpers.ts";
import type { AppState } from "./app-state.ts";
import { activeSelection } from "./catalog-view.ts";
import { readLastChannel, resolveContinueTarget } from "./continue-watching.ts";
import { getLastIncidentSince } from "./diagnostics.ts";
import { isExplicitStageError, stageDiagnosisMessage } from "./diagnosis-copy.ts";
import { dom } from "./dom.ts";
import { resolvePlayerLayoutMode, setElementInert } from "./layout-state.ts";
import { formatSourceProgressLabel } from "./playback-controller.ts";
import { canManageCatalog, shouldShowOverlaySettings } from "./session-role.ts";
import { formatTelemetry } from "./format-telemetry.ts";

export type StageActions = {
  onPickSource(channelId: string, sourceId: string): void;
  isFullscreen?(): boolean;
};

function focusGuideFallback(preferredChannelId: string | null): void {
  if (preferredChannelId && !dom.panelChannels.hidden) {
    const channelRow = dom.channels.querySelector<HTMLButtonElement>(
      `.channel-play[data-channel-id="${CSS.escape(preferredChannelId)}"]`,
    );
    if (channelRow) {
      channelRow.focus({ preventScroll: true });
      return;
    }
  }
  const activeTab = document.querySelector<HTMLButtonElement>('.desk-tabs [role="tab"][aria-selected="true"]:not([hidden])');
  if (activeTab) {
    activeTab.focus({ preventScroll: true });
    return;
  }
  if (!dom.panelChannels.hidden) {
    const firstChannel = dom.channels.querySelector<HTMLButtonElement>(".channel-play");
    if (firstChannel) {
      firstChannel.focus({ preventScroll: true });
      return;
    }
    if (dom.searchBox?.hidden && dom.searchToggle) {
      dom.searchToggle.focus({ preventScroll: true });
    } else {
      dom.search.focus({ preventScroll: true });
    }
    return;
  }
  if (!dom.settingsOpen.hidden) {
    dom.settingsOpen.focus({ preventScroll: true });
  }
}

let lastActiveChannelIdForFocus: string | null = null;
let previousLayoutMode: "idle" | "active" = "idle";

function syncAdminMiniPlayer(
  minimized: boolean,
  title: string,
  statusText: string,
  phase: string,
): void {
  const mini = dom.adminMiniPlayer;
  if (!mini) return;
  mini.hidden = !minimized;
  if (!minimized) return;
  if (dom.adminMiniTitle) dom.adminMiniTitle.textContent = title;
  if (dom.adminMiniStatus) dom.adminMiniStatus.textContent = statusText;
  if (dom.adminMiniDot) dom.adminMiniDot.dataset.phase = phase;
}

function setStageStatusText(text: string): void {
  dom.stageStatus.textContent = text;
  dom.stageStatus.hidden = !text;
}

function updateContinueWatching(state: AppState): void {
  if (state.activeDeskTab === "admin") {
    dom.continueWatching.hidden = true;
    dom.continueWatching.textContent = "";
    return;
  }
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
  const canManage = canManageCatalog(state.sessionRole);
  const telemetryLine = formatTelemetry(state.playerState.telemetry);
  const phase = selection ? state.playerState.phase : "idle";
  const isFullscreen = Boolean(actions.isFullscreen?.());
  const layoutMode = resolvePlayerLayoutMode({
    hasSelection: Boolean(selection),
    phase,
    isFullscreen,
  });

  const isAdminMinimized = layoutMode === "active" && state.activeDeskTab === "admin" && !isFullscreen;
  const stageHiddenOrMinimized = layoutMode === "idle" || isAdminMinimized;

  if (selection) {
    lastActiveChannelIdForFocus = selection.channel.id;
  }

  if (stageHiddenOrMinimized) {
    const activeEl = document.activeElement;
    if (
      activeEl instanceof HTMLElement
      && (dom.stage.contains(activeEl) || dom.sourcesWrap.contains(activeEl))
    ) {
      focusGuideFallback(lastActiveChannelIdForFocus);
    }
  }

  const enteredActive = layoutMode === "active" && previousLayoutMode === "idle";
  previousLayoutMode = layoutMode;

  dom.app.dataset.playerLayout = layoutMode;
  if (enteredActive && typeof dom.stage.classList?.remove === "function") {
    dom.stage.classList.remove("is-entering");
    void dom.stage.offsetWidth;
    dom.stage.classList.add("is-entering");
  }
  setElementInert(dom.stage, stageHiddenOrMinimized);
  setElementInert(dom.sourcesWrap, stageHiddenOrMinimized);

  const isMidStreamRebuffer = Boolean(
    selection && phase === "buffering" && state.playerState.hasPlayedCurrentGeneration,
  );

  dom.stopButton.disabled = !selection || phase === "idle";
  dom.stageOverlay.dataset.phase = phase;
  if (isMidStreamRebuffer) {
    dom.stageOverlay.dataset.rebuffer = "true";
    dom.overlayRebufferPill.hidden = false;
  } else {
    delete dom.stageOverlay.dataset.rebuffer;
    dom.overlayRebufferPill.hidden = true;
  }
  const nextRebufferStatus = isMidStreamRebuffer && state.playerState.rebufferAnnounced
    ? "Esperando buffer..."
    : "";
  if (dom.overlayRebufferStatus.textContent !== nextRebufferStatus) {
    dom.overlayRebufferStatus.textContent = nextRebufferStatus;
  }
  dom.stageOverlay.hidden = phase === "playing";
  dom.stageKicker.dataset.phase = phase;

  if (!selection) {
    dom.stageKicker.textContent = hasChannels ? "En espera" : "Sin canales";
    updateStagePeers(null);
    dom.stageTitle.textContent = hasChannels
      ? "Elige un canal"
      : (canManage ? "Añade tus canales" : "Sin canales");
    setStageStatusText("");
    syncAdminMiniPlayer(false, "", "", "idle");

    dom.overlayKicker.textContent = hasChannels ? "En espera" : "Catálogo vacío";
    dom.overlayTitle.textContent = hasChannels ? "Elige un canal" : "No hay canales todavía";
    dom.overlayDetail.textContent = hasChannels
      ? "Selecciona un canal o evento para abrir el directo."
      : (canManage
        ? "Abre Ajustes para añadir un identificador o importar tu lista m3u."
        : "Todavía no hay canales disponibles.");
    dom.overlayPlay.hidden = true;
    dom.overlaySettings.hidden = !shouldShowOverlaySettings(state.sessionRole, hasChannels);
    dom.overlayRetry.hidden = true;
    dom.overlayNextSource.hidden = true;
    updateContinueWatching(state);
    renderSources(null, actions, canManage);
    return;
  }

  dom.continueWatching.hidden = true;

  const { channel, sources } = selection;
  const peersText = canManage && state.playerState.telemetry && state.playerState.telemetry.peers !== null
    ? `${state.playerState.telemetry.peers} ${state.playerState.telemetry.peers === 1 ? "par" : "pares"}`
    : null;
  const detailTelemetry = canManage ? telemetryLine : null;

  dom.stageTitle.textContent = channel.name;
  dom.overlaySettings.hidden = true;
  dom.overlayPlay.hidden = true;

  const sourceProgress = formatSourceProgressLabel(state);

  if (phase === "connecting") {
    dom.stageKicker.textContent = "Conectando señal";
    updateStagePeers(peersText);
    setStageStatusText("");
    dom.overlayKicker.textContent = sourceProgress
      ? `Conectando señal · ${sourceProgress}`
      : "Conectando señal";
    dom.overlayTitle.textContent = channel.name;
    const baseDetail = state.attemptedSourceIds.size > 1 && sourceProgress
      ? `Probando otra fuente (${sourceProgress})...`
      : (sourceProgress
        ? `Conectando (${sourceProgress})...`
        : (state.playerState.message || "Conectando señal..."));
    dom.overlayDetail.textContent = detailTelemetry
      ? (sourceProgress ? `${sourceProgress} · ${detailTelemetry}` : detailTelemetry)
      : baseDetail;
    dom.overlayRetry.hidden = true;
    dom.overlayNextSource.hidden = sources.length <= 1;
  } else if (phase === "ready") {
    dom.stageKicker.textContent = "Señal lista";
    updateStagePeers(null);
    setStageStatusText("");
    dom.overlayKicker.textContent = "Señal lista";
    dom.overlayTitle.textContent = channel.name;
    dom.overlayDetail.textContent = state.playerState.message || "Pulsa para empezar la reproducción.";
    dom.overlayPlay.hidden = false;
    dom.overlayRetry.hidden = true;
    dom.overlayNextSource.hidden = sources.length <= 1;
  } else if (phase === "playing") {
    dom.stageKicker.textContent = "En directo";
    updateStagePeers(peersText);
    setStageStatusText("");
    dom.overlayRetry.hidden = true;
    dom.overlayNextSource.hidden = true;
  } else if (phase === "paused") {
    dom.stageKicker.textContent = "En pausa";
    updateStagePeers(peersText);
    setStageStatusText("");
    dom.overlayKicker.textContent = "En pausa";
    dom.overlayTitle.textContent = channel.name;
    dom.overlayDetail.textContent = state.playerState.message || "Pulsa Reproducir para reanudar.";
    // Cuando la barra propia está visible en pausa ya ofrece el botón Play/Pausa: evitamos duplicarlo.
    dom.overlayPlay.hidden = !dom.playerControls.hidden;
    dom.overlayRetry.hidden = true;
    dom.overlayNextSource.hidden = sources.length <= 1;
  } else if (phase === "buffering") {
    if (isMidStreamRebuffer) {
      dom.stageKicker.textContent = "Esperando buffer";
      updateStagePeers(peersText);
      setStageStatusText("");
      dom.overlayRetry.hidden = true;
      dom.overlayNextSource.hidden = !(state.playerState.rebufferStalled && sources.length > 1);
    } else {
      dom.stageKicker.textContent = "Conectando señal";
      updateStagePeers(peersText);
      setStageStatusText("");
      dom.overlayKicker.textContent = sourceProgress
        ? `Conectando señal · ${sourceProgress}`
        : "Conectando señal";
      dom.overlayTitle.textContent = channel.name;
      dom.overlayDetail.textContent = detailTelemetry
        ? (sourceProgress ? `${sourceProgress} · ${detailTelemetry}` : detailTelemetry)
        : (sourceProgress ? `Esperando datos del directo (${sourceProgress}).` : (state.playerState.message || "Esperando datos del directo."));
      dom.overlayRetry.hidden = true;
      dom.overlayNextSource.hidden = sources.length <= 1;
    }
  } else if (phase === "ended") {
    dom.stageKicker.textContent = "Finalizado";
    updateStagePeers(null);
    setStageStatusText("");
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
    const diagnosis = stageDiagnosisMessage(incident, stageMessage, state.sessionRole);
    dom.stageKicker.textContent = "Error";
    updateStagePeers(null);
    setStageStatusText(diagnosis);
    dom.overlayKicker.textContent = "Sin señal";
    dom.overlayTitle.textContent = channel.name;
    dom.overlayDetail.textContent = detailTelemetry ? `${diagnosis} (${detailTelemetry})` : diagnosis;
    dom.overlayRetry.hidden = false;
    dom.overlayNextSource.hidden = sources.length <= 1;
  } else {
    dom.stageKicker.textContent = "En espera";
    updateStagePeers(null);
    setStageStatusText("");
    dom.overlayKicker.textContent = "En espera";
    dom.overlayTitle.textContent = channel.name;
    dom.overlayDetail.textContent = "Pulsa el canal para empezar.";
    dom.overlayRetry.hidden = false;
    dom.overlayNextSource.hidden = true;
  }

  syncAdminMiniPlayer(
    isAdminMinimized,
    channel.name,
    dom.stageKicker.textContent ?? "En directo",
    phase,
  );

  renderSources(selection, actions, canManage);
}

let sourcesSelectorBound = false;
let sourcesPanelChannelId: string | null = null;
let lastSourcesSignature: string | null = null;
let latestStageActions: StageActions | null = null;

function setSourcesPanelOpen(open: boolean): void {
  dom.sourcesPanel.hidden = !open;
  dom.sourcesToggle.setAttribute("aria-expanded", open ? "true" : "false");
}

function bindSourcesSelectorEvents(): void {
  if (sourcesSelectorBound) return;
  sourcesSelectorBound = true;

  dom.sourcesToggle.addEventListener("click", () => {
    const isOpen = dom.sourcesToggle.getAttribute("aria-expanded") === "true";
    setSourcesPanelOpen(!isOpen);
    if (!isOpen) {
      const active = dom.sourcesContainer.querySelector<HTMLButtonElement>(".source-chip[aria-pressed='true']")
        ?? dom.sourcesContainer.querySelector<HTMLButtonElement>(".source-chip");
      active?.focus();
    }
  });

  dom.sourcesWrap.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !dom.sourcesPanel.hidden) {
      event.preventDefault();
      event.stopPropagation();
      setSourcesPanelOpen(false);
      dom.sourcesToggle.focus();
    }
  });

  document.addEventListener("click", (event) => {
    if (dom.sourcesPanel.hidden) return;
    if (event.target instanceof Node && !dom.sourcesWrap.contains(event.target)) {
      setSourcesPanelOpen(false);
    }
  });
}

function sourcesSignature(
  selection: {
    channel: { id: string };
    source: { id: string };
    sources: (Pick<Source, "id" | "quality" | "label" | "kind" | "origin"> & { health: SourceHealth })[];
  },
  showTechnicalLabels: boolean,
): string {
  return JSON.stringify([
    showTechnicalLabels,
    selection.channel.id,
    selection.source.id,
    selection.sources.map((s) => [
      s.id,
      showTechnicalLabels ? (s.label ?? "") : "",
      s.quality ?? "",
      s.kind ?? "",
      showTechnicalLabels ? (s.origin ?? "") : "",
      s.health.checks,
      s.health.ok,
      s.health.lastOkAt ?? "",
    ]),
  ]);
}

function renderSources(
  selection: {
    channel: { id: string };
    source: { id: string };
    sources: (Pick<Source, "id" | "quality" | "label" | "kind" | "origin"> & { health: SourceHealth })[];
  } | null,
  actions: StageActions,
  showTechnicalLabels: boolean,
): void {
  bindSourcesSelectorEvents();
  latestStageActions = actions;
  if (!selection || selection.sources.length === 0) {
    lastSourcesSignature = null;
    sourcesPanelChannelId = null;
    dom.sourcesContainer.replaceChildren();
    setSourcesPanelOpen(false);
    dom.sourcesWrap.hidden = true;
    return;
  }

  if (sourcesPanelChannelId !== selection.channel.id) {
    sourcesPanelChannelId = selection.channel.id;
    setSourcesPanelOpen(false);
  }

  dom.sourcesWrap.hidden = false;
  const nextSignature = sourcesSignature(selection, showTechnicalLabels);
  if (nextSignature === lastSourcesSignature && dom.sourcesContainer.children.length > 0) {
    return;
  }
  lastSourcesSignature = nextSignature;
  dom.sourcesContainer.replaceChildren();
  const activeIndex = Math.max(
    0,
    selection.sources.findIndex((item) => item.id === selection.source.id),
  );
  const activeSource = selection.sources[activeIndex] ?? selection.source;
  const activeTier = sourceHealthTier(activeSource as Pick<Source, "health">);
  const activeTierLabel = sourceHealthTierLabel(activeTier);
  const activeCount = selection.sources.length;
  const summaryBase = activeCount > 1
    ? `Fuente ${activeIndex + 1} de ${activeCount}`
    : "Fuente única";

  const summaryText = showTechnicalLabels
    ? `${summaryBase} (${activeTierLabel})`
    : summaryBase;
  const actionText = activeCount > 1 ? "Cambiar" : "Detalle";
  dom.sourcesToggleDot.dataset.tier = activeTier;
  dom.sourcesToggleSummary.textContent = summaryText;
  dom.sourcesToggleAction.textContent = actionText;
  dom.sourcesToggle.setAttribute(
    "aria-label",
    showTechnicalLabels
      ? `${summaryText} ${actionText} fuente`
      : `${summaryText} ${actionText} fuente, ${activeTierLabel}`,
  );

  selection.sources.forEach((source, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "source-chip";
    const selected = source.id === selection.source.id;
    const tier = sourceHealthTier(source);
    const labelText = showTechnicalLabels
      ? (source.label || `Fuente ${index + 1}`)
      : (index === 0 ? "Fuente 1 · Principal" : `Fuente ${index + 1}`);
    const healthText = formatSourceHealth(source.health, true);
    const tierLabel = sourceHealthTierLabel(tier);
    button.setAttribute("aria-pressed", selected ? "true" : "false");
    button.dataset.healthTier = tier;
    if (healthText && showTechnicalLabels) {
      button.title = `${labelText}: ${tierLabel} (${healthText})`;
      button.setAttribute("aria-label", `${labelText}, ${tierLabel}${source.quality ? `, ${source.quality}` : ""}, ${healthText}`);
    } else {
      button.setAttribute("aria-label", `${labelText}, ${tierLabel}${source.quality ? `, ${source.quality}` : ""}`);
    }

    const top = document.createElement("span");
    top.className = "source-chip-top";
    const title = document.createElement("span");
    title.className = "source-chip-name";
    title.textContent = labelText;
    const dot = document.createElement("span");
    dot.className = "health-dot";
    dot.dataset.tier = tier;
    dot.setAttribute("aria-hidden", "true");
    top.append(title, dot);

    const meta = document.createElement("span");
    meta.className = "source-chip-meta";
    const tierSpan = document.createElement("span");
    tierSpan.textContent = tierLabel;
    meta.append(tierSpan);

    if (source.quality) {
      const qual = document.createElement("span");
      qual.className = "quality-pill";
      qual.textContent = source.quality;
      meta.append(qual);
    }
    if (showTechnicalLabels) {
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
    }

    button.append(top, meta);
    button.addEventListener("click", () => {
      setSourcesPanelOpen(false);
      dom.sourcesToggle.focus();
      latestStageActions?.onPickSource(selection.channel.id, source.id);
    });
    dom.sourcesContainer.append(button);
  });
}