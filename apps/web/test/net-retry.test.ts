import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError, createApi } from "../src/api.ts";
import {
  clearBootLeagueCachesAndReload,
  fetchWithTimeout,
  isTimeoutError,
  retryTransient,
} from "../src/net-retry.ts";

describe("net-retry y createApi frente a microcortes fuera de casa", () => {
  it("fetchWithTimeout lanza TimeoutError al agotar el plazo", async () => {
    const slowFetch = (_input: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new Error("aborted"));
        });
      });

    await assert.rejects(
      () => fetchWithTimeout(slowFetch, "/v1/catalog", {}, 15),
      (error: unknown) => isTimeoutError(error),
    );
  });

  it("retryTransient reintenta fallos transitorios y devuelve el éxito", async () => {
    let attempts = 0;
    const waits: number[] = [];
    const result = await retryTransient(
      async () => {
        attempts += 1;
        if (attempts < 3) throw new ApiError("red", 0, "network");
        return "ok";
      },
      {
        delaysMs: [10, 20],
        sleep: async (ms) => {
          waits.push(ms);
        },
        shouldRetry: (err) => err instanceof ApiError && err.status === 0,
      },
    );
    assert.equal(result, "ok");
    assert.equal(attempts, 3);
    assert.deepEqual(waits, [10, 20]);
  });

  it("createApi.catalog() reintenta red y 503 pero nunca reintenta 401", async () => {
    let calls = 0;
    const api = createApi("secret-token", {
      retryDelaysMs: [1, 1],
      sleep: async () => undefined,
      fetch: async () => {
        calls += 1;
        if (calls === 1) throw new TypeError("Load failed");
        if (calls === 2) {
          return new Response(JSON.stringify({ error: "ocupado" }), { status: 503 });
        }
        return new Response(JSON.stringify({ channels: [], sources: [], events: [] }), { status: 200 });
      },
    });

    const catalog = await api.catalog();
    assert.equal(calls, 3);
    assert.deepEqual(catalog.channels, []);

    let authCalls = 0;
    const authFailApi = createApi("bad-token", {
      retryDelaysMs: [1, 1],
      sleep: async () => undefined,
      fetch: async () => {
        authCalls += 1;
        return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
      },
    });

    await assert.rejects(
      () => authFailApi.catalog(),
      (error: unknown) => error instanceof ApiError && error.status === 401,
    );
    assert.equal(authCalls, 1);
  });

  it("createApi.catalog() clasifica respuesta 200 HTML como invalid_json sin reintentar indefinidamente", async () => {
    let calls = 0;
    const api = createApi("secret-token", {
      retryDelaysMs: [1, 1],
      sleep: async () => undefined,
      fetch: async () => {
        calls += 1;
        return new Response("<html>portal cautivo</html>", { status: 200 });
      },
    });

    await assert.rejects(
      () => api.catalog(),
      (error: unknown) => error instanceof ApiError && error.status === 200 && error.code === "invalid_json",
    );
    assert.equal(calls, 1);
  });

  it("clearBootLeagueCachesAndReload borra solo cachés bootleague-*, desregistra SW y recarga", async () => {
    let unregistered = 0;
    const deleted: string[] = [];
    let reloaded = false;

    await clearBootLeagueCachesAndReload({
      sw: {
        getRegistrations: async () => [
          {
            unregister: async () => {
              unregistered += 1;
              return true;
            },
          },
        ],
      },
      cacheStorage: {
        keys: async () => ["bootleague-shell-v1", "bootleague-shell-v2", "otra-app"],
        delete: async (key: string) => {
          deleted.push(key);
          return true;
        },
      },
      reload: () => {
        reloaded = true;
      },
    });

    assert.equal(unregistered, 1);
    assert.deepEqual(deleted.sort(), ["bootleague-shell-v1", "bootleague-shell-v2"]);
    assert.equal(reloaded, true);
  });
});
