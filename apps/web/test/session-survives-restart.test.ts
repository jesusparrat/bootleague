import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError, createApi, fetchCapabilities, loadCapabilitiesUntilReady } from "../src/api.ts";
import { isRecoverableCatalogError } from "../src/catalog-enter.ts";
import { DEFAULT_FAIL_CLOSED_CAPABILITIES } from "../src/capabilities.ts";
import { enterWithFailClosedRole } from "../src/session-role.ts";
import { handlePlaybackFailure } from "../src/playback-controller.ts";
import { createAppState } from "../src/app-state.ts";
import { addChannel, emptyCatalog } from "@bootleague/domain";

const ADMIN_CAPS = {
  ingress: "admin" as const,
  inviteRedeem: true,
  deviceFlow: true,
  manualLogin: true,
  legacyPairing: false,
};

describe("sesión web ante reinicio del gateway", () => {
  it("fetchCapabilities reintenta 503 y no asume modo público al primer fallo", async () => {
    let calls = 0;
    const caps = await fetchCapabilities(async () => {
      calls += 1;
      if (calls === 1) return new Response("bad gateway", { status: 503 });
      return new Response(JSON.stringify(ADMIN_CAPS), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }, { retryDelaysMs: [1], sleep: async () => undefined });
    assert.equal(calls, 2);
    assert.equal(caps.ingress, "admin");
    assert.equal(caps.manualLogin, true);
  });

  it("considera recuperables 408, 429, 502 y 503 al cargar el catálogo", () => {
    assert.equal(isRecoverableCatalogError(new ApiError("x", 408)), true);
    assert.equal(isRecoverableCatalogError(new ApiError("x", 429)), true);
    assert.equal(isRecoverableCatalogError(new ApiError("x", 502)), true);
    assert.equal(isRecoverableCatalogError(new ApiError("x", 503)), true);
    assert.equal(isRecoverableCatalogError(new ApiError("x", 0, "network")), true);
    assert.equal(isRecoverableCatalogError(new ApiError("x", 401)), false);
  });

  it("createApi.catalog() y me() reintentan 429 respetando Retry-After", async () => {
    const waits: number[] = [];
    let catalogCalls = 0;
    const api = createApi("clave", {
      retryDelaysMs: [50, 50],
      sleep: async (ms) => {
        waits.push(ms);
      },
      fetch: async (input) => {
        const url = String(input);
        if (url === "/v1/catalog") {
          catalogCalls += 1;
          if (catalogCalls === 1) {
            return new Response(JSON.stringify({ error: "Demasiadas peticiones." }), {
              status: 429,
              headers: { "retry-after": "2", "content-type": "application/json" },
            });
          }
          return new Response(JSON.stringify({ version: 1, channels: [], sources: [], events: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ role: "admin", deviceId: "dev-1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    const catalog = await api.catalog();
    assert.equal(catalogCalls, 2);
    assert.deepEqual(catalog.channels, []);
    assert.ok(waits[0]! >= 2_000, `debía respetar Retry-After, esperó ${waits[0]}`);

    let meCalls = 0;
    const meApi = createApi(null, {
      retryDelaysMs: [1, 1],
      sleep: async () => undefined,
      fetch: async () => {
        meCalls += 1;
        if (meCalls === 1) {
          return new Response(JSON.stringify({ error: "ocupado" }), { status: 503 });
        }
        return new Response(JSON.stringify({ role: "lector", deviceId: "dev-2" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    const me = await meApi.me();
    assert.equal(me.role, "lector");
    assert.equal(meCalls, 2);
  });

  it("enterWithFailClosedRole reintenta /v1/me y no entra sin rol si el fallo es transitorio", async () => {
    let meCalls = 0;
    let role: "admin" | "lector" | null = "admin";
    const result = await enterWithFailClosedRole({
      setRole: (next) => {
        role = next;
      },
      applyChrome: () => undefined,
      loadCatalog: async () => undefined,
      loadMe: async () => {
        meCalls += 1;
        if (meCalls === 1) throw new ApiError("ocupado", 503);
        return { role: "admin", deviceId: "dev-admin" };
      },
      retryDelaysMs: [1],
      sleep: async () => undefined,
    });
    assert.equal(meCalls, 2);
    assert.equal(result.status, "ok");
    if (result.status === "ok") {
      assert.equal(result.role, "admin");
      assert.equal(result.meFailed, false);
    }
    assert.equal(role, "admin");
  });

  it("un 401 de reproducción no cierra sesión si /v1/me sigue válido", async () => {
    const added = addChannel(emptyCatalog(), { name: "Canal 1", acestreamId: "a".repeat(40) });
    const state = createAppState();
    state.catalog = added.catalog;
    const unauthorized: string[] = [];
    let recovered = 0;
    await handlePlaybackFailure(
      state,
      {
        renderList: () => undefined,
        renderStage: () => undefined,
        onUnauthorized: (msg) => unauthorized.push(msg),
        confirmSession: async () => "valid",
        recoverPlaybackAuth: async () => {
          recovered += 1;
        },
      },
      {
        kind: "auth",
        status: 401,
        message: "Tu sesión ha caducado o no es válida. Vuelve a entrar.",
        telemetry: null,
      },
    );
    assert.equal(unauthorized.length, 0);
    assert.equal(recovered, 1);
    assert.equal(state.hlsAuthRecoveryUsed, true);
  });

  it("un segundo 401 de reproducción con sesión válida no reintenta ni cierra la sesión", async () => {
    const added = addChannel(emptyCatalog(), { name: "Canal 1", acestreamId: "a".repeat(40) });
    const state = createAppState();
    state.catalog = added.catalog;
    state.hlsAuthRecoveryUsed = true;
    const unauthorized: string[] = [];
    let recovered = 0;
    let rendered = 0;
    await handlePlaybackFailure(
      state,
      {
        renderList: () => undefined,
        renderStage: () => {
          rendered += 1;
        },
        onUnauthorized: (msg) => unauthorized.push(msg),
        confirmSession: async () => "valid",
        recoverPlaybackAuth: async () => {
          recovered += 1;
        },
      },
      {
        kind: "auth",
        status: 401,
        message: "Tu sesión ha caducado o no es válida. Vuelve a entrar.",
        telemetry: null,
      },
    );
    assert.equal(unauthorized.length, 0);
    assert.equal(recovered, 0);
    assert.equal(rendered, 1);
    assert.equal(state.playerState.phase, "error");
  });

  it("un 403 de /v1/me no cierra la sesión", async () => {
    let meCalls = 0;
    const result = await enterWithFailClosedRole({
      setRole: () => undefined,
      applyChrome: () => undefined,
      loadCatalog: async () => undefined,
      loadMe: async () => {
        meCalls += 1;
        throw new ApiError("Permiso denegado.", 403);
      },
      retryDelaysMs: [1],
      sleep: async () => undefined,
    });
    assert.equal(meCalls, 1);
    assert.equal(result.status, "ok");
    if (result.status === "ok") {
      assert.equal(result.role, null);
      assert.equal(result.meFailed, true);
    }
  });

  it("loadCapabilitiesUntilReady no reintenta un 404 permanente", async () => {
    let calls = 0;
    await assert.rejects(
      () => loadCapabilitiesUntilReady(async () => {
        calls += 1;
        return new Response("no", { status: 404 });
      }, { retryDelaysMs: [1], maxAttempts: 1, sleep: async () => undefined, capMs: 50 }),
      (error: unknown) => error instanceof ApiError && error.status === 404,
    );
    assert.equal(calls, 1);
  });

  it("loadCapabilitiesUntilReady reintenta 503 hasta el tope y luego falla", async () => {
    let now = 0;
    let calls = 0;
    await assert.rejects(
      () => loadCapabilitiesUntilReady(async () => {
        calls += 1;
        return new Response("bad gateway", { status: 503 });
      }, {
        retryDelaysMs: [10],
        maxAttempts: 1,
        capMs: 25,
        now: () => now,
        sleep: async (ms) => {
          now += ms;
        },
      }),
      (error: unknown) => error instanceof ApiError && error.status === 503,
    );
    assert.ok(calls >= 2, `debía reintentar antes del tope, llamadas=${calls}`);
  });

  it("fetchCapabilities no devuelve fail-closed público si el primer intento es de red", async () => {
    let calls = 0;
    const caps = await fetchCapabilities(async () => {
      calls += 1;
      if (calls < 3) throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify(ADMIN_CAPS), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }, { retryDelaysMs: [1, 1], sleep: async () => undefined });
    assert.equal(calls, 3);
    assert.notDeepEqual(caps, DEFAULT_FAIL_CLOSED_CAPABILITIES);
    assert.equal(caps.manualLogin, true);
  });
});
