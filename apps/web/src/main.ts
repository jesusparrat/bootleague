import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/bricolage-grotesque/wght.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "./styles.css";
import "./devices-panel.css";
import { createAppState, type DeskTab } from "./app-state.ts";
import { activeSelection, channelSources, nextSourceForActive } from "./catalog-view.ts";
import { initChannelEditor } from "./channel-editor.ts";
import { startClock } from "./clock.ts";
import { createAccountsPanel, type AccountsPanel } from "./accounts-panel.ts";
import { createDevicesPanel, type DevicesPanel } from "./devices-panel.ts";
import { dom } from "./dom.ts";
import { startEngineBadgeRefresh } from "./engine-badge.ts";
import { bindFocusNavigation } from "./focus-nav.ts";
import { createLogoLoader, type LogoLoader } from "./logo-loader.ts";
import { initCatalogCheckPanel } from "./catalog-check-panel.ts";
import { initM3uSourcesPanel, parseGroupFilterInput } from "./m3u-sources-panel.ts";
import {
  handlePlaybackFailure,
  handlePlayerState,
  playSource,
  resetPlaybackRound,
  stopPlayback as stopPlaybackOnState,
} from "./playback-controller.ts";
import { ApiError, createApi, redeemInviteToken, redeemPairingCode } from "./api.ts";
import {
  formatTvCodeDisplay,
  isCompleteTvCode,
  sanitizeTvCodeInput,
  tvApproveErrorMessage,
} from "./device-flow.ts";
import {
  detectInviteBrowserContext,
  inviteBrowserNotice,
  IOS_SAFARI_AFTER_ACTIVATION_NOTE,
  takeInviteTokenFromLocation,
  type PendingInvite,
} from "./invite-link.ts";
import {
  catalogEnterErrorMessage,
  isRecoverableCatalogError,
  shouldClearTokenOnCatalogError,
} from "./catalog-enter.ts";
import { clearBootLeagueCachesAndReload } from "./net-retry.ts";
import { copyTextSafe, MANUAL_COPY_HINT } from "./clipboard-copy.ts";
import { createFullscreenAdapter, restoreAfterFullscreenExit } from "./fullscreen.ts";
import { applyPairingCodeToDialog, suggestDeviceName } from "./pairing-dialog-flow.ts";
import {
  decidePairLanding,
  dismissIosStandaloneNotice,
  IOS_STANDALONE_PAIR_NOTE,
  isIosStandaloneNoticeDismissed,
  PAIRING_CODE_RE,
  redeemPairAndEnter,
  takePairCodeFromLocation,
  type EnterOutcome,
} from "./pairing-link.ts";
import { clearPairingOffer, paintPairingOffer } from "./pairing-offer.ts";
import { createPlayerControls } from "./player-controls.ts";
import { createPlayer, type PlayerState } from "./player.ts";
import { initAgenda } from "./render-agenda.ts";
import { renderList } from "./render-channels.ts";
import { clearLastChannelFromSession, resolveContinueTarget, readLastChannel } from "./continue-watching.ts";
import { clearToken, loadToken, saveToken } from "./session.ts";
import { getIncidents, subscribeIncidents } from "./diagnostics.ts";
import { renderDiagnosticsPanel } from "./render-diagnostics.ts";
import { renderStage } from "./render-stage.ts";
import {
  applyAdminChrome,
  applyAgendaAddWrap,
  agendaDeskTabVisible,
  enterWithFailClosedRole,
} from "./session-role.ts";
import { applyStoredTheme, renderThemeSwatches, toggleStoredTheme } from "./theme.ts";
import { readFavoriteChannelIds, toggleFavoriteChannelId } from "./favorites.ts";

const state = createAppState();
state.favoriteChannelIds = readFavoriteChannelIds();
let cancelCatalogAutoRetry: (() => void) | null = null;

const ui = {
  renderList() {
    renderList(state, listActions);
  },
  renderStage() {
    renderStage(state, stageActions);
  },
  onUnauthorized(message: string) {
    signOutWithMessage(message);
  },
};

let logoLoader: LogoLoader | null = null;
let devicesPanel: DevicesPanel | null = null;
let accountsPanel: AccountsPanel | null = null;
let pendingInvite: PendingInvite | null = null;

function disposeLogoLoader() {
  logoLoader?.dispose();
  logoLoader = null;
}

function destroyAccountsPanel() {
  accountsPanel?.destroy();
  accountsPanel = null;
  dom.accountsPanelSlot.hidden = true;
  dom.accountsPanelSlot.replaceChildren();
}

function syncAccountsPanel() {
  if (state.sessionRole !== "admin" || !state.api) {
    destroyAccountsPanel();
    return;
  }
  destroyAccountsPanel();
  dom.accountsPanelSlot.hidden = false;
  accountsPanel = createAccountsPanel({
    container: dom.accountsPanelSlot,
    api: state.api,
    onUnauthorized: () => {
      signOutWithMessage("Tu sesión ha caducado o ha sido revocada.");
    },
    onAccountRevoked: () => {
      void devicesPanel?.refresh();
    },
  });
}

function destroyDevicesPanel() {
  devicesPanel?.destroy();
  devicesPanel = null;
  dom.devicesPanelSlot.hidden = true;
  dom.devicesPanelSlot.replaceChildren();
}

function syncDevicesPanel() {
  if (state.sessionRole !== "admin" || !state.api) {
    destroyDevicesPanel();
    return;
  }
  destroyDevicesPanel();
  dom.devicesPanelSlot.hidden = false;
  devicesPanel = createDevicesPanel({
    container: dom.devicesPanelSlot,
    api: state.api,
    currentDeviceId: state.currentDeviceId,
    onUnauthorized: () => {
      signOutWithMessage("Tu sesión ha caducado o ha sido revocada.");
    },
  });
}

const channelEditor = initChannelEditor(state, {
  onCatalogUpdated() {
    ui.renderList();
    ui.renderStage();
    agenda.render();
    syncAgendaTab();
  },
  onBeforeOpen(dialog) {
    captureDialogReturnFocus(dialog);
  },
  onAfterOpen() {
    syncModalScrollLock();
  },
});

function scrollStageIntoViewIfNeeded() {
  const rect = dom.stageFrame.getBoundingClientRect();
  if (rect.top < 0 || rect.bottom > window.innerHeight) {
    dom.stageFrame.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

const agenda = initAgenda(state, {
  onPlayChannel(channelId, sourceId) {
    const channel = state.catalog.channels.find((item) => item.id === channelId);
    const source = channelSources(state.catalog, channelId).find((item) => item.id === sourceId);
    if (!channel || !source) return;
    scrollStageIntoViewIfNeeded();
    void playSource(state, ui, channel, source, { manual: false });
  },
  onCatalogUpdated() {
    ui.renderList();
    ui.renderStage();
    syncAgendaTab();
  },
});

const m3uSourcesPanel = initM3uSourcesPanel({
  form: dom.m3uSourceForm,
  statusEl: dom.m3uSourcesStatus,
  emptyEl: dom.m3uSourcesEmpty,
  listEl: dom.m3uSourcesList,
  getApi: () => state.api,
  onCatalogUpdated(catalog) {
    state.catalog = catalog;
    ui.renderList();
    ui.renderStage();
    agenda.render();
  },
});

const catalogCheckPanel = initCatalogCheckPanel({
  button: dom.catalogCheckButton,
  modeSelect: dom.catalogCheckMode,
  statusEl: dom.catalogCheckStatus,
  summaryEl: dom.catalogCheckSummary,
  listEl: dom.catalogCheckList,
  getApi: () => state.api,
  onCatalogReordered: async () => {
    if (!state.api) return;
    state.catalog = await state.api.catalog();
    ui.renderList();
    ui.renderStage();
    agenda.render();
  },
});

const listActions = {
  onPlayChannel(channelId: string, sourceId: string) {
    const channel = state.catalog.channels.find((item) => item.id === channelId);
    const source = channelSources(state.catalog, channelId).find((item) => item.id === sourceId);
    if (!channel || !source) return;
    scrollStageIntoViewIfNeeded();
    void playSource(state, ui, channel, source, { manual: false });
  },
  onToggleFavorite(channelId: string) {
    state.favoriteChannelIds = toggleFavoriteChannelId(state.favoriteChannelIds, channelId);
    ui.renderList();
  },
  onEditChannel(channelId: string) {
    channelEditor.open(channelId);
  },
  onRemoveChannel(id: string) {
    void removeChannel(id);
  },
  loadLogo(url: string, signal?: AbortSignal) {
    return logoLoader ? logoLoader.load(url, signal) : Promise.resolve(null);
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
    agenda.setVisible(false);
    ui.renderList();
  } else {
    agenda.render();
    agenda.setVisible(true);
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
  dom.deskTabs.hidden = !show;
  dom.tabAgenda.hidden = !show;
  applyAgendaAddWrap(state.sessionRole, dom.agendaAddWrap, dom.agendaAddFirst, show);
}

applyStoredTheme();
renderThemeSwatches();
startClock();
startEngineBadgeRefresh();

dom.themeButton.addEventListener("click", toggleStoredTheme);

dom.tabChannels.addEventListener("click", () => setDeskTab("channels"));
dom.tabAgenda.addEventListener("click", () => setDeskTab("agenda"));
dom.agendaAddFirst.addEventListener("click", () => {
  agendaForced = true;
  setDeskTab("agenda");
  dom.agendaCreateDetails.open = true;
  dom.agendaCreateDetails.scrollIntoView({ block: "nearest" });
});

const dialogReturnFocus = new WeakMap<HTMLDialogElement, HTMLElement>();

function syncModalScrollLock(): boolean {
  const anyOpen = dom.settingsDialog.open || dom.pairDialog.open || dom.linkTvDialog.open || dom.channelDialog.open;
  document.documentElement.classList.toggle("modal-open", anyOpen);
  return anyOpen;
}

function captureDialogReturnFocus(dialog: HTMLDialogElement) {
  const active = document.activeElement;
  if (active instanceof HTMLElement && !dialog.contains(active)) {
    dialogReturnFocus.set(dialog, active);
  }
}

function bindModalBackdropAndFocus(dialog: HTMLDialogElement) {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) {
      dialog.close();
    }
  });
  dialog.addEventListener("close", () => {
    const anyOpen = syncModalScrollLock();
    const prev = dialogReturnFocus.get(dialog);
    dialogReturnFocus.delete(dialog);
    if (anyOpen || !prev || !prev.isConnected) return;
    const active = document.activeElement;
    const shouldRestore =
      !active
      || active === document.body
      || active === document.documentElement
      || dialog.contains(active);
    if (shouldRestore) {
      prev.focus();
    }
  });
  dialog.addEventListener("cancel", () => {
    syncModalScrollLock();
  });
}

bindModalBackdropAndFocus(dom.settingsDialog);
bindModalBackdropAndFocus(dom.pairDialog);
bindModalBackdropAndFocus(dom.linkTvDialog);
bindModalBackdropAndFocus(dom.channelDialog);

let linkTvAccountsLoadGen = 0;

function openLinkTvDialog() {
  if (!state.api) return;
  dom.linkTvForm.reset();
  dom.linkTvStatus.textContent = "";
  dom.linkTvSubmit.disabled = false;

  const needsAccountChoice = state.sessionRole === "admin" && !state.currentAccountId;
  dom.linkTvAccountWrap.hidden = !needsAccountChoice;
  dom.linkTvAccount.required = needsAccountChoice;
  dom.linkTvAccount.replaceChildren();

  if (!dom.linkTvDialog.open) {
    captureDialogReturnFocus(dom.linkTvDialog);
    dom.linkTvDialog.showModal();
    syncModalScrollLock();
    dom.linkTvCode.focus();
  }

  if (needsAccountChoice) {
    const loadGen = ++linkTvAccountsLoadGen;
    dom.linkTvSubmit.disabled = true;
    dom.linkTvStatus.textContent = "Cargando cuentas familiares...";
    void state.api.listAccounts().then((res) => {
      if (loadGen !== linkTvAccountsLoadGen || !dom.linkTvDialog.open) return;
      const active = res.accounts.filter((acc) => !acc.revokedAt);
      dom.linkTvAccount.replaceChildren();
      if (active.length === 0) {
        dom.linkTvSubmit.disabled = true;
        dom.linkTvStatus.textContent =
          "Crea primero una cuenta familiar en Ajustes > Cuentas e invitaciones para vincular una TV.";
        return;
      }
      for (const acc of active) {
        const opt = document.createElement("option");
        opt.value = acc.id;
        opt.textContent = acc.name;
        dom.linkTvAccount.append(opt);
      }
      dom.linkTvSubmit.disabled = false;
      dom.linkTvStatus.textContent = "";
    }).catch(() => {
      if (loadGen !== linkTvAccountsLoadGen || !dom.linkTvDialog.open) return;
      dom.linkTvSubmit.disabled = true;
      dom.linkTvStatus.textContent = "No se han podido cargar las cuentas familiares.";
    });
  }
}

function closeLinkTvDialog() {
  linkTvAccountsLoadGen += 1;
  if (dom.linkTvDialog.open) dom.linkTvDialog.close();
}

dom.linkTvOpen.addEventListener("click", openLinkTvDialog);
dom.linkTvClose.addEventListener("click", closeLinkTvDialog);

dom.linkTvCode.addEventListener("input", () => {
  const clean = sanitizeTvCodeInput(dom.linkTvCode.value);
  const formatted = formatTvCodeDisplay(clean);
  if (dom.linkTvCode.value !== formatted) {
    dom.linkTvCode.value = formatted;
  }
});

let approvingTv = false;

dom.linkTvForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (approvingTv || !state.api) return;
  const cleanCode = sanitizeTvCodeInput(dom.linkTvCode.value);
  if (!isCompleteTvCode(cleanCode)) {
    dom.linkTvStatus.textContent = tvApproveErrorMessage(400, "invalid_code");
    return;
  }
  const needsAccountChoice = state.sessionRole === "admin" && !state.currentAccountId;
  const selectedAccountId = needsAccountChoice ? dom.linkTvAccount.value.trim() : undefined;
  if (needsAccountChoice && !selectedAccountId) {
    dom.linkTvStatus.textContent = tvApproveErrorMessage(400, "account_required");
    return;
  }
  const deviceName = dom.linkTvName.value.trim() || undefined;
  approvingTv = true;
  dom.linkTvSubmit.disabled = true;
  const originalLabel = dom.linkTvSubmit.textContent ?? "Vincular TV";
  dom.linkTvSubmit.textContent = "Vinculando...";
  dom.linkTvStatus.textContent = "";

  void state.api.approveDeviceFlow(cleanCode, deviceName, selectedAccountId).then((res) => {
    const preservedAccountId = selectedAccountId;
    dom.linkTvForm.reset();
    if (needsAccountChoice && preservedAccountId) {
      dom.linkTvAccount.value = preservedAccountId;
    }
    dom.linkTvStatus.textContent = `TV "${res.deviceName}" vinculada como lector. Ya puedes abrir los canales en la tele.`;
    void devicesPanel?.refresh();
    void accountsPanel?.refresh();
  }).catch((error: unknown) => {
    if (error instanceof ApiError) {
      if (error.status === 401 && error.code !== "device_flow_invalid_or_expired") {
        signOutWithMessage("Tu sesión ha caducado o ha sido revocada.");
        return;
      }
      dom.linkTvStatus.textContent = tvApproveErrorMessage(error.status, error.code, error.message);
    } else {
      dom.linkTvStatus.textContent = "No se ha podido vincular la TV.";
    }
  }).finally(() => {
    approvingTv = false;
    dom.linkTvSubmit.disabled = false;
    dom.linkTvSubmit.textContent = originalLabel;
  });
});

dom.settingsOpen.addEventListener("click", openSettings);
dom.overlaySettings.addEventListener("click", openSettings);
dom.settingsClose.addEventListener("click", closeSettings);

let catalogLoadedOnce = false;

function signOutWithMessage(message?: string) {
  void fullscreen.exit();
  closeSettings();
  closePairDialog();
  closeLinkTvDialog();
  channelEditor.close();
  agenda.setVisible(false);
  disposeLogoLoader();
  destroyAccountsPanel();
  destroyDevicesPanel();
  m3uSourcesPanel.clear();
  catalogCheckPanel.clear();
  clearToken();
  clearLastChannelFromSession({ local: localStorage, session: sessionStorage });
  catalogLoadedOnce = false;
  agendaForced = false;
  state.catalogOpError = "";
  state.agendaShowFinished = false;
  const currentApi = state.api;
  unsubscribePlayerSnapshot?.();
  unsubscribePlayerSnapshot = null;
  void (currentApi
    ? Promise.allSettled([currentApi.clearHlsAuth(), currentApi.logout()])
    : Promise.resolve())
    .then(() => state.player?.destroy())
    .then(() => {
      state.player = null;
      state.api = null;
      state.sessionRole = null;
      state.currentDeviceId = null;
      state.currentAccountId = null;
      resetPlaybackRound(state, false);
      state.activeChannelId = null;
      state.activeSourceId = null;
      state.agendaEvents = [];
      state.catalog = { version: 1, channels: [], sources: [], events: [] };
      state.activeDeskTab = "channels";
      state.playerState = {
        phase: "idle",
        message: "",
        telemetry: null,
        hasPlayedCurrentGeneration: false,
        rebufferStalled: false,
        rebufferAnnounced: false,
      };
      dom.gate.reset();
      dom.pairRedeemForm.reset();
      prefillPairRedeemName();
      dom.pairRedeemError.textContent = "";
      showGate();
      if (message) dom.gateError.textContent = message;
    });
}

function prefillPairRedeemName() {
  const suggested = suggestDeviceName(navigator.userAgent);
  if (!dom.pairRedeemName.value.trim()) {
    dom.pairRedeemName.value = suggested;
  }
  if (!dom.inviteRedeemName.value.trim()) {
    dom.inviteRedeemName.value = suggested;
  }
}

prefillPairRedeemName();

function currentInviteBrowserContext() {
  const nav = navigator as Navigator & { standalone?: boolean };
  const standaloneMedia = typeof window.matchMedia === "function"
    && window.matchMedia("(display-mode: standalone)").matches;
  return detectInviteBrowserContext({
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
    standalone: Boolean(nav.standalone) || standaloneMedia,
  });
}

function renderInvitePanel() {
  if (!pendingInvite) {
    dom.invitePanel.hidden = true;
    dom.pairRedeemForm.hidden = false;
    dom.gateManualDetails.hidden = false;
    return;
  }
  dom.invitePanel.hidden = false;
  dom.pairRedeemForm.hidden = true;
  dom.gateManualDetails.hidden = true;
  dom.inviteRedeemError.textContent = "";
  prefillPairRedeemName();

  const browserCtx = currentInviteBrowserContext();
  const notice = inviteBrowserNotice(browserCtx);
  const blockRedeemInWebView = browserCtx.needsOpenInSafari;
  dom.inviteRedeemSubmit.disabled = blockRedeemInWebView;
  dom.inviteRedeemName.disabled = blockRedeemInWebView;
  if (notice) {
    dom.inviteBrowserNotice.hidden = false;
    dom.inviteBrowserNoticeText.textContent = notice;
    dom.inviteCopyLink.hidden = !blockRedeemInWebView;
  } else {
    dom.inviteBrowserNotice.hidden = true;
    dom.inviteBrowserNoticeText.textContent = "";
    dom.inviteCopyLink.hidden = true;
  }
}

dom.inviteCopyLink.addEventListener("click", () => {
  if (!pendingInvite) return;
  void copyTextSafe(pendingInvite.shareUrl, navigator.clipboard).then((res) => {
    dom.inviteRedeemError.textContent = res === "copied"
      ? "Enlace copiado. Pégalo en Safari para activar tu acceso."
      : MANUAL_COPY_HINT;
  });
});

dom.inviteCancel.addEventListener("click", () => {
  pendingInvite = null;
  dom.inviteRedeemError.textContent = "";
  renderInvitePanel();
});

let redeemingInvite = false;

dom.inviteRedeemForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (redeemingInvite || !pendingInvite) return;
  if (currentInviteBrowserContext().needsOpenInSafari) {
    dom.inviteRedeemError.textContent = "Abre primero este enlace en Safari para no gastar la invitación en un navegador integrado.";
    return;
  }
  const activeInvite = pendingInvite;
  const deviceName = dom.inviteRedeemName.value.trim() || undefined;
  dom.inviteRedeemError.textContent = "";
  dom.gateError.textContent = "";
  redeemingInvite = true;
  dom.inviteRedeemSubmit.disabled = true;
  const originalLabel = dom.inviteRedeemSubmit.textContent ?? "Activar mi acceso";
  dom.inviteRedeemSubmit.textContent = "Activando...";

  void redeemInviteToken(activeInvite.token, deviceName).then(async () => {
    pendingInvite = null;
    clearToken();
    const browserCtx = currentInviteBrowserContext();
    const outcome = await enter(null);
    if (outcome === "ok") {
      renderInvitePanel();
      if (browserCtx.isIos && !browserCtx.isStandalone) {
        showPairLandingNotice(IOS_SAFARI_AFTER_ACTIVATION_NOTE);
      }
    }
  }).catch((error: unknown) => {
    dom.inviteRedeemError.textContent = error instanceof Error
      ? error.message
      : "No se ha podido activar la invitación.";
  }).finally(() => {
    redeemingInvite = false;
    dom.inviteRedeemSubmit.disabled = false;
    dom.inviteRedeemSubmit.textContent = originalLabel;
  });
});

function signOut() {
  signOutWithMessage();
}

dom.logoutButton.addEventListener("click", signOut);
dom.signoutButton.addEventListener("click", signOut);

function gateRemember(): boolean {
  const box = dom.gate.elements.namedItem("remember");
  return box instanceof HTMLInputElement ? box.checked : true;
}

const pairCodeField = dom.pairRedeemForm.elements.namedItem("code");
if (pairCodeField instanceof HTMLInputElement) {
  pairCodeField.addEventListener("input", () => {
    const digits = pairCodeField.value.replace(/\D/g, "").slice(0, 6);
    if (pairCodeField.value !== digits) {
      pairCodeField.value = digits;
    }
  });
}

let redeemingPairCode = false;

dom.pairRedeemForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (redeemingPairCode) return;
  const data = new FormData(dom.pairRedeemForm);
  const code = String(data.get("code") ?? "").replace(/\D/g, "").slice(0, 6);
  const rawName = String(data.get("name") ?? "").trim();
  const deviceName = rawName || undefined;
  dom.pairRedeemError.textContent = "";
  dom.gateError.textContent = "";
  redeemingPairCode = true;
  const submitBtn = dom.pairRedeemForm.querySelector<HTMLButtonElement>('button[type="submit"]');
  const originalLabel = submitBtn?.textContent ?? "Canjear código";
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "Canjeando...";
  }
  void redeemPairAndEnter({
    code,
    redeem: (c) => redeemPairingCode(c, deviceName),
    saveToken: (token) => saveToken(token, gateRemember()),
    enter: (token) => enter(token),
    userAgent: navigator.userAgent,
  }).then((result) => {
    if (result.status === "redeem-error") {
      dom.pairRedeemError.textContent = result.message;
      return;
    }
    dom.pairRedeemError.textContent = "";
    if (result.status === "ok" && result.note) {
      showPairNote(result.note);
    } else if (result.status === "network-error") {
      showCatalogRetryNotice(result.token, result.message);
    }
  }).finally(() => {
    redeemingPairCode = false;
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = originalLabel;
    }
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
  if (!dom.pairDialog.open) {
    captureDialogReturnFocus(dom.pairDialog);
    dom.pairDialog.showModal();
    syncModalScrollLock();
    dom.pairClose.focus();
  }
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

let enteringManualGate = false;

dom.gate.addEventListener("submit", (event) => {
  event.preventDefault();
  if (enteringManualGate) return;
  const token = String(new FormData(dom.gate).get("token") ?? "");
  saveToken(token, gateRemember());
  enteringManualGate = true;
  const submitBtn = dom.gate.querySelector<HTMLButtonElement>('button[type="submit"]');
  const originalLabel = submitBtn?.textContent ?? "Entrar";
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "Entrando...";
  }
  void enter(token).finally(() => {
    enteringManualGate = false;
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = originalLabel;
    }
  });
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
  const data = new FormData(dom.importForm);
  const text = String(data.get("text") ?? "");
  const groups = parseGroupFilterInput(String(data.get("groups") ?? ""));
  dom.importResult.textContent = "";
  void state.api.importM3u(text, groups).then((result) => {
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

const anyDialogOpen = () => dom.settingsDialog.open || dom.channelDialog.open || dom.pairDialog.open || dom.linkTvDialog.open;

let unsubscribePlayerSnapshot: (() => void) | null = null;

const fullscreen = createFullscreenAdapter({
  container: dom.stageFrame,
  video: dom.video,
  onChange: () => syncFullscreenButton(),
  onPlaybackSync: () => {
    state.player?.syncFromVideo();
  },
  onExit: () => {
    state.player?.syncFromVideo();
    playerControls.reveal();
    const restore = () => {
      restoreAfterFullscreenExit({
        stage: dom.stage,
        frame: dom.stageFrame,
        video: dom.video,
        focusTarget: dom.fullscreenButton,
        activeElement: document.activeElement,
        docBody: document.body,
        docElement: document.documentElement,
        dialogOpen: anyDialogOpen(),
      });
    };
    if (typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(restore);
    } else {
      restore();
    }
  },
  onResumeBlocked: (message) => {
    if (state.player) {
      state.player.syncFromVideo(message);
    } else {
      state.playerState = {
        phase: "paused",
        message,
        telemetry: state.playerState.telemetry,
        hasPlayedCurrentGeneration: state.playerState.hasPlayedCurrentGeneration,
        rebufferStalled: false,
        rebufferAnnounced: false,
      };
      ui.renderStage();
    }
    playerControls.reveal();
  },
});

const playerControls = createPlayerControls(
  {
    frame: dom.stageFrame,
    video: dom.video,
    bar: dom.playerControls,
    playPauseButton: dom.pcPlayPause,
    muteButton: dom.pcMute,
    volumeInput: dom.pcVolume,
    liveIndicator: dom.pcLive,
    fullscreenButton: dom.fullscreenButton,
  },
  {
    onPlay: () => {
      void state.player?.resume();
    },
    onPause: () => {
      state.player?.pause();
    },
    onToggleMute: () => {
      state.player?.toggleMute();
    },
    onSetVolume: (volume) => {
      state.player?.setVolume(volume);
    },
    onToggleFullscreen: () => {
      void toggleFullscreen();
    },
  },
  {
    isBlocked: anyDialogOpen,
    isFullscreen: () => fullscreen.isActive(),
    isFullscreenSupported: () => fullscreen.isSupported(),
  },
);

syncFullscreenButton();

dom.fullscreenExit.addEventListener("click", () => {
  void toggleFullscreen();
});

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

bindFocusNavigation(
  () => anyDialogOpen() || state.activeDeskTab !== "channels",
  anyDialogOpen,
);

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || dom.settingsDialog.open || dom.channelDialog.open || dom.pairDialog.open) return;
  if (!state.pendingRemove) return;
  state.pendingRemove = null;
  ui.renderList();
});

const pendingInviteAtLoad = takeInviteTokenFromLocation(window.location, window.history);
const pendingPairCode = takePairCodeFromLocation(window.location, window.history);

void bootWithOptionalPair();

async function bootWithOptionalPair() {
  if (pendingInviteAtLoad) {
    pendingInvite = pendingInviteAtLoad;
    showGate();
    return;
  }
  const stored = loadToken();
  if (stored) {
    await enter(stored);
  } else {
    const cookieOutcome = await enter(null, { silentUnauthorized: true });
    if (cookieOutcome === "unauthorized") {
      showGate();
    }
  }
  await applyPendingPairCode(pendingPairCode);
}

let iosStandaloneNoticeDismissed = isIosStandaloneNoticeDismissed();

function showPairLandingNotice(message: string) {
  dom.pairLandingNotice.hidden = false;
  dom.pairLandingNotice.classList.remove("is-dismissible");
  dom.pairLandingNotice.replaceChildren(document.createTextNode(message));
}

function showPairNote(note: string) {
  if (note !== IOS_STANDALONE_PAIR_NOTE) {
    showPairLandingNotice(note);
    return;
  }
  if (iosStandaloneNoticeDismissed || isIosStandaloneNoticeDismissed()) {
    dom.pairLandingNotice.hidden = true;
    dom.pairLandingNotice.classList.remove("is-dismissible");
    dom.pairLandingNotice.replaceChildren();
    return;
  }
  dom.pairLandingNotice.hidden = false;
  dom.pairLandingNotice.classList.add("is-dismissible");
  const text = document.createElement("span");
  text.textContent = note;
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "pair-notice-close";
  closeBtn.setAttribute("aria-label", "Cerrar aviso");
  closeBtn.textContent = "Cerrar";
  closeBtn.addEventListener("click", () => {
    iosStandaloneNoticeDismissed = true;
    dismissIosStandaloneNotice();
    dom.pairLandingNotice.hidden = true;
    dom.pairLandingNotice.classList.remove("is-dismissible");
    dom.pairLandingNotice.replaceChildren();
  });
  dom.pairLandingNotice.replaceChildren(text, closeBtn);
}

function showPairKeepOrReplaceChoice(message: string, code: string) {
  dom.pairLandingNotice.hidden = false;
  dom.pairLandingNotice.replaceChildren();
  const text = document.createElement("span");
  text.textContent = `${message} `;
  dom.pairLandingNotice.append(text);

  const keepBtn = document.createElement("button");
  keepBtn.type = "button";
  keepBtn.className = "btn-quiet";
  keepBtn.textContent = "Mantener sesión actual";
  keepBtn.addEventListener("click", () => {
    dom.pairLandingNotice.hidden = true;
    dom.pairLandingNotice.replaceChildren();
  });
  dom.pairLandingNotice.append(keepBtn);

  if (PAIRING_CODE_RE.test(code)) {
    const replaceBtn = document.createElement("button");
    replaceBtn.type = "button";
    replaceBtn.className = "btn-quiet";
    replaceBtn.textContent = "Sustituir por este dispositivo";
    replaceBtn.addEventListener("click", () => {
      replaceBtn.disabled = true;
      keepBtn.disabled = true;
      void redeemPairAndEnter({
        code,
        redeem: redeemPairingCode,
        saveToken: (token) => saveToken(token, gateRemember()),
        enter: (token) => enter(token),
        userAgent: navigator.userAgent,
      }).then((result) => {
        if (result.status === "redeem-error") {
          showPairLandingNotice(result.message);
          return;
        }
        dom.pairRedeemError.textContent = "";
        if (result.status === "ok") {
          if (result.note) {
            showPairNote(result.note);
          } else {
            dom.pairLandingNotice.hidden = true;
            dom.pairLandingNotice.replaceChildren();
          }
          return;
        }
        if (result.status === "network-error") {
          showCatalogRetryNotice(result.token, result.message);
        }
      });
    });
    dom.pairLandingNotice.append(document.createTextNode(" "), replaceBtn);
  }
}

function stopCatalogAutoRetry() {
  cancelCatalogAutoRetry?.();
  cancelCatalogAutoRetry = null;
}

function showCatalogRetryNotice(token: string | null, message: string) {
  stopCatalogAutoRetry();
  dom.pairLandingNotice.hidden = false;
  dom.pairLandingNotice.classList.add("is-dismissible");
  dom.pairLandingNotice.replaceChildren();
  const text = document.createElement("span");
  text.textContent = message;

  const actions = document.createElement("span");
  actions.className = "pair-notice-actions";

  let retrying = false;
  const retryBtn = document.createElement("button");
  retryBtn.type = "button";
  retryBtn.className = "btn-quiet";
  retryBtn.textContent = "Reintentar";

  const runRetry = () => {
    if (retrying) return;
    retrying = true;
    retryBtn.disabled = true;
    retryBtn.textContent = "Reintentando...";
    void enter(token).then((outcome) => {
      retrying = false;
      if (outcome === "network-error") {
        retryBtn.disabled = false;
        retryBtn.textContent = "Reintentar";
      }
    });
  };
  retryBtn.addEventListener("click", runRetry);

  const clearCacheBtn = document.createElement("button");
  clearCacheBtn.type = "button";
  clearCacheBtn.className = "btn-quiet";
  clearCacheBtn.textContent = "Recargar sin caché";
  clearCacheBtn.addEventListener("click", () => {
    clearCacheBtn.disabled = true;
    retryBtn.disabled = true;
    clearCacheBtn.textContent = "Limpiando caché...";
    stopCatalogAutoRetry();
    void clearBootLeagueCachesAndReload();
  });

  const onOnline = () => {
    if (!document.hidden) runRetry();
  };
  const onVisible = () => {
    if (!document.hidden && navigator.onLine !== false) runRetry();
  };
  window.addEventListener("online", onOnline);
  document.addEventListener("visibilitychange", onVisible);
  cancelCatalogAutoRetry = () => {
    window.removeEventListener("online", onOnline);
    document.removeEventListener("visibilitychange", onVisible);
  };

  actions.append(retryBtn, clearCacheBtn);
  dom.pairLandingNotice.append(text, actions);
  dom.boot.hidden = true;
  dom.app.hidden = !catalogLoadedOnce;
  dom.settingsOpen.hidden = false;
  dom.signoutButton.hidden = false;
}

function showMeRetryNotice(token: string | null) {
  dom.pairLandingNotice.hidden = false;
  dom.pairLandingNotice.replaceChildren();
  const text = document.createElement("span");
  text.textContent = "No se han podido comprobar los permisos de este dispositivo. Los controles de administración están ocultos. ";
  const retryBtn = document.createElement("button");
  retryBtn.type = "button";
  retryBtn.className = "btn-quiet";
  retryBtn.textContent = "Reintentar";
  retryBtn.addEventListener("click", () => {
    retryBtn.disabled = true;
    void enter(token).then((outcome) => {
      if (outcome === "ok" && state.sessionRole !== null) {
        dom.pairLandingNotice.hidden = true;
        dom.pairLandingNotice.replaceChildren();
      } else {
        retryBtn.disabled = false;
      }
    });
  });
  dom.pairLandingNotice.append(text, retryBtn);
}

function fillRedeemCode(code: string) {
  const field = dom.pairRedeemForm.elements.namedItem("code");
  if (field instanceof HTMLInputElement) field.value = code;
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
    showPairKeepOrReplaceChoice(decision.message, decision.code);
    return;
  }
  fillRedeemCode(code);
  if (decision.kind === "invalid") {
    dom.pairRedeemError.textContent = decision.message;
    return;
  }
  dom.pairRedeemError.textContent = "Canjeando el código.";
  const result = await redeemPairAndEnter({
    code: decision.code,
    redeem: redeemPairingCode,
    saveToken: (token) => saveToken(token, gateRemember()),
    enter: (token) => enter(token),
    userAgent: navigator.userAgent,
  });
  if (result.status === "redeem-error") {
    showGate();
    fillRedeemCode(code);
    dom.pairRedeemError.textContent = result.message;
    return;
  }
  dom.pairRedeemError.textContent = "";
  if (result.status === "ok" && result.note) {
    showPairNote(result.note);
  } else if (result.status === "network-error") {
    showCatalogRetryNotice(result.token, result.message);
  }
}

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js");
}

async function enter(
  token: string | null,
  opts: { silentUnauthorized?: boolean } = {},
): Promise<EnterOutcome> {
  stopCatalogAutoRetry();
  dom.boot.hidden = false;
  dom.gatePanel.hidden = true;
  dom.app.hidden = true;
  dom.settingsOpen.hidden = true;
  dom.linkTvOpen.hidden = true;
  dom.pairOpen.hidden = true;
  dom.signoutButton.hidden = true;
  dom.gateError.textContent = "";

  unsubscribePlayerSnapshot?.();
  unsubscribePlayerSnapshot = null;
  disposeLogoLoader();
  destroyAccountsPanel();
  destroyDevicesPanel();
  state.currentDeviceId = null;
  await state.player?.destroy();
  state.api = createApi(token);
  logoLoader = createLogoLoader({ fetchLogo: state.api.fetchLogo });
  state.player = createPlayer(dom.video, state.api, token, onPlayerState, {
    onFatal: (failure) => void handlePlaybackFailure(state, ui, failure),
    onManualPause: () => fullscreen.markManualPause(),
    onSourceSwitch: () => fullscreen.cancelPendingResume(),
  });
  unsubscribePlayerSnapshot = state.player.subscribe((snapshot) => {
    playerControls.update(snapshot);
  });

  const chromeTargets = {
    addForm: dom.addForm,
    importSection: dom.importSection,
    manageSection: dom.manageChannelsSection,
    pairOpen: dom.pairOpen,
    agendaCreateDetails: dom.agendaCreateDetails,
    agendaImportDetails: dom.agendaImportDetails,
  };

  const flow = await enterWithFailClosedRole({
    setRole: (role) => {
      state.sessionRole = role;
    },
    applyChrome: (role) => {
      applyAdminChrome(role, chromeTargets);
      syncAccountsPanel();
      syncDevicesPanel();
      syncAgendaTab();
    },
    loadCatalog: async () => {
      state.catalog = await state.api!.catalog();
      state.agendaEvents = state.catalog.events;
    },
    loadMe: async () => {
      const me = await state.api!.me();
      state.currentDeviceId = typeof me.deviceId === "string" && me.deviceId ? me.deviceId : null;
      state.currentAccountId = typeof me.accountId === "string" && me.accountId ? me.accountId : null;
      return me;
    },
  });

  if (flow.status === "catalog-error") {
    const error = flow.error;
    if (shouldClearTokenOnCatalogError(error)) {
      disposeLogoLoader();
      destroyAccountsPanel();
      destroyDevicesPanel();
      state.currentDeviceId = null;
      state.currentAccountId = null;
      clearToken();
      showGate();
      if (!opts.silentUnauthorized) {
        dom.gateError.textContent = catalogEnterErrorMessage(error);
      }
      return "unauthorized";
    }
    const isNetworkOrServer = isRecoverableCatalogError(error);
    const message = catalogEnterErrorMessage(error);
    if (isNetworkOrServer) {
      showCatalogRetryNotice(token, message);
      return "network-error";
    }
    disposeLogoLoader();
    destroyAccountsPanel();
    destroyDevicesPanel();
    state.currentDeviceId = null;
    state.currentAccountId = null;
    showGate();
    if (!opts.silentUnauthorized) {
      dom.gateError.textContent = message;
    }
    return "unauthorized";
  }

  catalogLoadedOnce = true;
  dom.boot.hidden = true;
  dom.app.hidden = false;
  dom.settingsOpen.hidden = false;
  dom.linkTvOpen.hidden = false;
  dom.signoutButton.hidden = false;
  dom.pairLandingNotice.hidden = true;
  dom.pairLandingNotice.classList.remove("is-dismissible");
  dom.pairLandingNotice.replaceChildren();
  setDeskTab(state.activeDeskTab);
  ui.renderStage();
  if (flow.meFailed) {
    showMeRetryNotice(token);
  }
  return "ok";
}

function showGate() {
  stopCatalogAutoRetry();
  agenda.setVisible(false);
  destroyAccountsPanel();
  destroyDevicesPanel();
  dom.pairLandingNotice.hidden = true;
  dom.pairLandingNotice.classList.remove("is-dismissible");
  dom.pairLandingNotice.replaceChildren();
  dom.gateManualDetails.open = false;
  dom.boot.hidden = true;
  dom.gatePanel.hidden = false;
  dom.app.hidden = true;
  dom.settingsOpen.hidden = true;
  dom.linkTvOpen.hidden = true;
  dom.pairOpen.hidden = true;
  dom.signoutButton.hidden = true;
  renderInvitePanel();
}

function openSettings() {
  dom.addError.textContent = "";
  dom.importResult.textContent = "";
  if (!dom.settingsDialog.open) {
    captureDialogReturnFocus(dom.settingsDialog);
    dom.settingsDialog.showModal();
    syncModalScrollLock();
    dom.settingsClose.focus();
  }
  if (accountsPanel) {
    void accountsPanel.refresh();
  }
  if (devicesPanel) {
    void devicesPanel.refresh();
  }
  if (state.sessionRole === "admin") {
    void m3uSourcesPanel.refresh();
  }
}

function closeSettings() {
  if (dom.settingsDialog.open) dom.settingsDialog.close();
}

async function toggleFullscreen() {
  if (!fullscreen.isSupported()) return;
  const result = await fullscreen.toggle();
  if (!result.ok) {
    state.playerState = {
      ...state.playerState,
      message: result.message,
    };
    dom.stageStatus.textContent = result.message;
  }
}

function syncFullscreenButton() {
  const supported = fullscreen.isSupported();
  const active = supported && fullscreen.isActive();
  const label = active ? "Salir de pantalla completa" : "Pantalla completa";
  const labelEl = dom.fullscreenButton.querySelector<HTMLElement>(".pc-btn-label");
  if (labelEl) {
    labelEl.textContent = label;
  }
  dom.fullscreenButton.hidden = !supported;
  dom.fullscreenButton.disabled = !supported;
  dom.fullscreenButton.setAttribute("aria-label", label);
  dom.fullscreenButton.setAttribute("aria-pressed", active ? "true" : "false");
  dom.fullscreenExit.hidden = !active;
  playerControls.syncFullscreen(active);
}

async function removeChannel(id: string) {
  if (!state.api) return;
  if (state.pendingRemove !== id) {
    state.pendingRemove = id;
    ui.renderList();
    return;
  }
  state.pendingRemove = null;
  state.catalogOpError = "";
  try {
    if (state.activeChannelId === id) {
      await stopPlaybackOnState(state, ui);
    }
    state.catalog = await state.api.removeChannel(id);
    ui.renderList();
    ui.renderStage();
  } catch (error) {
    state.catalogOpError = error instanceof Error ? error.message : "No se ha podido quitar.";
    ui.renderList();
  }
}
