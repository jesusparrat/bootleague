import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/doto";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "./styles.css";
import { createAppState, type DeskTab } from "./app-state.ts";
import { activeSelection, channelSources, nextSourceForActive } from "./catalog-view.ts";
import { initChannelEditor } from "./channel-editor.ts";
import { startClock } from "./clock.ts";
import { dom } from "./dom.ts";
import { startEngineBadgeRefresh } from "./engine-badge.ts";
import { bindFocusNavigation } from "./focus-nav.ts";
import {
  handlePlaybackFailure,
  handlePlayerState,
  playSource,
  resetPlaybackRound,
  stopPlayback as stopPlaybackOnState,
} from "./playback-controller.ts";
import { createApi, redeemPairingCode } from "./api.ts";
import { catalogEnterErrorMessage, shouldClearTokenOnCatalogError } from "./catalog-enter.ts";
import { copyTextSafe, MANUAL_COPY_HINT } from "./clipboard-copy.ts";
import { applyPairingCodeToDialog } from "./pairing-dialog-flow.ts";
import { decidePairLanding, takePairCodeFromLocation } from "./pairing-link.ts";
import { clearPairingOffer, paintPairingOffer } from "./pairing-offer.ts";
import { createPlayer, type PlayerState } from "./player.ts";
import { initAgenda } from "./render-agenda.ts";
import { renderList } from "./render-channels.ts";
import { clearLastChannelFromSession, resolveContinueTarget, readLastChannel } from "./continue-watching.ts";
import { clearToken, loadToken, saveToken } from "./session.ts";
import { getIncidents, subscribeIncidents } from "./diagnostics.ts";
import { renderDiagnosticsPanel } from "./render-diagnostics.ts";
import { renderStage } from "./render-stage.ts";
import { applyAdminChrome, applyAgendaAddWrap, agendaDeskTabVisible, parseSessionRole } from "./session-role.ts";
import { applyStoredTheme, renderThemeSwatches, toggleStoredTheme } from "./theme.ts";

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
    syncAgendaTab();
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
    syncAgendaTab();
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

function continueWatching() {
  const target = resolveContinueTarget(state.catalog, readLastChannel());
  if (!target) {
    ui.renderStage();
    return;
  }
  void playSource(state, ui, target.channel, target.source, { manual: false });
}

function onPlayerState(playerState: PlayerState) {
  handlePlayerState(state, ui, playerState);
}

function setDeskTab(tab: DeskTab) {
  state.activeDeskTab = tab;
  if (tab === "channels" && state.catalog.events.length === 0) agendaForced = false;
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
  syncAgendaTab();
}

/** Sin eventos la Agenda no compite con los canales: solo queda un acceso discreto. */
let agendaForced = false;

function syncAgendaTab() {
  const hasEvents = state.catalog.events.length > 0;
  if (hasEvents) agendaForced = false;
  const show = agendaDeskTabVisible({
    hasEvents,
    agendaForced,
    activeDeskTab: state.activeDeskTab,
  });
  dom.tabAgenda.hidden = !show;
  applyAgendaAddWrap(state.sessionRole, dom.agendaAddWrap, dom.agendaAddFirst, show);
}

applyStoredTheme();
renderThemeSwatches();
startClock();
startEngineBadgeRefresh();
syncFullscreenButton();

dom.themeButton.addEventListener("click", toggleStoredTheme);

dom.tabChannels.addEventListener("click", () => setDeskTab("channels"));
dom.tabAgenda.addEventListener("click", () => setDeskTab("agenda"));
dom.agendaAddFirst.addEventListener("click", () => {
  agendaForced = true;
  setDeskTab("agenda");
  dom.agendaCreateDetails.open = true;
  dom.agendaCreateDetails.scrollIntoView({ block: "nearest" });
});

dom.settingsOpen.addEventListener("click", openSettings);
dom.overlaySettings.addEventListener("click", openSettings);
dom.settingsClose.addEventListener("click", closeSettings);
dom.settingsDialog.addEventListener("click", (event) => {
  if (event.target === dom.settingsDialog) closeSettings();
});

function signOut() {
  closeSettings();
  closePairDialog();
  channelEditor.close();
  clearToken();
  clearLastChannelFromSession({ local: localStorage, session: sessionStorage });
  agendaForced = false;
  const currentApi = state.api;
  void (currentApi ? currentApi.clearHlsAuth().catch(() => undefined) : Promise.resolve())
    .then(() => state.player?.destroy())
    .then(() => {
      state.player = null;
      state.api = null;
      state.sessionRole = null;
      resetPlaybackRound(state, false);
      state.activeChannelId = null;
      state.activeSourceId = null;
      state.agendaEvents = [];
      state.catalog = { version: 1, channels: [], sources: [], events: [] };
      state.activeDeskTab = "channels";
      state.playerState = { phase: "idle", message: "", telemetry: null };
      dom.gate.reset();
      dom.pairRedeemForm.reset();
      dom.pairRedeemError.textContent = "";
      dom.pairLandingNotice.hidden = true;
      dom.pairLandingNotice.textContent = "";
      showGate();
    });
}

dom.logoutButton.addEventListener("click", signOut);
dom.signoutButton.addEventListener("click", signOut);

function gateRemember(): boolean {
  const box = dom.gate.elements.namedItem("remember");
  return box instanceof HTMLInputElement ? box.checked : true;
}

dom.pairRedeemForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const code = String(new FormData(dom.pairRedeemForm).get("code") ?? "").trim();
  dom.pairRedeemError.textContent = "";
  if (!/^\d{6}$/.test(code)) {
    dom.pairRedeemError.textContent = "El código debe tener 6 dígitos.";
    return;
  }
  void redeemPairingCode(code).then((token) => {
    saveToken(token, gateRemember());
    return enter(token);
  }).catch((error: unknown) => {
    dom.pairRedeemError.textContent = error instanceof Error ? error.message : "No se ha podido canjear el código.";
  });
});

let pairTimer: number | null = null;

function closePairDialog() {
  if (pairTimer !== null) {
    window.clearInterval(pairTimer);
    pairTimer = null;
  }
  if (dom.pairDialog.open) dom.pairDialog.close();
}

function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

async function openPairDialog() {
  if (!state.api) return;
  if (!dom.pairDialog.open) dom.pairDialog.showModal();
  clearPairingOffer({ codeEl: dom.pairCode, qrEl: dom.pairQr, linkEl: dom.pairLink });
  dom.pairStatus.textContent = "";
  dom.pairCountdown.textContent = "Generando el código.";
  dom.pairCopy.disabled = true;
  dom.pairCopyLink.disabled = true;
  dom.pairRenew.hidden = true;
  if (pairTimer !== null) window.clearInterval(pairTimer);
  pairTimer = null;
  try {
    const result = await state.api.createPairingCode();
    applyPairingCodeToDialog(dom.pairDialog.open, result, {
      setCode(code) {
        paintPairingOffer(
          { codeEl: dom.pairCode, qrEl: dom.pairQr, linkEl: dom.pairLink },
          window.location.origin,
          code,
        );
      },
      enableCopy() {
        dom.pairCopy.disabled = false;
        dom.pairCopyLink.disabled = false;
      },
      startCountdown(expiresAtIso) {
        const expiresAt = Date.parse(expiresAtIso);
        const tick = () => {
          const left = expiresAt - Date.now();
          if (left <= 0) {
            dom.pairCountdown.textContent = "El código ha caducado.";
            dom.pairCopy.disabled = true;
            dom.pairCopyLink.disabled = true;
            dom.pairRenew.hidden = false;
            if (pairTimer !== null) window.clearInterval(pairTimer);
            pairTimer = null;
            return;
          }
          dom.pairCountdown.textContent = `Caduca en ${formatCountdown(left)}.`;
        };
        tick();
        pairTimer = window.setInterval(tick, 1_000);
      },
    });
  } catch (error) {
    clearPairingOffer({ codeEl: dom.pairCode, qrEl: dom.pairQr, linkEl: dom.pairLink });
    dom.pairCountdown.textContent = "";
    dom.pairStatus.textContent = error instanceof Error ? error.message : "No se ha podido crear el código.";
    dom.pairRenew.hidden = false;
  }
}

dom.pairOpen.addEventListener("click", () => void openPairDialog());
dom.pairRenew.addEventListener("click", () => void openPairDialog());
dom.pairClose.addEventListener("click", closePairDialog);
dom.pairDialog.addEventListener("close", () => {
  if (pairTimer !== null) window.clearInterval(pairTimer);
  pairTimer = null;
  clearPairingOffer({ codeEl: dom.pairCode, qrEl: dom.pairQr, linkEl: dom.pairLink });
});
dom.pairCopy.addEventListener("click", () => {
  const code = dom.pairCode.textContent ?? "";
  if (!code) return;
  void copyTextSafe(code, navigator.clipboard).then((outcome) => {
    dom.pairStatus.textContent = outcome === "copied" ? "Código copiado." : MANUAL_COPY_HINT;
  });
});
dom.pairCopyLink.addEventListener("click", () => {
  const link = dom.pairLink.textContent ?? "";
  if (!link) return;
  void copyTextSafe(link, navigator.clipboard).then((outcome) => {
    if (outcome === "copied") {
      dom.pairStatus.textContent = "Enlace copiado.";
      return;
    }
    selectPairLink();
    dom.pairStatus.textContent = "No se ha podido copiar. El enlace está seleccionado: cópialo a mano.";
  });
});

function selectPairLink() {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(dom.pairLink);
  selection.removeAllRanges();
  selection.addRange(range);
}

dom.gate.addEventListener("submit", (event) => {
  event.preventDefault();
  const token = String(new FormData(dom.gate).get("token") ?? "");
  saveToken(token, gateRemember());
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
  void stopPlaybackOnState(state, ui);
});

dom.fullscreenButton.addEventListener("click", () => {
  void toggleFullscreen();
});

dom.fullscreenExit.addEventListener("click", () => {
  void toggleFullscreen();
});

document.addEventListener("fullscreenchange", syncFullscreenButton);
document.addEventListener("webkitfullscreenchange", syncFullscreenButton);

dom.continueWatching.addEventListener("click", () => {
  continueWatching();
});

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

renderDiagnosticsPanel(dom.diagnosticsPanel, getIncidents());
subscribeIncidents((incidents) => {
  renderDiagnosticsPanel(dom.diagnosticsPanel, incidents);
});

bindFocusNavigation(() => dom.settingsDialog.open || dom.channelDialog.open || dom.pairDialog.open || state.activeDeskTab !== "channels");

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || dom.settingsDialog.open || dom.channelDialog.open || dom.pairDialog.open) return;
  if (!state.pendingRemove) return;
  state.pendingRemove = null;
  ui.renderList();
});

const pendingPairCode = takePairCodeFromLocation(window.location, window.history);

void bootWithOptionalPair();

async function bootWithOptionalPair() {
  const stored = loadToken();
  if (stored) await enter(stored);
  else showGate();
  await applyPendingPairCode(pendingPairCode);
}

function showPairLandingNotice(message: string) {
  dom.pairLandingNotice.hidden = false;
  dom.pairLandingNotice.textContent = message;
}

function fillRedeemCode(code: string) {
  const field = dom.pairRedeemForm.elements.namedItem("code");
  if (field instanceof HTMLInputElement) field.value = code;
  dom.pairRedeemDetails.open = true;
}

async function applyPendingPairCode(code: string | null) {
  if (code === null) return;
  const onGate = !dom.gatePanel.hidden;
  const decision = decidePairLanding({
    code,
    authenticated: !onGate,
    role: state.sessionRole,
  });
  if (decision.kind === "ignore") return;
  if (decision.kind === "keep-session") {
    showPairLandingNotice(decision.message);
    return;
  }
  fillRedeemCode(code);
  if (decision.kind === "invalid") {
    dom.pairRedeemError.textContent = decision.message;
    return;
  }
  dom.pairRedeemError.textContent = "Canjeando el código.";
  try {
    const token = await redeemPairingCode(decision.code);
    saveToken(token, gateRemember());
    await enter(token);
  } catch (error) {
    showGate();
    fillRedeemCode(code);
    dom.pairRedeemError.textContent = error instanceof Error ? error.message : "No se ha podido canjear el código.";
  }
}

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js");
}

async function enter(token: string) {
  dom.boot.hidden = false;
  dom.gatePanel.hidden = true;
  dom.app.hidden = true;
  dom.settingsOpen.hidden = true;
  dom.pairOpen.hidden = true;
  dom.signoutButton.hidden = true;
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
    if (shouldClearTokenOnCatalogError(error)) clearToken();
    showGate();
    dom.gateError.textContent = catalogEnterErrorMessage(error);
    return;
  }

  state.sessionRole = null;
  try {
    const me = await state.api.me();
    state.sessionRole = parseSessionRole(me);
  } catch {
    state.sessionRole = null;
  }
  applyAdminChrome(state.sessionRole, {
    addForm: dom.addForm,
    importSection: dom.importSection,
    manageSection: dom.manageChannelsSection,
    pairOpen: dom.pairOpen,
    agendaCreateDetails: dom.agendaCreateDetails,
    agendaImportDetails: dom.agendaImportDetails,
  });
  syncAgendaTab();

  dom.boot.hidden = true;
  dom.app.hidden = false;
  dom.settingsOpen.hidden = false;
  dom.signoutButton.hidden = false;
  setDeskTab(state.activeDeskTab);
  ui.renderStage();
}

function showGate() {
  dom.boot.hidden = true;
  dom.gatePanel.hidden = false;
  dom.app.hidden = true;
  dom.settingsOpen.hidden = true;
  dom.pairOpen.hidden = true;
  dom.signoutButton.hidden = true;
}

function openSettings() {
  dom.addError.textContent = "";
  dom.importResult.textContent = "";
  if (!dom.settingsDialog.open) dom.settingsDialog.showModal();
}

function closeSettings() {
  if (dom.settingsDialog.open) dom.settingsDialog.close();
}

function activeFullscreenElement(): Element | null {
  const doc = document as Document & { webkitFullscreenElement?: Element | null };
  return document.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

async function toggleFullscreen() {
  try {
    if (activeFullscreenElement()) {
      const doc = document as Document & { webkitExitFullscreen?: () => Promise<void> | void };
      if (document.exitFullscreen) {
        await document.exitFullscreen();
      } else {
        await doc.webkitExitFullscreen?.();
      }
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
  const active = Boolean(activeFullscreenElement());
  dom.fullscreenButton.textContent = active ? "Salir de pantalla completa" : "Pantalla completa";
  dom.fullscreenButton.setAttribute("aria-pressed", active ? "true" : "false");
  dom.fullscreenExit.hidden = !active;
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
      await stopPlaybackOnState(state, ui);
    }
    state.catalog = await state.api.removeChannel(id);
    ui.renderList();
    ui.renderStage();
  } catch (error) {
    dom.catalogError.hidden = false;
    dom.catalogError.textContent = error instanceof Error ? error.message : "No se ha podido quitar.";
  }
}
