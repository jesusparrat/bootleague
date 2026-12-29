import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { Window as HappyWindow } from "happy-dom";
import { ApiError, type DeviceRecord } from "../src/api.ts";
import { createDevicesPanel } from "../src/devices-panel.ts";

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

function sampleDevice(overrides: Partial<DeviceRecord> = {}): DeviceRecord {
  return {
    id: "dev-1",
    name: "iPhone · Safari",
    role: "lector",
    createdAt: "2026-12-26T10:00:00.000Z",
    lastSeenAt: "2026-12-26T10:05:00.000Z",
    revokedAt: null,
    ...overrides,
  };
}

describe("createDevicesPanel", () => {
  it("muestra estado vacío si no hay dispositivos", async () => {
    const container = setupDom();
    const panel = createDevicesPanel({
      container,
      api: {
        listDevices: async () => ({ devices: [] }),
        updateDevice: async () => {
          throw new Error("no esperado");
        },
        revokeDevice: async () => ({ ok: true }),
        purgeDevice: async () => ({ ok: true, purged: true }),
      },
    });
    await panel.refresh();
    assert.equal(container.querySelector(".devices-empty")?.textContent, "No hay dispositivos registrados.");
    panel.destroy();
  });

  it("permite renombrar, cambiar rol y revocar con dependencias inyectadas", async () => {
    const container = setupDom();
    let stored = sampleDevice();
    let revokedId = "";
    let purgedId = "";

    const panel = createDevicesPanel({
      container,
      currentDeviceId: "dev-1",
      confirmRevoke: () => true,
      api: {
        listDevices: async () => ({ devices: [stored] }),
        updateDevice: async (_id, patch) => {
          stored = { ...stored, ...patch };
          return { device: stored };
        },
        revokeDevice: async (id) => {
          revokedId = id;
          return { ok: true };
        },
        purgeDevice: async (id) => {
          purgedId = id;
          return { ok: true, purged: true };
        },
      },
    });

    await panel.refresh();
    assert.ok(container.textContent?.includes("iPhone · Safari"));
    assert.ok(container.textContent?.includes("Este equipo"));
    assert.ok(container.textContent?.includes("Lector"));

    // Renombrar
    const renameBtn = [...container.querySelectorAll("button")].find((b) => b.textContent === "Renombrar");
    assert.ok(renameBtn);
    renameBtn.click();
    const input = container.querySelector(".devices-input") as HTMLInputElement;
    assert.ok(input);
    input.value = "Salón TV";
    const form = container.querySelector(".devices-rename-form") as HTMLFormElement;
    form.dispatchEvent(new activeWindow!.Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(stored.name, "Salón TV");
    assert.ok(container.textContent?.includes("Salón TV"));

    // Promover a admin
    const roleBtn = [...container.querySelectorAll("button")].find((b) => b.textContent === "Hacer admin");
    assert.ok(roleBtn);
    roleBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(stored.role, "admin");
    assert.ok(container.textContent?.includes("Admin"));

    // Revocar mueve el dispositivo a la sección plegada Revocados (1).
    const revokeBtn = [...container.querySelectorAll("button")].find((b) => b.textContent === "Revocar");
    assert.ok(revokeBtn);
    revokeBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(revokedId, "dev-1");
    const details = container.querySelector(".revoked-section") as HTMLDetailsElement;
    assert.ok(details);
    assert.equal(details.hidden, false);
    assert.equal(details.open, false);
    assert.equal(container.querySelector(".revoked-summary")?.textContent, "Revocados (1)");
    assert.ok(details.textContent?.includes("Revocado"));

    // Purga definitiva en dos pasos sobre el dispositivo revocado.
    details.open = true;
    const purgeStep1 = [...details.querySelectorAll("button")].find((b) => b.textContent === "Eliminar definitivamente");
    assert.ok(purgeStep1);
    purgeStep1.click();
    assert.equal(purgedId, "");
    const purgeConfirm = [...details.querySelectorAll("button")].find((b) => b.textContent === "Confirmar eliminación");
    assert.ok(purgeConfirm);
    purgeConfirm.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(purgedId, "dev-1");
    assert.equal(details.hidden, true);
    assert.equal(container.querySelector(".devices-empty")?.textContent, "No hay dispositivos registrados.");

    panel.destroy();
  });

  it("dispara onUnauthorized ante 401 y onForbidden ante 403", async () => {
    const container = setupDom();
    let unauthorizedCalls = 0;
    let forbiddenCalls = 0;

    const panel401 = createDevicesPanel({
      container,
      onUnauthorized: () => {
        unauthorizedCalls += 1;
      },
      api: {
        listDevices: async () => {
          throw new ApiError("No autorizado.", 401);
        },
        updateDevice: async () => {
          throw new Error("no esperado");
        },
        revokeDevice: async () => ({ ok: true }),
        purgeDevice: async () => ({ ok: true, purged: true }),
      },
    });
    await panel401.refresh();
    assert.equal(unauthorizedCalls, 1);
    panel401.destroy();

    const panel403 = createDevicesPanel({
      container,
      onForbidden: () => {
        forbiddenCalls += 1;
      },
      api: {
        listDevices: async () => {
          throw new ApiError("Permiso denegado.", 403);
        },
        updateDevice: async () => {
          throw new Error("no esperado");
        },
        revokeDevice: async () => ({ ok: true }),
        purgeDevice: async () => ({ ok: true, purged: true }),
      },
    });
    await panel403.refresh();
    assert.equal(forbiddenCalls, 1);
    panel403.destroy();
  });
});
