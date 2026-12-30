export type AdminDockLocation = "panel" | "settings" | "detached";

export type AdminDock = {
  mountInPanel(): void;
  mountInSettings(): void;
  location(): AdminDockLocation;
  closeAllDrawers(): void;
};

/**
 * Reubica un único subárbol DOM administrativo (#admin-tools) entre la pestaña
 * Admin (#admin-panel-slot) y el modal Ajustes (#settings-admin-slot) usando
 * append() sin clonar nodos ni duplicar IDs ni listeners.
 */
export function createAdminDock(opts: {
  adminTools: HTMLElement;
  panelSlot: HTMLElement;
  settingsSlot: HTMLElement;
}): AdminDock {
  function mountInPanel(): void {
    if (opts.adminTools.parentElement !== opts.panelSlot) {
      opts.panelSlot.append(opts.adminTools);
    }
  }

  function mountInSettings(): void {
    if (opts.adminTools.parentElement !== opts.settingsSlot) {
      opts.settingsSlot.append(opts.adminTools);
    }
  }

  function location(): AdminDockLocation {
    if (opts.adminTools.parentElement === opts.panelSlot) return "panel";
    if (opts.adminTools.parentElement === opts.settingsSlot) return "settings";
    return "detached";
  }

  function closeAllDrawers(): void {
    for (const details of opts.adminTools.querySelectorAll<HTMLDetailsElement>("details")) {
      details.open = false;
    }
  }

  return {
    mountInPanel,
    mountInSettings,
    location,
    closeAllDrawers,
  };
}
