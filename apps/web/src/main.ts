import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/bricolage-grotesque/wght.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "./styles.css";
import "./devices-panel.css";
import type { CapabilitiesResponse, Catalog } from "@bootleague/domain";
import { ApiError, createApi, loadCapabilitiesUntilReady, redeemInviteToken } from "./api.ts";
import type { AuthenticatedAppController } from "./authenticated-app.ts";
import { DEFAULT_FAIL_CLOSED_CAPABILITIES } from "./capabilities.ts";
import {
  catalogEnterErrorMessage,
  isRecoverableCatalogError,
  shouldClearTokenOnCatalogError,
} from "./catalog-enter.ts";
import { copyTextSafe, MANUAL_COPY_HINT } from "./clipboard-copy.ts";
import {
  detectInviteBrowserContext,
  inviteBrowserNotice,
  IOS_SAFARI_AFTER_ACTIVATION_NOTE,
  takeInviteTokenFromLocation,
  type PendingInvite,
} from "./invite-link.ts";
import {
  AUTH_CHUNK_RELOAD_KEY,
  BOOT_RETRY_DELAYS_MS,
  clearBootLeagueCachesAndReload,
  retryWaitMs,
} from "./net-retry.ts";
import { suggestDeviceName } from "./pairing-dialog-flow.ts";
import { type EnterOutcome } from "./pairing-link.ts";
import { clearToken, loadToken, saveToken } from "./session.ts";
import { applyStoredTheme } from "./theme.ts";

function mustGate<T extends Element>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`Falta ${selector}`);
  return node;
}

const gateDom = {
  boot: mustGate<HTMLElement>("#boot"),
  pairLandingNotice: mustGate<HTMLElement>("#pair-landing-notice"),
  gatePanel: mustGate<HTMLElement>("#gate-panel"),
  invitePanel: mustGate<HTMLElement>("#invite-panel"),
  inviteBrowserNotice: mustGate<HTMLElement>("#invite-browser-notice"),
  inviteBrowserNoticeText: mustGate<HTMLElement>("#invite-browser-notice-text"),
  inviteCopyLink: mustGate<HTMLButtonElement>("#invite-copy-link"),
  inviteRedeemForm: mustGate<HTMLFormElement>("#invite-redeem-form"),
  inviteRedeemName: mustGate<HTMLInputElement>("#invite-redeem-name"),
  inviteRedeemSubmit: mustGate<HTMLButtonElement>("#invite-redeem-submit"),
  inviteCancel: mustGate<HTMLButtonElement>("#invite-cancel"),
  inviteRedeemError: mustGate<HTMLElement>("#invite-redeem-error"),
  gatePublicNote: mustGate<HTMLElement>("#gate-public-note"),
  gateManualDetails: mustGate<HTMLDetailsElement>("#gate-manual-details"),
  gate: mustGate<HTMLFormElement>("#gate"),
  gateError: mustGate<HTMLElement>("#gate-error"),
};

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

applyStoredTheme();

let serverCapabilities: CapabilitiesResponse = DEFAULT_FAIL_CLOSED_CAPABILITIES;
let pendingInvite: PendingInvite | null = null;
let authenticatedApp: AuthenticatedAppController | null = null;
let cancelGateAutoRetry: (() => void) | null = null;

function prefillInviteDeviceName() {
  const suggested = suggestDeviceName(navigator.userAgent);
  if (!gateDom.inviteRedeemName.value.trim()) {
    gateDom.inviteRedeemName.value = suggested;
  }
}

prefillInviteDeviceName();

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
    gateDom.invitePanel.hidden = true;
    const allowManual = serverCapabilities.manualLogin;
    gateDom.gateManualDetails.hidden = !allowManual;
    gateDom.gatePublicNote.hidden = allowManual;
    return;
  }
  gateDom.invitePanel.hidden = false;
  gateDom.gatePublicNote.hidden = true;
  gateDom.gateManualDetails.hidden = true;
  gateDom.inviteCancel.hidden = !serverCapabilities.manualLogin;
  gateDom.inviteRedeemError.textContent = "";
  prefillInviteDeviceName();

  const browserCtx = currentInviteBrowserContext();
  const notice = inviteBrowserNotice(browserCtx);
  const blockRedeemInWebView = browserCtx.needsOpenInSafari;
  gateDom.inviteRedeemSubmit.disabled = blockRedeemInWebView;
  gateDom.inviteRedeemName.disabled = blockRedeemInWebView;
  if (notice) {
    gateDom.inviteBrowserNotice.hidden = false;
    gateDom.inviteBrowserNoticeText.textContent = notice;
    gateDom.inviteCopyLink.hidden = !blockRedeemInWebView;
  } else {
    gateDom.inviteBrowserNotice.hidden = true;
    gateDom.inviteBrowserNoticeText.textContent = "";
    gateDom.inviteCopyLink.hidden = true;
  }
}

function stopGateAutoRetry() {
  cancelGateAutoRetry?.();
  cancelGateAutoRetry = null;
}

function showPairLandingNotice(message: string) {
  gateDom.pairLandingNotice.hidden = false;
  gateDom.pairLandingNotice.classList.remove("is-dismissible");
  gateDom.pairLandingNotice.replaceChildren(document.createTextNode(message));
}

function showGateRetryNotice(token: string | null, message: string) {
  stopGateAutoRetry();
  gateDom.pairLandingNotice.hidden = false;
  gateDom.pairLandingNotice.classList.add("is-dismissible");
  gateDom.pairLandingNotice.replaceChildren();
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
    stopGateAutoRetry();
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
  cancelGateAutoRetry = () => {
    window.removeEventListener("online", onOnline);
    document.removeEventListener("visibilitychange", onVisible);
  };

  actions.append(retryBtn, clearCacheBtn);
  gateDom.pairLandingNotice.append(text, actions);
  gateDom.boot.hidden = true;
}

function showGate(message?: string) {
  stopGateAutoRetry();
  authenticatedApp?.showGate();
  gateDom.pairLandingNotice.hidden = true;
  gateDom.pairLandingNotice.classList.remove("is-dismissible");
  gateDom.pairLandingNotice.replaceChildren();
  gateDom.gateManualDetails.open = false;
  gateDom.boot.hidden = true;
  gateDom.gatePanel.hidden = false;
  prefillInviteDeviceName();
  renderInvitePanel();
  if (message) gateDom.gateError.textContent = message;
}

async function enter(
  token: string | null,
  opts: { silentUnauthorized?: boolean } = {},
): Promise<EnterOutcome> {
  stopGateAutoRetry();
  showConnecting();
  gateDom.gateError.textContent = "";

  let prefetchedCatalog: Catalog | undefined;
  if (!authenticatedApp) {
    try {
      const probeApi = createApi(token);
      prefetchedCatalog = await probeApi.catalog();
    } catch (error) {
      if (shouldClearTokenOnCatalogError(error)) {
        clearToken();
        showGate(!opts.silentUnauthorized ? catalogEnterErrorMessage(error) : undefined);
        return "unauthorized";
      }
      const message = catalogEnterErrorMessage(error);
      if (isRecoverableCatalogError(error)) {
        showGateRetryNotice(token, message);
        return "network-error";
      }
      showGate(!opts.silentUnauthorized ? message : undefined);
      return "unauthorized";
    }
    try {
      const mod = await loadAuthenticatedAppChunk(token);
      authenticatedApp = mod.createAuthenticatedApp({
        getCapabilities: () => serverCapabilities,
        onShowGate: showGate,
        syncMastHeight,
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        clearToken();
        showGate(!opts.silentUnauthorized ? "Tu sesión ha caducado o ha sido revocada." : undefined);
        return "unauthorized";
      }
      showGateRetryNotice(token, "No se ha podido cargar la aplicación. Reintenta en unos segundos.");
      return "network-error";
    }
  }

  return authenticatedApp.enter(token, { ...opts, prefetchedCatalog });
}

gateDom.inviteCopyLink.addEventListener("click", () => {
  if (!pendingInvite) return;
  void copyTextSafe(pendingInvite.shareUrl, navigator.clipboard).then((res) => {
    gateDom.inviteRedeemError.textContent = res === "copied"
      ? "Enlace copiado. Pégalo en Safari para activar tu acceso."
      : MANUAL_COPY_HINT;
  });
});

gateDom.inviteCancel.addEventListener("click", () => {
  pendingInvite = null;
  gateDom.inviteRedeemError.textContent = "";
  renderInvitePanel();
});

let redeemingInvite = false;

gateDom.inviteRedeemForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (redeemingInvite || !pendingInvite) return;
  if (currentInviteBrowserContext().needsOpenInSafari) {
    gateDom.inviteRedeemError.textContent = "Abre primero este enlace en Safari para no gastar la invitación en un navegador integrado.";
    return;
  }
  const activeInvite = pendingInvite;
  const deviceName = gateDom.inviteRedeemName.value.trim() || undefined;
  gateDom.inviteRedeemError.textContent = "";
  gateDom.gateError.textContent = "";
  redeemingInvite = true;
  gateDom.inviteRedeemSubmit.disabled = true;
  const originalLabel = gateDom.inviteRedeemSubmit.textContent ?? "Activar mi acceso";
  gateDom.inviteRedeemSubmit.textContent = "Activando...";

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
    gateDom.inviteRedeemError.textContent = error instanceof Error
      ? error.message
      : "No se ha podido activar la invitación.";
  }).finally(() => {
    redeemingInvite = false;
    gateDom.inviteRedeemSubmit.disabled = false;
    gateDom.inviteRedeemSubmit.textContent = originalLabel;
  });
});

function gateRemember(): boolean {
  const box = gateDom.gate.elements.namedItem("remember");
  return box instanceof HTMLInputElement ? box.checked : true;
}

let enteringManualGate = false;

gateDom.gate.addEventListener("submit", (event) => {
  event.preventDefault();
  if (enteringManualGate) return;
  const token = String(new FormData(gateDom.gate).get("token") ?? "");
  saveToken(token, gateRemember());
  enteringManualGate = true;
  const submitBtn = gateDom.gate.querySelector<HTMLButtonElement>('button[type="submit"]');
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

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js");
}

const pendingInviteAtLoad = takeInviteTokenFromLocation(window.location, window.history);

void bootApp();

function showConnecting() {
  stopGateAutoRetry();
  gateDom.pairLandingNotice.hidden = true;
  gateDom.boot.hidden = false;
  gateDom.gatePanel.hidden = true;
  const label = gateDom.boot.querySelector("#boot-status");
  if (label) label.textContent = "Conectando con el servidor...";
}

function capabilitiesBootErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 429) return "El servidor está ocupado. Espera un momento y reintenta.";
    if (error.status === 408) return "El servidor ha tardado demasiado en responder. Reintenta en unos segundos.";
    if (error.status === 0 || error.code === "network" || error.code === "timeout") {
      return "Sin conexión con el servidor. Si estás fuera de casa, comprueba que Tailscale esté activo y desactiva Retransmisión privada de iCloud en Safari.";
    }
    if (error.status >= 500) {
      return `El servidor no ha podido responder (HTTP ${error.status}). Reintenta en unos segundos.`;
    }
    return "No se han podido leer las capacidades del servidor. Reintenta en unos segundos.";
  }
  return "No se ha podido contactar con el servidor. Reintenta en unos segundos.";
}

function showCapabilitiesRetryNotice(message: string) {
  stopGateAutoRetry();
  gateDom.pairLandingNotice.hidden = false;
  gateDom.pairLandingNotice.classList.add("is-dismissible");
  gateDom.pairLandingNotice.replaceChildren();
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
    void bootApp().finally(() => {
      retrying = false;
      retryBtn.disabled = false;
      retryBtn.textContent = "Reintentar";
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
    stopGateAutoRetry();
    void clearBootLeagueCachesAndReload();
  });

  actions.append(retryBtn, clearCacheBtn);
  gateDom.pairLandingNotice.append(text, actions);
  gateDom.boot.hidden = true;
}

async function probeSession(token: string | null): Promise<"valid" | "invalid" | "unknown"> {
  try {
    await createApi(token).me();
    return "valid";
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return "invalid";
    return "unknown";
  }
}

function reloadOnceForAuthChunk(): boolean {
  try {
    if (sessionStorage.getItem(AUTH_CHUNK_RELOAD_KEY) === "1") return false;
    sessionStorage.setItem(AUTH_CHUNK_RELOAD_KEY, "1");
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

function clearAuthChunkReloadGuard() {
  try {
    sessionStorage.removeItem(AUTH_CHUNK_RELOAD_KEY);
  } catch {
    // sessionStorage puede estar bloqueado; la recarga única no es imprescindible.
  }
}

async function loadAuthenticatedAppChunk(token: string | null) {
  let lastError: unknown;
  for (let attempt = 0; attempt <= BOOT_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      const mod = await import("./authenticated-app.ts");
      clearAuthChunkReloadGuard();
      return mod;
    } catch (error) {
      lastError = error;
      const session = await probeSession(token);
      if (session === "invalid") {
        throw new ApiError("Tu sesión ha caducado o ha sido revocada.", 401);
      }
      if (attempt >= BOOT_RETRY_DELAYS_MS.length) {
        if (reloadOnceForAuthChunk()) {
          await new Promise(() => undefined);
        }
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, retryWaitMs(BOOT_RETRY_DELAYS_MS[attempt] ?? 5_000)));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("No se ha podido cargar la aplicación.");
}

async function bootApp() {
  showConnecting();
  try {
    serverCapabilities = await loadCapabilitiesUntilReady((input, init) => fetch(input, init), {
      onConnecting: showConnecting,
    });
  } catch (error) {
    showCapabilitiesRetryNotice(capabilitiesBootErrorMessage(error));
    return;
  }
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
