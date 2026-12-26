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
  addForm: HTMLElement;
  importSection: HTMLElement;
  manageSection: HTMLElement;
  pairOpen: HTMLButtonElement;
  agendaCreateDetails: HTMLElement;
  agendaImportDetails: HTMLElement;
};

export function applyAdminChrome(role: SessionRole | null, targets: AdminChromeTargets): void {
  const show = canManageCatalog(role);
  targets.addForm.hidden = !show;
  targets.importSection.hidden = !show;
  targets.manageSection.hidden = !show;
  targets.pairOpen.hidden = !show;
  targets.agendaCreateDetails.hidden = !show;
  targets.agendaImportDetails.hidden = !show;
}

/** La pestaña Agenda se ve si hay eventos, se forzó el acceso o ya está abierta. */
export function agendaDeskTabVisible(input: {
  hasEvents: boolean;
  agendaForced: boolean;
  activeDeskTab: "channels" | "agenda";
}): boolean {
  return input.hasEvents || input.agendaForced || input.activeDeskTab === "agenda";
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
