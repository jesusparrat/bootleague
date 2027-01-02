import assert from "node:assert/strict";
import { describe, it } from "node:test";

// dom.ts ejecuta must(...) al cargarse; preparamos un mínimo document antes de importar engine-badge.ts.
const stubEl = { textContent: "" };
Object.defineProperty(globalThis, "document", {
  value: {
    querySelector: () => stubEl,
  },
  configurable: true,
});

const { createEngineBadgeController } = await import("../src/engine-badge.ts");

function createEventHub() {
  const listeners = new Map<string, Set<() => void>>();
  return {
    hidden: false,
    addEventListener(type: string, fn: () => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      listeners.get(type)?.delete(fn);
    },
    emit(type: string) {
      for (const fn of listeners.get(type) ?? []) fn();
    },
  };
}

describe("createEngineBadgeController (polling de /health solo para admin)", () => {
  it("no llama nunca a /health cuando el rol es null o lector", async () => {
    let calls = 0;
    const doc = createEventHub();
    const win = createEventHub();
    const target = { textContent: "Comprobando el motor" };

    const ctrl = createEngineBadgeController({
      target,
      doc,
      win,
      pollIntervalMs: 25,
      fetch: async () => {
        calls += 1;
        return new Response(JSON.stringify({ engine: { ok: true, version: "3.2.11" } }), { status: 200 });
      },
    });

    ctrl.setRole(null);
    ctrl.setRole("lector");
    doc.emit("visibilitychange");
    win.emit("online");
    await new Promise((r) => setTimeout(r, 70));

    assert.equal(ctrl.isActive(), false);
    assert.equal(calls, 0);
    ctrl.stop();
  });

  it("consulta /health con cabecera Authorization cuando el rol confirmado es admin y se detiene al pasar a lector o cerrar sesión", async () => {
    const urls: string[] = [];
    const authHeaders: Array<string | null> = [];
    const doc = createEventHub();
    const win = createEventHub();
    const target = { textContent: "Comprobando el motor" };

    const ctrl = createEngineBadgeController({
      target,
      doc,
      win,
      pollIntervalMs: 30,
      getAuthHeader: () => "Bearer token-admin-demo",
      fetch: async (input, init) => {
        urls.push(String(input));
        const headers = new Headers(init?.headers);
        authHeaders.push(headers.get("authorization"));
        return new Response(JSON.stringify({ engine: { ok: true, version: "3.2.11" } }), { status: 200 });
      },
    });

    ctrl.setRole("admin");
    assert.equal(ctrl.isActive(), true);
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(urls.length >= 1);
    assert.equal(urls[0], "/health");
    assert.equal(authHeaders[0], "Bearer token-admin-demo");
    assert.equal(target.textContent, "Motor en línea, 3.2.11");

    // Al degradar a lector se detiene inmediatamente y deja de consultar /health.
    ctrl.setRole("lector");
    assert.equal(ctrl.isActive(), false);
    const countAtStop = urls.length;
    doc.emit("visibilitychange");
    win.emit("online");
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(urls.length, countAtStop);
  });
});
