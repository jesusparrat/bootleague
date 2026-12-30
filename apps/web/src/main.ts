import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/bricolage-grotesque/wght.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "./styles.css";
import "./devices-panel.css";
import type { CapabilitiesResponse } from "@bootleague/domain";
import { createAdminDock } from "./admin-dock.ts";
import { createAppState, type DeskTab } from "./app-state.ts";
import { activeSelection, channelSources, nextSourceForActive } from "./catalog-view.ts";
import { initChannelEditor } from "./channel-editor.ts";
import { startClock } from "./clock.ts";
import { createAccountsPanel, type AccountsPanel } from "./accounts-panel.ts";
import { createDevicesPanel, type DevicesPanel } from "./devices-panel.ts";
import { dom } from "./dom.ts";
import { createEngineBadgeController } from "./engine-badge.ts";
import { bindFocusNavigation } from "./focus-nav.ts";
import { createLogoLoader, type LogoLoadOptions, type LogoLoader } from "./logo-loader.ts";
import { initCatalogCheckPanel } from "./catalog-check-panel.ts";
import { initM3uSourcesPanel, parseGroupFilterInput } from "./m3u-sources-panel.ts";
import {
  handlePlaybackFailure,
  handlePlayerState,
  playSource,
  resetPlaybackRound,
  stopPlayback as stopPlaybackOnState,
} from "./playback-controller.ts";
import { ApiError, createApi, fetchCapabilities, redeemInviteToken } from "./api.ts";
import { DEFAULT_FAIL_CLOSED_CAPABILITIES } from "./capabilities.ts";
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
import { suggestDeviceName } from "./pairing-dialog-flow.ts";
import { type EnterOutcome } from "./pairing-link.ts";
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
  canManageCatalog,
  deskTabsBarVisible,
  enterWithFailClosedRole,
} from "./session-role.ts";
import { applyStoredTheme, renderThemeSwatches, toggleStoredTheme } from "./theme.ts";
import { readFavoriteChannelIds, toggleFavoriteChannelId } from "./favorites.ts";
import { parseUrlViewState, syncUrlViewState } from "./url-state.ts";

const state = createAppState();
state.favoriteChannelIds = readFavoriteChannelIds();
const initialViewState = parseUrlViewState(window.location.search);
state.activeDeskTab = initialViewState.tab;
state.channelCategory = initialViewState.category;
state.section = initialViewState.section;
state.group = initialViewState.group;
state.agendaDay = initialViewState.day;
state.agendaSportGroup = initialViewState.sportGroup;
state.agendaCompetition = initialViewState.competition;
state.agendaFrom = initialViewState.from;
state.agendaTo = initialViewState.to;
state.agendaShowFinished = initialViewState.finished;

const adminDock = createAdminDock({
  adminTools: dom.adminTools,
  panelSlot: dom.adminPanelSlot,
  settingsSlot: dom.settingsAdminSlot,
});

function syncCurrentViewToUrl(mode: "push" | "replace" = "push") {
  syncUrlViewState(
    {
      tab: state.activeDeskTab,
      category: state.channelCategory,
      section: state.section,
      group: state.group,
      day: state.agendaDay,
      sportGroup: state.agendaSportGroup,
      competition: state.agendaCompetition,
      from: state.agendaFrom,
      to: state.agendaTo,
      finished: state.agendaShowFinished,
    },
    mode,
  );
}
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
    publicOrigin: serverCapabilities.ingress === "admin" ? serverCapabilities.publicOrigin : undefined,
    onUnauthorized: () => {
      signOutWithMessage("Tu sesión ha caducado o ha sido revocada.");
    },
    onAccountRevoked: () => {
      void devicesPanel?.refresh();
    },
    onAccountPurged: () => {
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
  onFilterChange(mode?: "push" | "replace") {
    syncCurrentViewToUrl(mode ?? "push");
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
  onFilterChange(mode?: "push" | "replace") {
    syncCurrentViewToUrl(mode ?? "push");
  },
  loadLogo(url: string, signal?: AbortSignal, options?: LogoLoadOptions) {
    return logoLoader ? logoLoader.load(url, signal, options) : Promise.resolve(null);
  },
  loadLogoResult(url: string, signal?: AbortSignal, options?: LogoLoadOptions) {
    return logoLoader
      ? logoLoader.loadResult(url, signal, options)
      : Promise.resolve({ status: "error" as const });
  },
  onLogoRateLimitClear(listener: () => void) {
    return logoLoader ? logoLoader.onRateLimitClear(listener) : () => {};
  },
};

const stageActions = {
  onPickSource(channelId: string, sourceId: string) {
    const channel = state.catalog.channels.find((item) => item.id === channelId);
    const source = channelSources(state.catalog, channelId).find((item) => item.id === sourceId);
    if (!channel || !source) return;
    void playSource(state, ui, channel, source, { manual: true });
  },
  isFullscreen() {
    return fullscreen.isActive();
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

function setDeskTab(tab: DeskTab, opts: { syncUrl?: boolean } = {}) {
  const safeTab: DeskTab = tab === "admin" && !canManageCatalog(state.sessionRole) ? "channels" : tab;
  state.activeDeskTab = safeTab;
  if (safeTab === "channels" || safeTab === "agenda") {
    state.lastContentDeskTab = safeTab;
  }
  if (safeTab === "channels" && state.catalog.events.length === 0) agendaForced = false;
  dom.app.dataset.deskTab = safeTab;

  const isChannels = safeTab === "channels";
  const isAgenda = safeTab === "agenda";
  const isAdmin = safeTab === "admin";

  dom.tabChannels.setAttribute("aria-selected", isChannels ? "true" : "false");
  dom.tabAgenda.setAttribute("aria-selected", isAgenda ? "true" : "false");
  dom.tabAdmin.setAttribute("aria-pressed", isAdmin ? "true" : "false");
  dom.tabChannels.tabIndex = isAgenda ? -1 : 0;
  dom.tabAgenda.tabIndex = isAgenda ? 0 : -1;

  dom.panelChannels.hidden = !isChannels;
  dom.panelAgenda.hidden = !isAgenda;
  dom.panelAdmin.hidden = !isAdmin;

  if (isChannels) {
    agenda.setVisible(false);
    ui.renderList();
  } else if (isAgenda) {
    agenda.render();
    agenda.setVisible(true);
    void agenda.refresh();
  } else {
    agenda.setVisible(false);
    dom.deskTitle.textContent = "Admin";
    dom.channelCount.textContent = "";
    if (!dom.settingsDialog.open) {
      adminDock.mountInPanel();
    }
    void accountsPanel?.refresh();
    void devicesPanel?.refresh();
    void m3uSourcesPanel.refresh();
  }

  if (catalogLoadedOnce) {
    ui.renderStage();
  }

  syncAgendaTab();
  if (opts.syncUrl !== false) {
    syncCurrentViewToUrl("push");
  }
}

window.addEventListener("popstate", () => {
  if (!catalogLoadedOnce) return;
  const next = parseUrlViewState(window.location.search);
  state.channelCategory = next.category;
  state.section = next.section;
  state.group = next.group;
  state.agendaDay = next.day;
  state.agendaSportGroup = next.sportGroup;
  state.agendaCompetition = next.competition;
  state.agendaFrom = next.from;
  state.agendaTo = next.to;
  state.agendaShowFinished = next.finished;

  let targetTab: DeskTab = next.tab;
  let shouldReplaceUrl = false;
  if (targetTab === "admin" && !canManageCatalog(state.sessionRole)) {
    targetTab = "channels";
    shouldReplaceUrl = true;
  } else if (targetTab === "agenda" && state.catalog.events.length === 0) {
    targetTab = "channels";
  }

  setDeskTab(targetTab, { syncUrl: false });
  if (shouldReplaceUrl) {
    syncCurrentViewToUrl("replace");
  }
});

/** Sin eventos la Agenda no compite con los canales: solo queda un acceso discreto. */
let agendaForced = false;

function syncAgendaTab() {
  const hasEvents = state.catalog.events.length > 0;
  if (hasEvents) agendaForced = false;
  const appVisible = catalogLoadedOnce && !dom.app.hidden;
  const showAgenda = appVisible && agendaDeskTabVisible({
    hasEvents,
    agendaForced,
    activeDeskTab: state.activeDeskTab,
  });
  const isAdmin = appVisible && canManageCatalog(state.sessionRole);
  dom.tabAgenda.hidden = !showAgenda;
  dom.tabAdmin.hidden = !isAdmin;
  dom.deskTabs.hidden = !appVisible || !deskTabsBarVisible({
    agendaVisible: showAgenda,
    role: state.sessionRole,
  });
  applyAgendaAddWrap(state.sessionRole, dom.agendaAddWrap, dom.agendaAddFirst, showAgenda);
  syncMastHeight();
}

const mastElement = document.querySelector<HTMLElement>(".mast");
function syncMastHeight() {
  if (!mastElement) return;
  const h = Math.ceil(mastElement.getBoundingClientRect().height);
  if (h > 0) {
    document.documentElement.style.setProperty("--mast-height", `${h}px`);
  }
}
if (mastElement && typeof ResizeObserver === "function") {
  new ResizeObserver(syncMastHeight).observe(mastElement);
}
window.addEventListener("resize", syncMastHeight);
syncMastHeight();

const engineBadge = createEngineBadgeController();

applyStoredTheme();
renderThemeSwatches();
startClock();

dom.themeButton.addEventListener("click", toggleStoredTheme);

function returnToContentTab() {
  const target: DeskTab = state.lastContentDeskTab === "agenda" && state.catalog.events.length > 0
    ? "agenda"
    : "channels";
  setDeskTab(target);
}

dom.tabChannels.addEventListener("click", () => setDeskTab("channels"));
dom.tabAgenda.addEventListener("click", () => setDeskTab("agenda"));
dom.tabAdmin.addEventListener("click", () => {
  if (state.activeDeskTab === "admin") {
    returnToContentTab();
  } else {
    setDeskTab("admin");
  }
});
dom.adminBack?.addEventListener("click", returnToContentTab);

for (const jumpBtn of document.querySelectorAll<HTMLButtonElement>("[data-admin-jump]")) {
  jumpBtn.addEventListener("click", () => {
    const targetKey = jumpBtn.dataset.adminJump;
    if (targetKey === "accounts") {
      dom.accountsPanelSlot.scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (targetKey === "devices") {
      dom.devicesPanelSlot.scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (targetKey === "channels") {
      dom.addDrawer.open = true;
      dom.addDrawer.scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (targetKey === "diagnostics") {
      dom.diagnosticsDrawer.open = true;
      dom.diagnosticsDrawer.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });
}
dom.agendaAddFirst.addEventListener("click", () => {
  agendaForced = true;
  setDeskTab("agenda");
  dom.agendaCreateDetails.open = true;
  dom.agendaCreateDetails.scrollIntoView({ block: "nearest" });
});

const dialogReturnFocus = new WeakMap<HTMLDialogElement, HTMLElement>();

function syncModalScrollLock(): boolean {
  const anyOpen = dom.settingsDialog.open || dom.linkTvDialog.open || dom.channelDialog.open;
  document.documentElement.classList.toggle("modal-open", anyOpen);
  return anyOpen;
}

function captureDialogReturnFocus(dialog: HTMLDialogElement) {
  const active = document.activeElement;
  if (active instanceof HTMLElement && !dialog.contains(active)) {
    dialogReturnFocus.set(dialog, active);
  }
}

function bindModalBackdropAndFocus(
  dialog: HTMLDialogElement,
  opts: { onBeforeRestoreFocus?: () => void } = {},
) {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) {
      dialog.close();
    }
  });
  dialog.addEventListener("close", () => {
    opts.onBeforeRestoreFocus?.();
    syncModalScrollLock();
    const prev = dialogReturnFocus.get(dialog);
    dialogReturnFocus.delete(dialog);
    if (!prev || !prev.isConnected) return;
    const blockingDialogOpen =
      (dom.channelDialog.open && !dom.channelDialog.contains(prev))
      || (dom.linkTvDialog.open && !dom.linkTvDialog.contains(prev))
      || (dom.settingsDialog.open && !dom.settingsDialog.contains(prev));
    if (blockingDialogOpen) return;
    const active = document.activeElement;
    const shouldRestore =
      !active
      || active === document.body
      || active === document.documentElement
      || dialog.contains(active);
    if (shouldRestore) {
      prev.focus({ preventScroll: true });
    }
  });
  dialog.addEventListener("cancel", () => {
    syncModalScrollLock();
  });
}

bindModalBackdropAndFocus(dom.settingsDialog, {
  onBeforeRestoreFocus: () => {
    adminDock.mountInPanel();
  },
});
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
dom.overlaySettings.addEventListener("click", () => {
  dom.addDrawer.open = true;
  openSettings();
});
dom.settingsClose.addEventListener("click", closeSettings);

let catalogLoadedOnce = false;

function signOutWithMessage(message?: string) {
  void fullscreen.exit();
  closeSettings();
  closeLinkTvDialog();
  channelEditor.close();
  agenda.setVisible(false);
  engineBadge.stop();
  disposeLogoLoader();
  adminDock.mountInPanel();
  adminDock.closeAllDrawers();
  destroyAccountsPanel();
  destroyDevicesPanel();
  m3uSourcesPanel.clear();
  catalogCheckPanel.clear();
  clearToken();
  clearLastChannelFromSession({ local: localStorage, session: sessionStorage });
  catalogLoadedOnce = false;
  agendaForced = false;
  state.catalogOpError = "";
  state.channelCategory = "all";
  state.channelSubcategory = "";
  state.expandedSecondaryDials = false;
  state.lastContentDeskTab = "channels";
  state.agendaDay = "today";
  state.agendaSportGroup = "";
  state.agendaCompetition = "";
  state.agendaFrom = "";
  state.agendaTo = "";
  state.agendaShowFinished = false;
  dom.app.dataset.playerLayout = "idle";
  dom.app.dataset.deskTab = "channels";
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
      prefillInviteDeviceName();
      showGate();
      if (message) dom.gateError.textContent = message;
    });
}

function prefillInviteDeviceName() {
  const suggested = suggestDeviceName(navigator.userAgent);
  if (!dom.inviteRedeemName.value.trim()) {
    dom.inviteRedeemName.value = suggested;
  }
}

prefillInviteDeviceName();

let serverCapabilities: CapabilitiesResponse = DEFAULT_FAIL_CLOSED_CAPABILITIES;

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
    const allowManual = serverCapabilities.manualLogin;
    dom.gateManualDetails.hidden = !allowManual;
    dom.gatePublicNote.hidden = allowManual;
    return;
  }
  dom.invitePanel.hidden = false;
  dom.gatePublicNote.hidden = true;
  dom.gateManualDetails.hidden = true;
  dom.inviteCancel.hidden = !serverCapabilities.manualLogin;
  dom.inviteRedeemError.textContent = "";
  prefillInviteDeviceName();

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

function setSearchOpen(open: boolean, opts: { focus?: boolean; clearQuery?: boolean } = {}) {
  if (dom.searchBox) dom.searchBox.hidden = !open;
  if (dom.searchToggle) dom.searchToggle.setAttribute("aria-expanded", open ? "true" : "false");
  if (!open && opts.clearQuery) {
    dom.search.value = "";
    if (state.query !== "") {
      state.query = "";
      ui.renderList();
    }
  }
  if (open && opts.focus) {
    dom.search.focus({ preventScroll: true });
  } else if (!open && opts.focus) {
    dom.searchToggle?.focus({ preventScroll: true });
  }
}

dom.searchToggle?.addEventListener("click", () => {
  const currentlyOpen = dom.searchBox ? !dom.searchBox.hidden : false;
  if (currentlyOpen) {
    setSearchOpen(false, { focus: true, clearQuery: true });
  } else {
    setSearchOpen(true, { focus: true });
  }
});

dom.searchClear?.addEventListener("click", () => {
  setSearchOpen(false, { focus: true, clearQuery: true });
});

dom.search.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    setSearchOpen(false, { focus: true, clearQuery: true });
  }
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

dom.adminMiniStop.addEventListener("click", () => {
  void stopPlaybackOnState(state, ui);
});

dom.adminMiniReturn.addEventListener("click", returnToContentTab);

const anyDialogOpen = () => dom.settingsDialog.open || dom.channelDialog.open || dom.linkTvDialog.open;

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
    volumeGroup: dom.pcVolumeGroup,
    volumeHud: dom.pcVolumeHud,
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
  if (event.key !== "Escape" || dom.settingsDialog.open || dom.channelDialog.open || dom.linkTvDialog.open) return;
  if (!state.pendingRemove) return;
  state.pendingRemove = null;
  ui.renderList();
});

const pendingInviteAtLoad = takeInviteTokenFromLocation(window.location, window.history);

void bootApp();

async function bootApp() {
  serverCapabilities = await fetchCapabilities();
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
}

function showPairLandingNotice(message: string) {
  dom.pairLandingNotice.hidden = false;
  dom.pairLandingNotice.classList.remove("is-dismissible");
  dom.pairLandingNotice.replaceChildren(document.createTextNode(message));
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
  dom.deskTabs.hidden = true;
  dom.tabAdmin.hidden = true;
  dom.settingsOpen.hidden = true;
  dom.linkTvSection.hidden = true;
  dom.linkTvOpen.hidden = true;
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
    adminTools: dom.adminTools,
    adminTab: dom.tabAdmin,
    adminPanel: dom.panelAdmin,
    addForm: dom.addDrawer,
    importSection: dom.importDrawer,
    m3uSourcesSection: dom.m3uSourcesDrawer,
    manageSection: dom.manageChannelsDrawer,
    catalogCheckSection: dom.catalogCheckDrawer,
    diagnosticsSection: dom.diagnosticsDrawer,
    agendaCreateDetails: dom.agendaCreateDetails,
    agendaImportDetails: dom.agendaImportDetails,
  };

  const flow = await enterWithFailClosedRole({
    setRole: (role) => {
      state.sessionRole = role;
    },
    applyChrome: (role) => {
      const isAdmin = role === "admin";
      if (!isAdmin) {
        adminDock.mountInPanel();
        adminDock.closeAllDrawers();
      }
      applyAdminChrome(role, chromeTargets);
      engineBadge.setRole(role);
      dom.settingsTitle.textContent = isAdmin ? "Ajustes y canales" : "Ajustes";
      dom.sessionNote.textContent = isAdmin && serverCapabilities.manualLogin
        ? "La clave se guarda en este dispositivo si lo marcaste al entrar. Si no, solo mientras la pestaña siga abierta."
        : "Tu sesión se mantiene activa en este navegador mientras siga vigente. Puedes cerrarla desde Ajustes.";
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
  dom.linkTvSection.hidden = false;
  dom.linkTvOpen.hidden = false;
  dom.signoutButton.hidden = false;
  dom.pairLandingNotice.hidden = true;
  dom.pairLandingNotice.classList.remove("is-dismissible");
  dom.pairLandingNotice.replaceChildren();
  let initialTab: DeskTab = state.activeDeskTab;
  if (initialTab === "admin" && !canManageCatalog(state.sessionRole)) {
    initialTab = "channels";
  } else if (initialTab === "agenda" && state.catalog.events.length === 0 && !agendaForced) {
    initialTab = "channels";
  }
  setDeskTab(initialTab, { syncUrl: false });
  syncCurrentViewToUrl("replace");
  ui.renderStage();
  if (flow.meFailed) {
    showMeRetryNotice(token);
  }
  return "ok";
}

function showGate() {
  stopCatalogAutoRetry();
  agenda.setVisible(false);
  engineBadge.stop();
  destroyAccountsPanel();
  destroyDevicesPanel();
  dom.pairLandingNotice.hidden = true;
  dom.pairLandingNotice.classList.remove("is-dismissible");
  dom.pairLandingNotice.replaceChildren();
  dom.gateManualDetails.open = false;
  dom.boot.hidden = true;
  dom.gatePanel.hidden = false;
  dom.app.hidden = true;
  dom.deskTabs.hidden = true;
  dom.tabAdmin.hidden = true;
  dom.settingsOpen.hidden = true;
  dom.linkTvSection.hidden = true;
  dom.linkTvOpen.hidden = true;
  dom.signoutButton.hidden = true;
  renderInvitePanel();
}

function openSettings() {
  dom.addError.textContent = "";
  dom.importResult.textContent = "";
  if (state.sessionRole === "admin") {
    adminDock.mountInSettings();
  } else {
    adminDock.mountInPanel();
  }
  if (!dom.settingsDialog.open) {
    captureDialogReturnFocus(dom.settingsDialog);
    dom.settingsDialog.showModal();
    syncModalScrollLock();
    dom.settingsClose.focus({ preventScroll: true });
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
  if (catalogLoadedOnce) {
    ui.renderStage();
  }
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
