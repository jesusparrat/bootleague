import type { PurgeDeviceResponse } from "@bootleague/domain";
import { ApiError, type DeviceRecord, type DeviceRole, type ListDevicesResponse, type UpdateDeviceRequest, type UpdateDeviceResponse } from "./api.ts";

export type DevicesPanelApi = {
  listDevices: () => Promise<ListDevicesResponse>;
  updateDevice: (id: string, input: UpdateDeviceRequest) => Promise<UpdateDeviceResponse>;
  revokeDevice: (id: string) => Promise<{ ok: boolean }>;
  purgeDevice: (id: string) => Promise<PurgeDeviceResponse>;
};

export type DevicesPanelOptions = {
  container: HTMLElement;
  api: DevicesPanelApi;
  currentDeviceId?: string | null;
  onUnauthorized?: () => void;
  onForbidden?: (error: ApiError) => void;
  formatTime?: (iso: string) => string;
  confirmRevoke?: (device: DeviceRecord) => boolean;
};

export type DevicesPanel = {
  refresh(): Promise<void>;
  destroy(): void;
};

const MADRID_FORMATTER = new Intl.DateTimeFormat("es-ES", {
  timeZone: "Europe/Madrid",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function defaultFormatTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return MADRID_FORMATTER.format(new Date(ms));
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Panel autocontenido de gestión de dispositivos.
 * Recibe las llamadas de api.ts por inyección, sin sesión paralela ni copia
 * local del rol del usuario.
 */
export function createDevicesPanel(opts: DevicesPanelOptions): DevicesPanel {
  const { container, api } = opts;
  const formatTime = opts.formatTime ?? defaultFormatTime;
  const confirmRevoke = opts.confirmRevoke ?? ((device) => {
    if (typeof window === "object" && typeof window.confirm === "function") {
      return window.confirm(`Revocar el dispositivo "${device.name}"? Perderá el acceso al instante.`);
    }
    return true;
  });

  const root = el("section", "devices-panel");
  root.setAttribute("aria-label", "Dispositivos vinculados");

  const header = el("div", "devices-header");
  const title = el("h2", "devices-title", "Dispositivos");
  const refreshBtn = el("button", "devices-btn devices-btn--ghost", "Actualizar");
  refreshBtn.type = "button";
  header.append(title, refreshBtn);

  const statusLine = el("p", "devices-status");
  statusLine.setAttribute("role", "status");
  statusLine.setAttribute("aria-live", "polite");
  statusLine.hidden = true;

  const list = el("ul", "devices-list");

  const revokedDetails = el("details", "revoked-section");
  revokedDetails.hidden = true;
  const revokedSummary = el("summary", "revoked-summary");
  const revokedList = el("ul", "devices-list revoked-list");
  revokedDetails.append(revokedSummary, revokedList);

  root.append(header, statusLine, list, revokedDetails);
  container.replaceChildren(root);

  let destroyed = false;
  let busy = false;
  let devices: DeviceRecord[] = [];
  let editingId: string | null = null;
  let pendingPurgeId: string | null = null;

  function setStatus(message: string, kind: "info" | "error" | "ok" = "info"): void {
    statusLine.textContent = message;
    statusLine.hidden = !message;
    statusLine.dataset.kind = kind;
  }

  function handleError(error: unknown, fallback: string): void {
    if (error instanceof ApiError) {
      if (error.status === 401) {
        setStatus("Tu sesión ha caducado o ha sido revocada.", "error");
        opts.onUnauthorized?.();
        return;
      }
      if (error.status === 403) {
        setStatus("Solo los administradores pueden gestionar dispositivos.", "error");
        opts.onForbidden?.(error);
        return;
      }
      setStatus(error.message || fallback, "error");
      return;
    }
    setStatus(fallback, "error");
  }

  function buildDeviceItem(device: DeviceRecord): HTMLLIElement {
    const item = el("li", "devices-item");
    const isRevoked = device.revokedAt !== null;
    const isCurrent = Boolean(opts.currentDeviceId && device.id === opts.currentDeviceId);
    if (isRevoked) item.classList.add("devices-item--revoked");

    const top = el("div", "devices-row");
    const identity = el("div", "devices-identity");

    if (editingId === device.id && !isRevoked) {
      const form = el("form", "devices-rename-form");
      const input = el("input", "devices-input");
      input.type = "text";
      input.maxLength = 80;
      input.value = device.name;
      input.setAttribute("aria-label", "Nombre del dispositivo");

      const saveBtn = el("button", "devices-btn devices-btn--primary", "Guardar");
      saveBtn.type = "submit";
      saveBtn.disabled = busy;

      const cancelBtn = el("button", "devices-btn devices-btn--ghost", "Cancelar");
      cancelBtn.type = "button";
      cancelBtn.disabled = busy;
      cancelBtn.addEventListener("click", () => {
        editingId = null;
        render();
      });

      form.addEventListener("submit", (event) => {
        event.preventDefault();
        void submitRename(device.id, input.value);
      });

      form.append(input, saveBtn, cancelBtn);
      identity.append(form);
    } else {
      const nameRow = el("div", "devices-name-row");
      const name = el("span", "devices-name", device.name);
      nameRow.append(name);

      if (isCurrent) {
        nameRow.append(el("span", "devices-badge devices-badge--current", "Este equipo"));
      }
      const roleBadge = el(
        "span",
        device.role === "admin"
          ? "devices-badge devices-badge--admin"
          : "devices-badge devices-badge--lector",
        device.role === "admin" ? "Admin" : "Lector",
      );
      nameRow.append(roleBadge);
      if (isRevoked) {
        nameRow.append(el("span", "devices-badge devices-badge--revoked", "Revocado"));
      }
      identity.append(nameRow);
    }

    const meta = el("div", "devices-meta");
    const lastSeen = device.lastSeenAt
      ? `Visto: ${formatTime(device.lastSeenAt)}`
      : "Sin actividad registrada";
    const created = `Alta: ${formatTime(device.createdAt)}`;
    const revokedText = device.revokedAt ? ` · Revocado: ${formatTime(device.revokedAt)}` : "";
    meta.textContent = `${created} · ${lastSeen}${revokedText}`;
    identity.append(meta);

    top.append(identity);

    if (!isRevoked && editingId !== device.id) {
      const actions = el("div", "devices-actions");

      const renameBtn = el("button", "devices-btn devices-btn--ghost", "Renombrar");
      renameBtn.type = "button";
      renameBtn.disabled = busy;
      renameBtn.addEventListener("click", () => {
        editingId = device.id;
        pendingPurgeId = null;
        render();
      });

      const nextRole: DeviceRole = device.role === "admin" ? "lector" : "admin";
      const roleBtn = el(
        "button",
        "devices-btn devices-btn--ghost",
        device.role === "admin" ? "Pasar a lector" : "Hacer admin",
      );
      roleBtn.type = "button";
      roleBtn.disabled = busy;
      roleBtn.addEventListener("click", () => {
        void submitRole(device.id, nextRole);
      });

      const revokeBtn = el("button", "devices-btn devices-btn--danger", "Revocar");
      revokeBtn.type = "button";
      revokeBtn.disabled = busy;
      revokeBtn.addEventListener("click", () => {
        void submitRevoke(device);
      });

      actions.append(renameBtn, roleBtn, revokeBtn);
      top.append(actions);
    } else if (isRevoked) {
      const actions = el("div", "devices-actions");
      const confirmingPurge = pendingPurgeId === device.id;
      const purgeBtn = el(
        "button",
        confirmingPurge ? "devices-btn devices-btn--danger" : "devices-btn devices-btn--ghost",
        confirmingPurge ? "Confirmar eliminación" : "Eliminar definitivamente",
      );
      purgeBtn.type = "button";
      purgeBtn.disabled = busy;
      purgeBtn.addEventListener("click", () => {
        if (pendingPurgeId !== device.id) {
          pendingPurgeId = device.id;
          editingId = null;
          render();
          return;
        }
        pendingPurgeId = null;
        void submitPurge(device);
      });
      actions.append(purgeBtn);
      if (confirmingPurge) {
        const cancelBtn = el("button", "devices-btn devices-btn--ghost", "Cancelar");
        cancelBtn.type = "button";
        cancelBtn.disabled = busy;
        cancelBtn.addEventListener("click", () => {
          pendingPurgeId = null;
          render();
        });
        actions.append(cancelBtn);
      }
      top.append(actions);
    }

    item.append(top);
    return item;
  }

  function render(): void {
    if (destroyed) return;
    list.replaceChildren();
    revokedList.replaceChildren();

    const activeDevices = devices.filter((device) => device.revokedAt === null);
    const revokedDevices = devices.filter((device) => device.revokedAt !== null);

    if (activeDevices.length === 0) {
      const empty = el(
        "li",
        "devices-empty",
        revokedDevices.length === 0
          ? "No hay dispositivos registrados."
          : "No hay dispositivos activos.",
      );
      list.append(empty);
    } else {
      for (const device of activeDevices) {
        list.append(buildDeviceItem(device));
      }
    }

    if (revokedDevices.length === 0) {
      revokedDetails.hidden = true;
      revokedDetails.open = false;
    } else {
      revokedDetails.hidden = false;
      revokedSummary.textContent = `Revocados (${revokedDevices.length})`;
      for (const device of revokedDevices) {
        revokedList.append(buildDeviceItem(device));
      }
    }
  }

  async function refresh(): Promise<void> {
    if (destroyed) return;
    busy = true;
    refreshBtn.disabled = true;
    setStatus("Cargando dispositivos...");
    try {
      const response = await api.listDevices();
      if (destroyed) return;
      devices = response.devices;
      pendingPurgeId = null;
      setStatus("");
      render();
    } catch (error) {
      if (destroyed) return;
      handleError(error, "No se ha podido cargar la lista de dispositivos.");
    } finally {
      if (!destroyed) {
        busy = false;
        refreshBtn.disabled = false;
        render();
      }
    }
  }

  async function submitRename(id: string, rawName: string): Promise<void> {
    const trimmed = rawName.trim();
    if (!trimmed) {
      setStatus("El nombre no puede estar vacío.", "error");
      return;
    }
    busy = true;
    render();
    try {
      const res = await api.updateDevice(id, { name: trimmed });
      if (destroyed) return;
      devices = devices.map((d) => (d.id === id ? res.device : d));
      editingId = null;
      setStatus("Nombre actualizado.", "ok");
    } catch (error) {
      if (destroyed) return;
      handleError(error, "No se ha podido actualizar el nombre.");
    } finally {
      if (!destroyed) {
        busy = false;
        render();
      }
    }
  }

  async function submitRole(id: string, role: DeviceRole): Promise<void> {
    busy = true;
    render();
    try {
      const res = await api.updateDevice(id, { role });
      if (destroyed) return;
      devices = devices.map((d) => (d.id === id ? res.device : d));
      setStatus(
        role === "admin" ? "Permisos de administrador concedidos." : "Dispositivo pasado a lector.",
        "ok",
      );
    } catch (error) {
      if (destroyed) return;
      handleError(error, "No se ha podido cambiar el rol.");
    } finally {
      if (!destroyed) {
        busy = false;
        render();
      }
    }
  }

  async function submitRevoke(device: DeviceRecord): Promise<void> {
    if (!confirmRevoke(device)) return;
    busy = true;
    render();
    try {
      await api.revokeDevice(device.id);
      if (destroyed) return;
      devices = devices.map((d) =>
        d.id === device.id ? { ...d, revokedAt: new Date().toISOString() } : d,
      );
      setStatus("Dispositivo revocado.", "ok");
    } catch (error) {
      if (destroyed) return;
      handleError(error, "No se ha podido revocar el dispositivo.");
    } finally {
      if (!destroyed) {
        busy = false;
        render();
      }
    }
  }

  async function submitPurge(device: DeviceRecord): Promise<void> {
    busy = true;
    render();
    try {
      await api.purgeDevice(device.id);
      if (destroyed) return;
      devices = devices.filter((d) => d.id !== device.id);
      setStatus("Dispositivo eliminado definitivamente.", "ok");
    } catch (error) {
      if (destroyed) return;
      handleError(error, "No se ha podido eliminar definitivamente el dispositivo.");
    } finally {
      if (!destroyed) {
        busy = false;
        render();
      }
    }
  }

  const onRefresh = () => {
    void refresh();
  };
  refreshBtn.addEventListener("click", onRefresh);

  return {
    refresh,
    destroy() {
      destroyed = true;
      refreshBtn.removeEventListener("click", onRefresh);
      container.replaceChildren();
    },
  };
}
