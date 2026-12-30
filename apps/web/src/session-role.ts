import type { DeskTab } from "./app-state.ts";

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
  role: SessionRole | null;
}): boolean {
  return input.agendaVisible || canManageCatalog(input.role);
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
  | { status: "catalog-error"; error: unknown };

/**
 * Ejecuta la transición de sesión siempre en fail-closed: limpia el rol y los
 * controles admin antes de pedir /v1/catalog o /v1/me.
 */
export async function enterWithFailClosedRole(opts: {
  setRole: (role: SessionRole | null) => void;
  applyChrome: (role: SessionRole | null) => void;
  loadCatalog: () => Promise<void>;
  loadMe: () => Promise<unknown>;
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
  let role: SessionRole | null = null;
  let meFailed = false;
  try {
    role = parseSessionRole(await opts.loadMe());
  } catch {
    role = null;
    meFailed = true;
  }
  opts.setRole(role);
  opts.applyChrome(role);
  return { status: "ok", role, meFailed };
}
