import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/doto";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "./styles.css";
import { createAppState, type DeskTab } from "./app-state.ts";
import { activeSelection, channelSources, nextSourceForActive } from "./catalog-view.ts";
import { initChannelEditor } from "./channel-editor.ts";
import { TOKEN_KEY } from "./constants.ts";
import { startClock } from "./clock.ts";
import { dom } from "./dom.ts";
import { startEngineBadgeRefresh } from "./engine-badge.ts";
import { bindFocusNavigation } from "./focus-nav.ts";
import {
  handlePlaybackFailure,
  handlePlayerState,
  playSource,
  resetPlaybackRound,
} from "./playback-controller.ts";
import { ApiError, createApi } from "./api.ts";
import { createPlayer, type PlayerState } from "./player.ts";
import { initAgenda } from "./render-agenda.ts";
import { renderList } from "./render-channels.ts";
import { renderStage } from "./render-stage.ts";
import { applyStoredTheme, toggleStoredTheme } from "./theme.ts";

const state = createAppState();

const ui = {
  renderList() {
    renderList(state, listActions);
  },
  renderStage() {
    renderStage(state, stageActions);
  },
};

const channelEditor = initChannelEditor(state, {
  onCatalogUpdated() {
    ui.renderList();
    ui.renderStage();
    agenda.render();
  },
});

const agenda = initAgenda(state, {
  onPlayChannel(channelId, sourceId) {
    const channel = state.catalog.channels.find((item) => item.id === channelId);
    const source = channelSources(state.catalog, channelId).find((item) => item.id === sourceId);
    if (!channel || !source) return;
    void playSource(state, ui, channel, source, { manual: false });
  },
  onCatalogUpdated() {
    ui.renderList();
    ui.renderStage();
  },
});

const listActions = {
  onPlayChannel(channelId: string, sourceId: string) {
    const channel = state.catalog.channels.find((item) => item.id === channelId);
    const source = channelSources(state.catalog, channelId).find((item) => item.id === sourceId);
    if (!channel || !source) return;
    void playSource(state, ui, channel, source, { manual: false });
  },
  onEditChannel(channelId: string) {
    channelEditor.open(channelId);
  },
  onRemoveChannel(id: string) {
    void removeChannel(id);
  },
};

const stageActions = {
  onPickSource(channelId: string, sourceId: string) {
    const channel = state.catalog.channels.find((item) => item.id === channelId);
    const source = channelSources(state.catalog, channelId).find((item) => item.id === sourceId);
    if (!channel || !source) return;
    void playSource(state, ui, channel, source, { manual: true });
  },
};

function onPlayerState(playerState: PlayerState) {
  handlePlayerState(state, ui, playerState);
}

function setDeskTab(tab: DeskTab) {
  state.activeDeskTab = tab;
  const isChannels = tab === "channels";
  dom.tabChannels.setAttribute("aria-selected", isChannels ? "true" : "false");
  dom.tabAgenda.setAttribute("aria-selected", isChannels ? "false" : "true");
  dom.panelChannels.hidden = !isChannels;
  dom.panelAgenda.hidden = isChannels;
  if (isChannels) {
    ui.renderList();
  } else {
    agenda.render();
    void agenda.refresh();
  }
}

applyStoredTheme();
startClock();
startEngineBadgeRefresh();
syncFullscreenButton();

dom.themeButton.addEventListener("click", toggleStoredTheme);

dom.tabChannels.addEventListener("click", () => setDeskTab("channels"));
dom.tabAgenda.addEventListener("click", () => setDeskTab("agenda"));

dom.settingsOpen.addEventListener("click", openSettings);
dom.overlaySettings.addEventListener("click", openSettings);
dom.settingsClose.addEventListener("click", closeSettings);
dom.settingsDialog.addEventListener("click", (event) => {
  if (event.target === dom.settingsDialog) closeSettings();
});

dom.logoutButton.addEventListener("click", () => {
  closeSettings();
  channelEditor.close();
  sessionStorage.removeItem(TOKEN_KEY);
  const currentApi = state.api;
  void (currentApi ? currentApi.clearHlsAuth().catch(() => undefined) : Promise.resolve())
    .then(() => state.player?.destroy())
    .then(() => {
      state.player = null;
      state.api = null;
      resetPlaybackRound(state, false);
      state.activeChannelId = null;
      state.activeSourceId = null;
      state.agendaEvents = [];
      state.playerState = { phase: "idle", message: "", telemetry: null };
      showGate();
    });
});

dom.gate.addEventListener("submit", (event) => {
  event.preventDefault();
  const token = String(new FormData(dom.gate).get("token") ?? "");
  sessionStorage.setItem(TOKEN_KEY, token);
  void enter(token);
});

dom.search.addEventListener("input", () => {
  state.query = dom.search.value;
  ui.renderList();
});

dom.addForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!state.api) return;
  const data = new FormData(dom.addForm);
  dom.addError.textContent = "";
  void state.api.addChannel({
    name: String(data.get("name") ?? ""),
    group: String(data.get("group") ?? ""),
    acestreamId: String(data.get("ace") ?? ""),
    quality: String(data.get("quality") ?? ""),
  }).then((result) => {
    state.catalog = result.catalog;
    dom.addForm.reset();
    dom.addError.textContent = "Canal añadido.";
    ui.renderList();
    ui.renderStage();
    agenda.render();
  }).catch((error: unknown) => {
    dom.addError.textContent = error instanceof Error ? error.message : "No se ha podido añadir.";
  });
});

dom.importFile.addEventListener("change", () => {
  const file = dom.importFile.files?.[0];
  if (!file) return;
  void file.text().then((text) => {
    dom.importTextarea.value = text;
    dom.importResult.textContent = `Archivo ${file.name} cargado. Pulsa Incorporar lista.`;
  }).catch(() => {
    dom.importResult.textContent = "No se ha podido leer el archivo.";
  });
});

dom.importForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!state.api) return;
  const text = String(new FormData(dom.importForm).get("text") ?? "");
  dom.importResult.textContent = "";
  void state.api.importM3u(text).then((result) => {
    state.catalog = result.catalog;
    dom.importForm.reset();
    dom.importFile.value = "";
    dom.importResult.textContent = `${result.addedChannels} canales, ${result.addedSources} fuentes. ${result.skipped} líneas se han dejado fuera.`;
    ui.renderList();
    ui.renderStage();
    agenda.render();
  }).catch((error: unknown) => {
    dom.importResult.textContent = error instanceof Error ? error.message : "La lista no se ha incorporado.";
  });
});

dom.stopButton.addEventListener("click", () => {
  void stopPlayback();
});

dom.fullscreenButton.addEventListener("click", () => {
  void toggleFullscreen();
});

document.addEventListener("fullscreenchange", syncFullscreenButton);

dom.overlayPlay.addEventListener("click", () => {
  void state.player?.resume();
});

dom.overlayRetry.addEventListener("click", () => {
  const pair = activeSelection(state);
  if (pair) void playSource(state, ui, pair.channel, pair.source, { manual: state.manualSourcePick });
});

dom.overlayNextSource.addEventListener("click", () => {
  const next = nextSourceForActive(state);
  if (next) void playSource(state, ui, next.channel, next.source, { manual: true });
});

bindFocusNavigation(() => dom.settingsDialog.open || dom.channelDialog.open || state.activeDeskTab !== "channels");

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || dom.settingsDialog.open || dom.channelDialog.open) return;
  if (!state.pendingRemove) return;
  state.pendingRemove = null;
  ui.renderList();
});

const stored = sessionStorage.getItem(TOKEN_KEY);
if (stored) void enter(stored);
else showGate();

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js");
}

async function enter(token: string) {
  dom.boot.hidden = false;
  dom.gatePanel.hidden = true;
  dom.app.hidden = true;
  dom.settingsOpen.hidden = true;
  dom.gateError.textContent = "";

  await state.player?.destroy();
  state.api = createApi(token);
  state.player = createPlayer(dom.video, state.api, token, onPlayerState, {
    onFatal: () => void handlePlaybackFailure(state, ui),
  });

  try {
    state.catalog = await state.api.catalog();
    state.agendaEvents = state.catalog.events;
  } catch (error) {
    sessionStorage.removeItem(TOKEN_KEY);
    showGate();
    dom.gateError.textContent = error instanceof ApiError && error.status === 401
      ? "La clave no vale."
      : "No se ha podido abrir el catálogo.";
    return;
  }

  dom.boot.hidden = true;
  dom.app.hidden = false;
  dom.settingsOpen.hidden = false;
  setDeskTab(state.activeDeskTab);
  ui.renderStage();
}

function showGate() {
  dom.boot.hidden = true;
  dom.gatePanel.hidden = false;
  dom.app.hidden = true;
  dom.settingsOpen.hidden = true;
}

function openSettings() {
  dom.addError.textContent = "";
  dom.importResult.textContent = "";
  if (!dom.settingsDialog.open) dom.settingsDialog.showModal();
}

function closeSettings() {
  if (dom.settingsDialog.open) dom.settingsDialog.close();
}

async function stopPlayback() {
  await state.player?.stop();
  resetPlaybackRound(state, false);
  state.activeChannelId = null;
  state.activeSourceId = null;
  state.playerState = { phase: "idle", message: "", telemetry: null };
  ui.renderList();
  ui.renderStage();
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
      return;
    }
    if (dom.stageFrame.requestFullscreen) {
      await dom.stageFrame.requestFullscreen();
      return;
    }
    const webkitVideo = dom.video as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
    webkitVideo.webkitEnterFullscreen?.();
  } catch {
    // Algunos entornos restringen pantalla completa sin gesto directo.
  }
}

function syncFullscreenButton() {
  const active = Boolean(document.fullscreenElement);
  dom.fullscreenButton.textContent = active ? "Salir de pantalla completa" : "Pantalla completa";
  dom.fullscreenButton.setAttribute("aria-pressed", active ? "true" : "false");
}

async function removeChannel(id: string) {
  if (!state.api) return;
  if (state.pendingRemove !== id) {
    state.pendingRemove = id;
    ui.renderList();
    return;
  }
  state.pendingRemove = null;
  try {
    if (state.activeChannelId === id) {
      await stopPlayback();
    }
    state.catalog = await state.api.removeChannel(id);
    ui.renderList();
    ui.renderStage();
  } catch (error) {
    dom.catalogError.hidden = false;
    dom.catalogError.textContent = error instanceof Error ? error.message : "No se ha podido quitar.";
  }
}