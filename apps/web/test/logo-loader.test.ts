import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError, parseRetryAfterSec } from "../src/api.ts";
import { createLogoLoader, DEFAULT_LOGO_MAX_CONCURRENT } from "../src/logo-loader.ts";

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

  it("limita la concurrencia a 3 en vuelo al encolar 86 canales y prioriza visibles", async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    let fetched = 0;
    const order: string[] = [];
    let counter = 0;

    const loader = createLogoLoader({
      maxEntries: 100,
      maxConcurrent: DEFAULT_LOGO_MAX_CONCURRENT,
      fetchLogo: async (url) => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        fetched += 1;
        order.push(url);
        await new Promise((r) => setTimeout(r, 1));
        inFlight -= 1;
        return new Blob(["png"], { type: "image/png" });
      },
      createObjectURL: () => `blob:q-${++counter}`,
      revokeObjectURL: () => {},
    });

    const pending: Promise<string | null>[] = [];
    for (let i = 1; i <= 86; i += 1) {
      pending.push(loader.load(`https://cdn.example.com/ch-${i}.png`, undefined, {
        priority: i === 80 ? "visible" : "normal",
      }));
    }

    const results = await Promise.all(pending);
    assert.equal(results.filter(Boolean).length, 86);
    assert.equal(fetched, 86);
    assert.ok(peakInFlight <= 3, `concurrencia pico inesperada: ${peakInFlight}`);
    // El logo 80 (visible) debe adelantarse muy por delante de la cola normal.
    assert.ok(order.indexOf("https://cdn.example.com/ch-80.png") < 10);
    loader.dispose();
  });

  it("cancela tareas todavía en cola sin disparar fetchLogo al abortar su señal", async () => {
    const started: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const loader = createLogoLoader({
      maxConcurrent: 1,
      fetchLogo: async (url) => {
        started.push(url);
        if (url.endsWith("1.png")) await firstGate;
        return new Blob(["png"], { type: "image/png" });
      },
      createObjectURL: () => "blob:queued-abort",
      revokeObjectURL: () => {},
    });

    const p1 = loader.load("https://cdn.example.com/1.png");
    const ac2 = new AbortController();
    const p2 = loader.load("https://cdn.example.com/2.png", ac2.signal);
    const p3 = loader.load("https://cdn.example.com/3.png");

    // Abortar 2 mientras sigue en cola.
    ac2.abort();
    assert.equal(await p2, null);

    releaseFirst();
    assert.equal(await p1, "blob:queued-abort");
    assert.equal(await p3, "blob:queued-abort");
    assert.deepEqual(started, [
      "https://cdn.example.com/1.png",
      "https://cdn.example.com/3.png",
    ]);
    loader.dispose();
  });

  it("aplica backoff global ante HTTP 429 con Retry-After sin tormenta de reintentos y reanuda al expirar", async () => {
    let clockMs = 1_000_000;
    let fetchCalls = 0;
    let return429 = true;
    let counter = 0;

    const loader = createLogoLoader({
      maxConcurrent: 1,
      now: () => clockMs,
      fetchLogo: async () => {
        fetchCalls += 1;
        if (return429) {
          throw new ApiError("Demasiadas peticiones", 429, "rate_limited", undefined, 12);
        }
        return new Blob(["png"], { type: "image/png" });
      },
      createObjectURL: () => `blob:ok-${++counter}`,
      revokeObjectURL: () => {},
    });

    // Encolamos 5 logos: el primero devuelve 429 (Retry-After: 12) y los otros 4 se drenan sin disparar más HTTP.
    const batch = await Promise.all([
      loader.load("https://cdn.example.com/r1.png"),
      loader.load("https://cdn.example.com/r2.png"),
      loader.load("https://cdn.example.com/r3.png"),
      loader.load("https://cdn.example.com/r4.png"),
      loader.load("https://cdn.example.com/r5.png"),
    ]);
    assert.deepEqual(batch, [null, null, null, null, null]);
    assert.equal(fetchCalls, 1);
    assert.equal(loader.rateLimitedUntil(), clockMs + 12_000);

    // Durante el cooldown no se dispara ninguna petición adicional.
    clockMs += 5_000;
    assert.equal(await loader.load("https://cdn.example.com/r6.png"), null);
    assert.equal(fetchCalls, 1);

    // Al expirar el cooldown vuelve a cargar con normalidad.
    clockMs += 7_001;
    return429 = false;
    assert.equal(await loader.load("https://cdn.example.com/r6.png"), "blob:ok-1");
    assert.equal(fetchCalls, 2);
    loader.dispose();
  });

  it("parseRetryAfterSec soporta segundos enteros y fecha HTTP", () => {
    assert.equal(parseRetryAfterSec("15", 1000), 15);
    assert.equal(parseRetryAfterSec("0", 1000), 0);
    assert.equal(parseRetryAfterSec(null, 1000), undefined);
    assert.equal(parseRetryAfterSec("invalid", 1000), undefined);
    const now = Date.parse("2026-12-30T15:00:00.000Z");
    assert.equal(parseRetryAfterSec("Wed, 30 Dec 2026 15:00:25 GMT", now), 25);
  });

  it("loadResult distingue rate_limited (429 y cola drenada) de error definitivo (404 concurrente)", async () => {
    let release404!: () => void;
    const wait404 = new Promise<void>((resolve) => {
      release404 = resolve;
    });
    let bothStarted = 0;
    let notifyBothStarted!: () => void;
    const allInFlight = new Promise<void>((resolve) => {
      notifyBothStarted = resolve;
    });

    const loader = createLogoLoader({
      maxConcurrent: 2,
      minRateLimitCooldownMs: 60,
      defaultRateLimitCooldownMs: 60,
      fetchLogo: async (url) => {
        bothStarted += 1;
        if (bothStarted === 2) notifyBothStarted();
        if (url.endsWith("429.png")) {
          await allInFlight;
          throw new ApiError("Demasiadas peticiones", 429, "rate_limited", undefined, 0.06);
        }
        if (url.endsWith("404.png")) {
          await wait404;
          throw new ApiError("No encontrado", 404, "not_found");
        }
        return new Blob(["png"], { type: "image/png" });
      },
      createObjectURL: () => "blob:never",
      revokeObjectURL: () => {},
    });

    const p429 = loader.loadResult("https://cdn.example.com/429.png");
    const p404 = loader.loadResult("https://cdn.example.com/404.png");
    const pQueued = loader.loadResult("https://cdn.example.com/queued.png");

    // Esperamos a que el 429 active el cooldown global y drene pQueued.
    const [res429, resQueued] = await Promise.all([p429, pQueued]);
    assert.deepEqual(res429, { status: "rate_limited" });
    assert.deepEqual(resQueued, { status: "rate_limited" });
    assert.equal(loader.isRateLimited(), true);

    // Ahora liberamos el 404 concurrente MIENTRAS isRateLimited() sigue activo.
    release404();
    const res404 = await p404;
    assert.deepEqual(res404, { status: "error" });

    // Una peticion nueva durante el enfriamiento devuelve rate_limited.
    const resDuring = await loader.loadResult("https://cdn.example.com/during.png");
    assert.deepEqual(resDuring, { status: "rate_limited" });

    loader.dispose();
  });

  it("onRateLimitClear notifica una sola vez al expirar, prolonga con un segundo 429 y dispose() evita notificaciones", async () => {
    // 1) Notificacion unica al expirar el enfriamiento.
    const loaderSingle = createLogoLoader({
      maxConcurrent: 1,
      minRateLimitCooldownMs: 35,
      defaultRateLimitCooldownMs: 35,
      fetchLogo: async () => {
        throw new ApiError("Demasiadas peticiones", 429, "rate_limited", undefined, 0.035);
      },
      createObjectURL: () => "blob:none",
      revokeObjectURL: () => {},
    });
    let singleClearCalls = 0;
    loaderSingle.onRateLimitClear(() => {
      singleClearCalls += 1;
    });
    await loaderSingle.loadResult("https://cdn.example.com/s1.png");
    assert.equal(singleClearCalls, 0);
    await new Promise((r) => setTimeout(r, 85));
    assert.equal(singleClearCalls, 1);
    assert.equal(loaderSingle.isRateLimited(), false);
    loaderSingle.dispose();

    // 2) Un segundo 429 concurrente prolonga el enfriamiento sin notificacion prematura.
    let releaseSecond429!: () => void;
    const waitSecond429 = new Promise<void>((resolve) => {
      releaseSecond429 = resolve;
    });
    const loaderExtend = createLogoLoader({
      maxConcurrent: 2,
      minRateLimitCooldownMs: 30,
      defaultRateLimitCooldownMs: 40,
      fetchLogo: async (url) => {
        if (url.endsWith("first.png")) {
          throw new ApiError("Demasiadas peticiones", 429, "rate_limited", undefined, 0.045);
        }
        await waitSecond429;
        throw new ApiError("Demasiadas peticiones", 429, "rate_limited", undefined, 0.14);
      },
      createObjectURL: () => "blob:none",
      revokeObjectURL: () => {},
    });
    let extendClearCalls = 0;
    loaderExtend.onRateLimitClear(() => {
      extendClearCalls += 1;
    });
    const pFirst = loaderExtend.loadResult("https://cdn.example.com/first.png");
    const pSecond = loaderExtend.loadResult("https://cdn.example.com/second.png");
    await pFirst;
    await new Promise((r) => setTimeout(r, 15));
    releaseSecond429();
    await pSecond;

    // A los ~75 ms el primer cooldown (45 ms) ya habria expirado, pero el segundo lo prolongo hasta ~155 ms.
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(extendClearCalls, 0);
    assert.equal(loaderExtend.isRateLimited(), true);

    // Tras expirar el enfriamiento prolongado se notifica exactamente una vez.
    await new Promise((r) => setTimeout(r, 130));
    assert.equal(extendClearCalls, 1);
    assert.equal(loaderExtend.isRateLimited(), false);
    loaderExtend.dispose();

    // 3) dispose() cancela el temporizador e impide notificaciones posteriores.
    const loaderDispose = createLogoLoader({
      maxConcurrent: 1,
      minRateLimitCooldownMs: 35,
      defaultRateLimitCooldownMs: 35,
      fetchLogo: async () => {
        throw new ApiError("Demasiadas peticiones", 429, "rate_limited", undefined, 0.035);
      },
      createObjectURL: () => "blob:none",
      revokeObjectURL: () => {},
    });
    let disposeClearCalls = 0;
    loaderDispose.onRateLimitClear(() => {
      disposeClearCalls += 1;
    });
    await loaderDispose.loadResult("https://cdn.example.com/d1.png");
    loaderDispose.dispose();
    await new Promise((r) => setTimeout(r, 85));
    assert.equal(disposeClearCalls, 0);
  });
});
