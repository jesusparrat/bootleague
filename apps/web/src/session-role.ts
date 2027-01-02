import { ApiError } from "./api.ts";
import type { DeskTab } from "./app-state.ts";
import { retryWaitMs } from "./net-retry.ts";

export type SessionRole = "admin" | "lector";

/** Solo admin gestiona catálogo, emparejamiento y edición. null u otro valor: ocultar administración. */
export function canManageCatalog(role: SessionRole | null | undefined): boolean {
  return role === "admin";
}

export function parseSessionRole(body: unknown): SessionRole | null {
  if (!body || typeof body !== "object") return null;
  const role = (body as { role?: unknown }).role;
  if (role === "admin" || role === "lector") return role;
  return null;
}

export type AdminChromeTargets = {
  adminTools?: HTMLElement;
  adminTab?: HTMLElement;
  adminPanel?: HTMLElement;
  addForm: HTMLElement;
  importSection: HTMLElement;
  manageSection: HTMLElement;
  m3uSourcesSection?: HTMLElement;
  catalogCheckSection?: HTMLElement;
  diagnosticsSection?: HTMLElement;
  agendaCreateDetails: HTMLElement;
  agendaImportDetails: HTMLElement;
};

function setAdminContainerVisible(el: HTMLElement | undefined, show: boolean): void {
  if (!el) return;
  el.hidden = !show;
  if (!show && "open" in el && typeof (el as HTMLDetailsElement).open === "boolean") {
    (el as HTMLDetailsElement).open = false;
  }
}

export function applyAdminChrome(role: SessionRole | null, targets: AdminChromeTargets): void {
  const show = canManageCatalog(role);
  if (targets.adminTools) targets.adminTools.hidden = !show;
  if (targets.adminTab) targets.adminTab.hidden = !show;
  if (!show && targets.adminPanel) targets.adminPanel.hidden = true;
  setAdminContainerVisible(targets.addForm, show);
  setAdminContainerVisible(targets.importSection, show);
  setAdminContainerVisible(targets.m3uSourcesSection, show);
  setAdminContainerVisible(targets.manageSection, show);
  setAdminContainerVisible(targets.catalogCheckSection, show);
  setAdminContainerVisible(targets.diagnosticsSection, show);
  setAdminContainerVisible(targets.agendaCreateDetails, show);
  setAdminContainerVisible(targets.agendaImportDetails, show);
}

/** La pestaña Agenda se ve si hay eventos, se forzó el acceso o ya está abierta. */
export function agendaDeskTabVisible(input: {
  hasEvents: boolean;
  agendaForced: boolean;
  activeDeskTab: DeskTab;
}): boolean {
  return input.hasEvents || input.agendaForced || input.activeDeskTab === "agenda";
}

export function deskTabsBarVisible(input: {
  agendaVisible: boolean;
  role?: SessionRole | null;
}): boolean {
  return input.agendaVisible;
}

/**
 * El acceso discreto «Añadir evento» solo aparece para admin cuando la pestaña
 * Agenda no está a la vista. En cualquier otro caso queda oculto y el botón, bloqueado.
 */
export function applyAgendaAddWrap(
  role: SessionRole | null,
  wrap: HTMLElement,
  addButton: HTMLButtonElement,
  agendaTabIsVisible: boolean,
): void {
  const show = !agendaTabIsVisible && canManageCatalog(role);
  wrap.hidden = !show;
  addButton.disabled = !show;
}

export function shouldShowOverlaySettings(role: SessionRole | null, hasChannels: boolean): boolean {
  return !hasChannels && canManageCatalog(role);
}

export type FailClosedEnterResult =
  | { status: "ok"; role: SessionRole | null; meFailed: boolean }
  | { status: "catalog-error"; error: unknown }
  | { status: "unauthorized"; error: unknown };

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Solo 401 de /v1/me invalida la sesión. Un 403 es un error de permiso, no una revocación. */
function isUnauthorizedMeError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

function isTransientMeError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.status === 0 || error.status === 408 || error.status === 429 || error.status >= 500;
}

/**
 * Ejecuta la transición de sesión siempre en fail-closed: limpia el rol y los
 * controles admin antes de pedir /v1/catalog o /v1/me.
 */
export async function enterWithFailClosedRole(opts: {
  setRole: (role: SessionRole | null) => void;
  applyChrome: (role: SessionRole | null) => void;
  loadCatalog: () => Promise<void>;
  loadMe: () => Promise<unknown>;
  retryDelaysMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
}): Promise<FailClosedEnterResult> {
  opts.setRole(null);
  opts.applyChrome(null);
  try {
    await opts.loadCatalog();
  } catch (error) {
    opts.setRole(null);
    opts.applyChrome(null);
    return { status: "catalog-error", error };
  }
  const delays = opts.retryDelaysMs ?? [];
  const sleep = opts.sleep ?? defaultSleep;
  let role: SessionRole | null = null;
  let meFailed = false;
  let lastMeError: unknown;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      role = parseSessionRole(await opts.loadMe());
      meFailed = false;
      lastMeError = undefined;
      break;
    } catch (error) {
      lastMeError = error;
      role = null;
      meFailed = true;
      if (isUnauthorizedMeError(error)) {
        opts.setRole(null);
        opts.applyChrome(null);
        return { status: "unauthorized", error };
      }
      if (!isTransientMeError(error) || attempt >= delays.length) {
        break;
      }
      const retryAfterSec = error instanceof ApiError ? error.retryAfterSec : undefined;
      await sleep(retryWaitMs(delays[attempt] ?? 0, retryAfterSec));
    }
  }
  if (meFailed && lastMeError && isUnauthorizedMeError(lastMeError)) {
    opts.setRole(null);
    opts.applyChrome(null);
    return { status: "unauthorized", error: lastMeError };
  }
  opts.setRole(role);
  opts.applyChrome(role);
  return { status: "ok", role, meFailed };
}
