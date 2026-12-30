import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { Window as HappyWindow } from "happy-dom";
import type { AccountRecord } from "@bootleague/domain";
import { createAccountsPanel } from "../src/accounts-panel.ts";

let activeWindow: HappyWindow | null = null;
const prevDocument = globalThis.document;
const prevWindow = globalThis.window;

function setupDom(): HTMLElement {
  activeWindow = new HappyWindow();
  globalThis.document = activeWindow.document as unknown as Document;
  globalThis.window = activeWindow as unknown as Window & typeof globalThis;
  const container = document.createElement("div");
  document.body.append(container);
  return container;
}

afterEach(() => {
  if (activeWindow) {
    activeWindow.close();
    activeWindow = null;
  }
  globalThis.document = prevDocument;
  globalThis.window = prevWindow;
});

function sampleAccount(overrides: Partial<AccountRecord> = {}): AccountRecord {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Casa Padres",
    createdAt: "2026-12-26T10:00:00.000Z",
    revokedAt: null,
    activeDevices: 1,
    pendingInvites: 0,
    ...overrides,
  };
}

describe("createAccountsPanel (activas vs revocadas + purga en dos pasos)", () => {
  it("muestra solo activas en la lista principal y agrupa revocadas en <details> plegado con purga confirmada", async () => {
    const container = setupDom();
    let stored: AccountRecord[] = [
      sampleAccount({ id: "11111111-1111-4111-8111-111111111111", name: "Activa" }),
      sampleAccount({
        id: "22222222-2222-4222-8222-222222222222",
        name: "Antigua",
        revokedAt: "2026-12-27T12:00:00.000Z",
        activeDevices: 0,
      }),
    ];
    const purgedIds: string[] = [];
    let onAccountPurgedCalls = 0;

    const panel = createAccountsPanel({
      container,
      onAccountPurged: () => {
        onAccountPurgedCalls += 1;
      },
      api: {
        listAccounts: async () => ({ accounts: stored }),
        createAccount: async () => {
          throw new Error("no esperado");
        },
        revokeAccount: async () => ({ ok: true, revokedDevices: 0 }),
        purgeAccount: async (id) => {
          purgedIds.push(id);
          stored = stored.filter((a) => a.id !== id);
          return { ok: true, purged: true, purgedDevices: 0, purgedInvites: 0 };
        },
        createInvite: async () => {
          throw new Error("no esperado");
        },
      },
    });

    await panel.refresh();

    // Lista principal solo contiene la activa.
    const mainList = container.querySelector(".devices-list") as HTMLUListElement;
    assert.ok(mainList.textContent?.includes("Activa"));
    assert.equal(mainList.textContent?.includes("Antigua"), false);

    // Sección revocadas plegada con contador.
    const details = container.querySelector(".revoked-section") as HTMLDetailsElement;
    assert.ok(details);
    assert.equal(details.hidden, false);
    assert.equal(details.open, false);
    assert.equal(container.querySelector(".revoked-summary")?.textContent, "Revocadas (1)");

    // Abrir sección y pulsar paso 1 ("Eliminar definitivamente"): todavía no purga.
    details.open = true;
    const step1 = [...details.querySelectorAll("button")].find((b) => b.textContent === "Eliminar definitivamente");
    assert.ok(step1);
    step1.click();
    assert.deepEqual(purgedIds, []);
    assert.equal(details.open, true);

    // Cancelar vuelve al botón inicial sin purgar.
    const cancelBtn = [...details.querySelectorAll("button")].find((b) => b.textContent === "Cancelar");
    assert.ok(cancelBtn);
    cancelBtn.click();
    assert.deepEqual(purgedIds, []);

    // Repetir paso 1 y confirmar paso 2 ("Confirmar eliminación").
    const step1Again = [...details.querySelectorAll("button")].find((b) => b.textContent === "Eliminar definitivamente");
    assert.ok(step1Again);
    step1Again.click();
    const confirmBtn = [...details.querySelectorAll("button")].find((b) => b.textContent === "Confirmar eliminación");
    assert.ok(confirmBtn);
    confirmBtn.click();
    await new Promise((r) => setTimeout(r, 15));

    assert.deepEqual(purgedIds, ["22222222-2222-4222-8222-222222222222"]);
    assert.equal(onAccountPurgedCalls, 1);
    assert.equal(details.hidden, true);
    assert.equal(details.open, false);

    panel.destroy();
  });

  it("usa publicOrigin configurado con prioridad sobre window.location.origin, conserva #invite= y distingue el indicador visual", async () => {
    const container = setupDom();
    const account = sampleAccount({ name: "Familia Publica" });

    const panelPublic = createAccountsPanel({
      container,
      origin: "https://equipo-privado.tail.ts.net",
      publicOrigin: "https://bootleague.duckdns.org:8443",
      api: {
        listAccounts: async () => ({ accounts: [account] }),
        createAccount: async () => {
          throw new Error("no esperado");
        },
        revokeAccount: async () => ({ ok: true, revokedDevices: 0 }),
        purgeAccount: async () => ({ ok: true, purged: true, purgedDevices: 0, purgedInvites: 0 }),
        createInvite: async () => ({
          invite: {
            id: "inv-1",
            accountId: account.id,
            createdAt: "2026-12-29T10:00:00.000Z",
            expiresAt: "2027-01-01T10:00:00.000Z",
          },
          token: "tok_abc+123/xyz",
        }),
      },
    });

    await panelPublic.refresh();
    const createInviteBtn = [...container.querySelectorAll("button")].find((b) => b.textContent === "Crear invitación");
    assert.ok(createInviteBtn);
    createInviteBtn.click();
    await new Promise((r) => setTimeout(r, 15));

    const urlText = container.querySelector(".account-invite-url")?.textContent ?? "";
    assert.equal(urlText, "https://bootleague.duckdns.org:8443/#invite=tok_abc%2B123%2Fxyz");
    assert.equal(urlText.includes("?"), false, "El token nunca debe ir en query string");
    const originHint = container.querySelector(".account-invite-origin") as HTMLElement | null;
    assert.ok(originHint);
    assert.equal(originHint.dataset.originKind, "public");
    assert.match(originHint.textContent ?? "", /Dominio público/);
    const expiryEl = container.querySelector(".account-invite-expiry");
    assert.match(expiryEl?.textContent ?? "", /2027-01-01 11:00:00 \(Madrid\)/);
    panelPublic.destroy();

    // Sin publicOrigin cae al origen del navegador con indicador de fallback
    const panelFallback = createAccountsPanel({
      container,
      origin: "https://equipo-privado.tail.ts.net",
      api: {
        listAccounts: async () => ({ accounts: [account] }),
        createAccount: async () => {
          throw new Error("no esperado");
        },
        revokeAccount: async () => ({ ok: true, revokedDevices: 0 }),
        purgeAccount: async () => ({ ok: true, purged: true, purgedDevices: 0, purgedInvites: 0 }),
        createInvite: async () => ({
          invite: {
            id: "inv-2",
            accountId: account.id,
            createdAt: "2026-12-29T10:00:00.000Z",
            expiresAt: "2027-01-01T10:00:00.000Z",
          },
          token: "tok_fallback",
        }),
      },
    });

    await panelFallback.refresh();
    const createInviteBtn2 = [...container.querySelectorAll("button")].find((b) => b.textContent === "Crear invitación");
    assert.ok(createInviteBtn2);
    createInviteBtn2.click();
    await new Promise((r) => setTimeout(r, 15));

    const fallbackUrl = container.querySelector(".account-invite-url")?.textContent ?? "";
    assert.equal(fallbackUrl, "https://equipo-privado.tail.ts.net/#invite=tok_fallback");
    assert.equal(fallbackUrl.includes("?"), false);
    const fallbackHint = container.querySelector(".account-invite-origin") as HTMLElement | null;
    assert.ok(fallbackHint);
    assert.equal(fallbackHint.dataset.originKind, "fallback");
    assert.match(fallbackHint.textContent ?? "", /Origen local del navegador/i);
    panelFallback.destroy();
  });
});
