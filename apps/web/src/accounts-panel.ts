import type { AccountRecord, CreateAccountResponse, CreateInviteResponse, ListAccountsResponse, RevokeAccountResponse } from "@bootleague/domain";
import { ApiError } from "./api.ts";
import { copyTextSafe, MANUAL_COPY_HINT } from "./clipboard-copy.ts";
import { inviteShareUrl } from "./invite-link.ts";

export type AccountsPanelApi = {
  listAccounts: () => Promise<ListAccountsResponse>;
  createAccount: (name: string) => Promise<CreateAccountResponse>;
  revokeAccount: (id: string) => Promise<RevokeAccountResponse>;
  createInvite: (accountId: string, ttlHours?: number) => Promise<CreateInviteResponse>;
};

export type AccountsPanelOptions = {
  container: HTMLElement;
  api: AccountsPanelApi;
  origin?: string;
  onUnauthorized?: () => void;
  onAccountRevoked?: () => void;
};

export type AccountsPanel = {
  refresh(): Promise<void>;
  destroy(): void;
};

const MADRID_FORMATTER = new Intl.DateTimeFormat("es-ES", {
  timeZone: "Europe/Madrid",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

function formatMadrid(iso: string): string {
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

export function createAccountsPanel(opts: AccountsPanelOptions): AccountsPanel {
  const { container, api } = opts;
  const origin = opts.origin ?? (typeof window !== "undefined" ? window.location.origin : "");

  const root = el("section", "devices-panel accounts-panel");
  root.setAttribute("aria-label", "Cuentas familiares e invitaciones");

  const header = el("div", "devices-header");
  const title = el("h2", "devices-title", "Cuentas e invitaciones");
  const refreshBtn = el("button", "devices-btn devices-btn--ghost", "Actualizar");
  refreshBtn.type = "button";
  header.append(title, refreshBtn);

  const createForm = el("form", "accounts-create-form");
  const nameInput = el("input", "accounts-create-input");
  nameInput.type = "text";
  nameInput.name = "name";
  nameInput.maxLength = 80;
  nameInput.required = true;
  nameInput.autocomplete = "off";
  nameInput.placeholder = "Nombre de la cuenta (p. ej. Familia)";
  nameInput.setAttribute("aria-label", "Nombre de la nueva cuenta");
  const createBtn = el("button", "btn-solid", "Crear cuenta");
  createBtn.type = "submit";
  createForm.append(nameInput, createBtn);

  const statusLine = el("p", "devices-status");
  statusLine.setAttribute("role", "status");
  statusLine.setAttribute("aria-live", "polite");
  statusLine.hidden = true;

  const latestInviteBox = el("div", "account-invite-box");
  latestInviteBox.hidden = true;

  const list = el("ul", "devices-list");

  root.append(header, createForm, statusLine, latestInviteBox, list);
  container.replaceChildren(root);

  let destroyed = false;
  let busy = false;
  let accounts: AccountRecord[] = [];
  let pendingRevokeId: string | null = null;

  function setStatus(message: string, kind: "info" | "error" | "ok" = "info"): void {
    statusLine.textContent = message;
    statusLine.hidden = !message;
    statusLine.dataset.kind = kind;
  }

  function showLatestInvite(accountName: string, token: string, expiresAt: string): void {
    const shareUrl = inviteShareUrl(origin, token);
    latestInviteBox.hidden = false;
    latestInviteBox.replaceChildren();
    const note = el(
      "p",
      "form-note",
      `Invitación de un solo uso para ${accountName} (caduca el ${formatMadrid(expiresAt)}, 72 h). Solo se muestra una vez:`,
    );
    const linkOut = el("p", "pair-link account-invite-url", shareUrl);
    const copyBtn = el("button", "btn-outline", "Copiar enlace");
    copyBtn.type = "button";
    copyBtn.addEventListener("click", () => {
      void copyTextSafe(shareUrl, navigator.clipboard).then((res) => {
        const copied = res === "copied";
        setStatus(copied ? "Enlace de invitación copiado." : MANUAL_COPY_HINT, copied ? "ok" : "info");
      });
    });
    latestInviteBox.append(note, linkOut, copyBtn);
  }

  function handleError(error: unknown, fallback: string): void {
    if (error instanceof ApiError) {
      if (error.status === 401) {
        setStatus("Tu sesión ha caducado o ha sido revocada.", "error");
        opts.onUnauthorized?.();
        return;
      }
      setStatus(error.message || fallback, "error");
      return;
    }
    setStatus(fallback, "error");
  }

  function render(): void {
    if (destroyed) return;
    list.replaceChildren();
    if (accounts.length === 0) {
      list.append(el("li", "devices-empty", "Todavía no hay cuentas familiares."));
      return;
    }
    for (const account of accounts) {
      const revoked = Boolean(account.revokedAt);
      const item = el("li", revoked ? "device-row device-row--revoked" : "device-row");
      const info = el("div", "device-info");
      const head = el("div", "device-head");
      head.append(el("span", "device-name", account.name));
      const badge = el(
        "span",
        revoked ? "device-badge device-badge--revoked" : "device-badge",
        revoked ? "Revocada" : "Activa",
      );
      head.append(badge);
      const meta = el(
        "p",
        "device-meta",
        revoked
          ? `Revocada el ${formatMadrid(account.revokedAt!)}`
          : `${account.activeDevices} dispositivos activos · ${account.pendingInvites} invitaciones pendientes`,
      );
      info.append(head, meta);
      item.append(info);

      if (!revoked) {
        const actions = el("div", "device-actions");
        const inviteBtn = el("button", "devices-btn", "Crear invitación");
        inviteBtn.type = "button";
        inviteBtn.disabled = busy;
        inviteBtn.addEventListener("click", () => {
          void handleCreateInvite(account);
        });

        const confirming = pendingRevokeId === account.id;
        const revokeBtn = el(
          "button",
          confirming ? "devices-btn devices-btn--danger" : "devices-btn devices-btn--ghost",
          confirming ? "Confirmar revocación" : "Revocar",
        );
        revokeBtn.type = "button";
        revokeBtn.disabled = busy;
        revokeBtn.addEventListener("click", () => {
          if (pendingRevokeId !== account.id) {
            pendingRevokeId = account.id;
            render();
            return;
          }
          pendingRevokeId = null;
          void handleRevokeAccount(account);
        });

        actions.append(inviteBtn, revokeBtn);
        item.append(actions);
      }

      list.append(item);
    }
  }

  async function refresh(): Promise<void> {
    if (destroyed) return;
    busy = true;
    render();
    try {
      const response = await api.listAccounts();
      if (destroyed) return;
      accounts = response.accounts;
      pendingRevokeId = null;
      render();
    } catch (error) {
      if (!destroyed) handleError(error, "No se han podido cargar las cuentas.");
    } finally {
      busy = false;
      if (!destroyed) render();
    }
  }

  async function handleCreateInvite(account: AccountRecord): Promise<void> {
    if (busy || destroyed) return;
    busy = true;
    render();
    try {
      const res = await api.createInvite(account.id);
      if (destroyed) return;
      showLatestInvite(account.name, res.token, res.invite.expiresAt);
      setStatus(`Invitación creada para ${account.name}.`, "ok");
      await refresh();
    } catch (error) {
      if (!destroyed) handleError(error, "No se ha podido crear la invitación.");
    } finally {
      busy = false;
      if (!destroyed) render();
    }
  }

  async function handleRevokeAccount(account: AccountRecord): Promise<void> {
    if (busy || destroyed) return;
    busy = true;
    render();
    try {
      const res = await api.revokeAccount(account.id);
      if (destroyed) return;
      setStatus(
        `Cuenta ${account.name} revocada (${res.revokedDevices} dispositivos desconectados).`,
        "ok",
      );
      opts.onAccountRevoked?.();
      await refresh();
    } catch (error) {
      if (!destroyed) handleError(error, "No se ha podido revocar la cuenta.");
    } finally {
      busy = false;
      if (!destroyed) render();
    }
  }

  createForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy || destroyed) return;
    const name = nameInput.value.trim();
    if (!name) return;
    busy = true;
    render();
    void api.createAccount(name).then(async () => {
      if (destroyed) return;
      nameInput.value = "";
      setStatus(`Cuenta ${name} creada.`, "ok");
      await refresh();
    }).catch((error: unknown) => {
      if (!destroyed) handleError(error, "No se ha podido crear la cuenta.");
    }).finally(() => {
      busy = false;
      if (!destroyed) render();
    });
  });

  refreshBtn.addEventListener("click", () => {
    void refresh();
  });

  return {
    refresh,
    destroy() {
      destroyed = true;
      container.replaceChildren();
    },
  };
}
