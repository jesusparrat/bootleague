import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createLogoLoader } from "../src/logo-loader.ts";

describe("createLogoLoader", () => {
  it("crea blob URLs con caché LRU acotada y revoca al expulsar o limpiar", async () => {
    let counter = 0;
    const revoked: string[] = [];
    let fetchCalls = 0;
    const loader = createLogoLoader({
      maxEntries: 2,
      fetchLogo: async () => {
        fetchCalls += 1;
        return new Blob(["png"], { type: "image/png" });
      },
      createObjectURL: () => `blob:test-${++counter}`,
      revokeObjectURL: (url) => {
        revoked.push(url);
      },
    });

    const u1 = await loader.load("https://cdn.example.com/1.png");
    const u2 = await loader.load("https://cdn.example.com/2.png");
    const u1Cached = await loader.load("https://cdn.example.com/1.png");
    assert.equal(u1, "blob:test-1");
    assert.equal(u2, "blob:test-2");
    assert.equal(u1Cached, u1);
    assert.equal(fetchCalls, 2);

    // Al tocar u1 antes de cargar u3, la entrada expulsada es u2.
    const u3 = await loader.load("https://cdn.example.com/3.png");
    assert.equal(u3, "blob:test-3");
    assert.deepEqual(revoked, ["blob:test-2"]);
    assert.equal(loader.size(), 2);

    loader.dispose();
    assert.equal(loader.size(), 0);
    assert.deepEqual(revoked.sort(), ["blob:test-1", "blob:test-2", "blob:test-3"]);
  });

  it("deduplica peticiones en vuelo para la misma URL", async () => {
    let fetchCalls = 0;
    let resolveBlob!: (b: Blob) => void;
    const loader = createLogoLoader({
      fetchLogo: () => {
        fetchCalls += 1;
        return new Promise<Blob>((resolve) => {
          resolveBlob = resolve;
        });
      },
      createObjectURL: () => "blob:dedup",
      revokeObjectURL: () => {},
    });

    const p1 = loader.load("https://cdn.example.com/same.png");
    const p2 = loader.load("https://cdn.example.com/same.png");
    resolveBlob(new Blob(["ok"], { type: "image/png" }));
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1, "blob:dedup");
    assert.equal(r2, "blob:dedup");
    assert.equal(fetchCalls, 1);
  });

  it("rechaza URLs inválidas, con credenciales o esquemas no http(s)", async () => {
    let fetchCalls = 0;
    const loader = createLogoLoader({
      fetchLogo: async () => {
        fetchCalls += 1;
        return new Blob(["ok"], { type: "image/png" });
      },
      createObjectURL: () => "blob:nope",
      revokeObjectURL: () => {},
    });

    assert.equal(await loader.load(""), null);
    assert.equal(await loader.load("javascript:alert(1)"), null);
    assert.equal(await loader.load("data:image/png;base64,AA=="), null);
    assert.equal(await loader.load("https://user:pass@cdn.example.com/a.png"), null);
    assert.equal(fetchCalls, 0);
  });

  it("el abort de un consumidor no cancela la petición para otro consumidor activo de la misma URL", async () => {
    let fetchCalls = 0;
    let sharedSignalAborted = false;
    let resolveBlob!: (b: Blob) => void;
    const loader = createLogoLoader({
      fetchLogo: (_url, signal) => {
        fetchCalls += 1;
        signal?.addEventListener("abort", () => {
          sharedSignalAborted = true;
        });
        return new Promise<Blob>((resolve) => {
          resolveBlob = resolve;
        });
      },
      createObjectURL: () => "blob:shared-ok",
      revokeObjectURL: () => {},
    });

    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const p1 = loader.load("https://cdn.example.com/shared.png", ac1.signal);
    const p2 = loader.load("https://cdn.example.com/shared.png", ac2.signal);

    // Aborta el primer consumidor mientras sigue activo el segundo.
    ac1.abort();
    assert.equal(await p1, null);
    assert.equal(sharedSignalAborted, false);

    // La petición compartida completa y entrega el logo al segundo consumidor.
    resolveBlob(new Blob(["ok"], { type: "image/png" }));
    assert.equal(await p2, "blob:shared-ok");
    assert.equal(fetchCalls, 1);
    assert.equal(loader.size(), 1);
  });

  it("cancela la petición subyacente cuando todos los suscriptores abortan y permite un reintento limpio", async () => {
    const signals: AbortSignal[] = [];
    let attempt = 0;
    let resolveSecond!: (b: Blob) => void;
    const loader = createLogoLoader({
      fetchLogo: (_url, signal) => {
        attempt += 1;
        if (signal) signals.push(signal);
        if (attempt === 1) {
          return new Promise<Blob>(() => {
            // Queda pendiente hasta que se aborte.
          });
        }
        return new Promise<Blob>((resolve) => {
          resolveSecond = resolve;
        });
      },
      createObjectURL: () => "blob:retry-ok",
      revokeObjectURL: () => {},
    });

    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const p1 = loader.load("https://cdn.example.com/cancel-all.png", ac1.signal);
    const p2 = loader.load("https://cdn.example.com/cancel-all.png", ac2.signal);

    ac1.abort();
    assert.equal(signals[0]?.aborted, false);
    ac2.abort();
    assert.equal(signals[0]?.aborted, true);
    assert.deepEqual(await Promise.all([p1, p2]), [null, null]);

    // Una nueva petición sobre la misma URL no debe ser interferida por el finally antiguo.
    const p3 = loader.load("https://cdn.example.com/cancel-all.png");
    resolveSecond(new Blob(["ok"], { type: "image/png" }));
    assert.equal(await p3, "blob:retry-ok");
    assert.equal(attempt, 2);
  });

  it("dispose() aborta peticiones en vuelo y revoca cada object URL una sola vez sin fugas", async () => {
    let counter = 0;
    const created: string[] = [];
    const revoked: string[] = [];
    let resolvePending!: (b: Blob) => void;
    let pendingSignal: AbortSignal | undefined;

    const loader = createLogoLoader({
      fetchLogo: (url, signal) => {
        if (url.endsWith("pending.png")) {
          pendingSignal = signal;
          return new Promise<Blob>((resolve) => {
            resolvePending = resolve;
          });
        }
        return Promise.resolve(new Blob(["ok"], { type: "image/png" }));
      },
      createObjectURL: () => {
        const id = `blob:dispose-${++counter}`;
        created.push(id);
        return id;
      },
      revokeObjectURL: (url) => {
        revoked.push(url);
      },
    });

    const cached = await loader.load("https://cdn.example.com/cached.png");
    assert.equal(cached, "blob:dispose-1");

    const pendingPromise = loader.load("https://cdn.example.com/pending.png");
    loader.dispose();

    assert.equal(pendingSignal?.aborted, true);
    resolvePending(new Blob(["late"], { type: "image/png" }));
    assert.equal(await pendingPromise, null);
    assert.equal(loader.size(), 0);
    assert.deepEqual(created, ["blob:dispose-1"]);
    assert.deepEqual(revoked, ["blob:dispose-1"]);

    // Llamadas posteriores a dispose() no crean ni revocan nada.
    assert.equal(await loader.load("https://cdn.example.com/after.png"), null);
    assert.deepEqual(created, ["blob:dispose-1"]);
    assert.deepEqual(revoked, ["blob:dispose-1"]);
  });

  it("no revoca blob URLs activos en el DOM cuando hay más de 64 logos bajo el mismo AbortSignal", async () => {
    let counter = 0;
    const revoked: string[] = [];
    const loader = createLogoLoader({
      fetchLogo: async () => new Blob(["png"], { type: "image/png" }),
      createObjectURL: () => `blob:active-${++counter}`,
      revokeObjectURL: (url) => {
        revoked.push(url);
      },
    });

    const ac = new AbortController();
    const total = 70;
    const urls: (string | null)[] = [];
    for (let i = 1; i <= total; i += 1) {
      urls.push(await loader.load(`https://cdn.example.com/logo-${i}.png`, ac.signal));
    }

    // Ninguno de los 70 logos activos debe haber sido revocado mientras el render siga vivo.
    assert.equal(urls.filter(Boolean).length, total);
    assert.equal(loader.size(), total);
    assert.deepEqual(revoked, []);

    // Al abortar el render, los 6 más antiguos se expulsan y revocan para volver al límite de 64.
    ac.abort();
    assert.equal(loader.size(), 64);
    assert.deepEqual(revoked, [
      "blob:active-1",
      "blob:active-2",
      "blob:active-3",
      "blob:active-4",
      "blob:active-5",
      "blob:active-6",
    ]);

    // Cargar uno más sin signal expulsa el siguiente más antiguo sin fugas.
    await loader.load("https://cdn.example.com/logo-71.png");
    assert.equal(loader.size(), 64);
    assert.equal(revoked.length, 7);
    assert.equal(revoked.at(-1), "blob:active-7");

    loader.dispose();
    assert.equal(loader.size(), 0);
    assert.equal(revoked.length, total + 1);
  });
});
