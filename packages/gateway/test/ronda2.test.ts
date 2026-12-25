import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { addChannel, type Source } from "@bootlyga/domain";
import { createCatalogStore, type CatalogStore } from "../src/catalogStore.ts";
import { manualClock } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
import { createHealthTracker, DEFAULT_HEALTH_DEBOUNCE_MS } from "../src/healthTracker.ts";
import { createPairingManager } from "../src/pairing.ts";
import { MAX_EVENTS_IMPORT, MAX_M3U_IMPORT_CHANNELS } from "../src/payloads.ts";
import { ace, headers, openSession, startStack, TOKEN } from "./stack.ts";

describe("emparejamiento de 6 dígitos", () => {
  it("genera hasta 5 códigos, canjea una sola vez, caduca a los 5 min y aplica rate-limit", () => {
    const clock = manualClock(Date.parse("2026-12-22T20:00:00.000Z"));
    const pairing = createPairingManager({
      clock,
      maxActiveCodes: 5,
      maxFailures: 3,
      rateWindowMs: 60_000,
    });

    const issued = [];
    for (let i = 0; i < 5; i += 1) {
      const entry = pairing.issue();
      assert.match(entry.code, /^\d{6}$/);
      assert.equal(entry.expiresAt, "2026-12-22T20:05:00.000Z");
      issued.push(entry);
    }
    assert.equal(pairing.activeCount(), 5);
    assert.throws(() => pairing.issue());

    const first = issued[0]!;
    const ok = pairing.redeem(first.code, "10.0.0.2");
    assert.deepEqual(ok, { ok: true });
    assert.equal(pairing.activeCount(), 4);

    // Un segundo canje del mismo código falla.
    const replay = pairing.redeem(first.code, "10.0.0.2");
    assert.deepEqual(replay, { ok: false, status: 401, error: "pairing_invalid_or_expired" });

    // Formato inválido devuelve 400.
    assert.deepEqual(pairing.redeem("12ab", "10.0.0.2"), { ok: false, status: 400, error: "invalid_code" });

    // Caducidad de 5 minutos.
    const expiring = issued[1]!;
    void clock.advance(5 * 60_000);
    assert.equal(pairing.activeCount(), 0);
    assert.deepEqual(pairing.redeem(expiring.code, "10.0.0.3"), {
      ok: false,
      status: 401,
      error: "pairing_invalid_or_expired",
    });

    // Rate-limit ante intentos fallidos repetidos (ventana global y por IP renovada).
    void clock.advance(60_000);
    const ip = "10.0.0.9";
    assert.deepEqual(pairing.redeem("999999", ip), { ok: false, status: 401, error: "pairing_invalid_or_expired" });
    assert.deepEqual(pairing.redeem("888888", ip), { ok: false, status: 401, error: "pairing_invalid_or_expired" });
    assert.deepEqual(pairing.redeem("777777", ip), { ok: false, status: 401, error: "pairing_invalid_or_expired" });
    assert.deepEqual(pairing.redeem("666666", ip), { ok: false, status: 429, error: "too_many_attempts" });

    // Tras expirar la ventana de rate-limit vuelve a aceptar intentos.
    void clock.advance(60_000);
    const fresh = pairing.issue();
    assert.deepEqual(pairing.redeem(fresh.code, ip), { ok: true });
  });

  it("rate-limit global: no se elude cambiando clientKey", () => {
    const clock = manualClock(Date.parse("2026-12-22T21:00:00.000Z"));
    const pairing = createPairingManager({
      clock,
      maxFailures: 2,
      rateWindowMs: 60_000,
    });

    assert.deepEqual(pairing.redeem("111111", "10.0.0.1"), {
      ok: false,
      status: 401,
      error: "pairing_invalid_or_expired",
    });
    assert.deepEqual(pairing.redeem("222222", "10.0.0.2"), {
      ok: false,
      status: 401,
      error: "pairing_invalid_or_expired",
    });
    assert.deepEqual(pairing.redeem("333333", "10.0.0.3"), {
      ok: false,
      status: 429,
      error: "too_many_attempts",
    });
  });

  it("HTTP: POST /v1/pairing exige Bearer y no loguea el token; POST /v1/pairing/redeem canjea sin Bearer", async () => {
    const stack = await startStack();
    const logs: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    };
    try {
      const opened = await openSession(stack.base, ace("a"));
      const hlsCookie = (opened.response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

      const noAuth = await fetch(`${stack.base}/v1/pairing`, { method: "POST" });
      assert.equal(noAuth.status, 401);
      const cookieAuth = await fetch(`${stack.base}/v1/pairing`, {
        method: "POST",
        headers: { cookie: hlsCookie },
      });
      assert.equal(cookieAuth.status, 401);

      const issuedRes = await fetch(`${stack.base}/v1/pairing`, {
        method: "POST",
        headers: headers(),
      });
      assert.equal(issuedRes.status, 201);
      const issued = await issuedRes.json() as { code: string; expiresAt: string };
      assert.match(issued.code, /^\d{6}$/);
      assert.ok(!Number.isNaN(Date.parse(issued.expiresAt)));

      const badFormat = await fetch(`${stack.base}/v1/pairing/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: "12" }),
      });
      assert.equal(badFormat.status, 400);
      assert.deepEqual(await badFormat.json(), { error: "invalid_code" });

      const redeemOk = await fetch(`${stack.base}/v1/pairing/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: issued.code }),
      });
      assert.equal(redeemOk.status, 200);
      const redeemed = await redeemOk.json() as { token: string };
      assert.match(redeemed.token, /^[A-Za-z0-9_-]{43}$/);
      assert.notEqual(redeemed.token, TOKEN);

      const redeemAgain = await fetch(`${stack.base}/v1/pairing/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: issued.code }),
      });
      assert.equal(redeemAgain.status, 401);
      assert.deepEqual(await redeemAgain.json(), { error: "pairing_invalid_or_expired" });

      assert.equal(logs.some((line) => line.includes(TOKEN)), false);
    } finally {
      console.log = originalLog;
      await stack.close();
    }
  });
});

describe("estabilidad de healthTracker, config y límites", () => {
  it("usa debounce por defecto entre 15 y 20 s, TTL por defecto de 2 min y reencola lotes si flush falla", async () => {
    assert.ok(DEFAULT_HEALTH_DEBOUNCE_MS >= 15_000 && DEFAULT_HEALTH_DEBOUNCE_MS <= 20_000);
    assert.equal(loadConfig({ BOOTLYGA_TOKEN: TOKEN }).ttlMs, 120_000);

    const dir = await mkdtemp(path.join(tmpdir(), "bootlyga-ht-"));
    const catalogPath = path.join(dir, "catalog.json");
    const underlying = createCatalogStore(catalogPath);
    const clock = manualClock(Date.parse("2026-12-22T20:00:00.000Z"));
    let failWrites = true;
    let attempts = 0;

    const flakyCatalog: CatalogStore = {
      read: () => underlying.read(),
      change: async (fn) => {
        attempts += 1;
        if (failWrites) throw new Error("disco temporalmente ocupado");
        return underlying.change(fn);
      },
    };

    try {
      let source!: Source;
      await underlying.change((current) => {
        const added = addChannel(current, { name: "Canal", acestreamId: ace("a") });
        source = added.source;
        return { catalog: added.catalog, value: added };
      });

      const tracker = createHealthTracker({
        catalog: flakyCatalog,
        clock,
        debounceMs: 15_000,
        failureCooldownMs: 30_000,
      });

      await tracker.reportSource(source.id, true, "2026-12-22T20:00:01.000Z");
      await clock.advance(14_999);
      assert.equal(attempts, 0);

      // Primer flush falla y debe reencolar el lote sin perderlo.
      await clock.advance(1);
      assert.equal(attempts, 1);
      const afterFail = await underlying.read();
      assert.equal(afterFail.sources[0]?.health.checks, 0);

      // Segundo tick ya escribe y conserva la medición original.
      failWrites = false;
      await clock.advance(15_000);
      assert.equal(attempts, 2);
      const afterRetry = await underlying.read();
      assert.equal(afterRetry.sources[0]?.health.checks, 1);
      assert.equal(afterRetry.sources[0]?.health.ok, 1);
      assert.equal(afterRetry.sources[0]?.health.lastOkAt, "2026-12-22T20:00:01.000Z");

      // recordOpenOutcome con ok: true no debe inflar salud ni checks.
      tracker.recordOpenOutcome(ace("a"), true);
      const afterOpenOk = await tracker.readCatalog();
      assert.equal(afterOpenOk.sources[0]?.health.checks, 1);
      assert.equal(afterOpenOk.sources[0]?.health.ok, 1);

      // Limpieza de failureStates al expirar cooldown y al borrar fuentes.
      tracker.recordOpenOutcome(ace("b"), false);
      tracker.recordOpenOutcome(ace("b"), false);
      assert.equal(tracker.failureStateCount(), 1);
      tracker.pruneSources(afterRetry);
      assert.equal(tracker.failureStateCount(), 0);

      tracker.recordOpenOutcome(ace("a"), false);
      assert.equal(tracker.failureStateCount(), 1);
      await clock.advance(30_000);
      tracker.pruneSources(afterRetry);
      assert.equal(tracker.failureStateCount(), 0);

      await tracker.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("renueva de forma deslizante la cookie bootlyga_hls en GET /v1/hls/:sessionId/index.m3u8", async () => {
    const stack = await startStack({ hlsCookieTtlSec: 60 });
    try {
      const opened = await fetch(`${stack.base}/v1/sessions`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ aceId: ace("c") }),
      });
      assert.equal(opened.status, 201);
      const cookiePair = (opened.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const session = await opened.json() as { sessionId: string; manifestUrl: string };

      // Con más de la mitad del TTL restante no reemite Set-Cookie.
      await stack.clock.advance(10_000);
      const freshManifest = await fetch(`${stack.base}${session.manifestUrl}`, {
        headers: { cookie: cookiePair },
      });
      assert.equal(freshManifest.status, 200);
      assert.equal(freshManifest.headers.get("set-cookie"), null);

      // Con menos de la mitad del TTL restante renueva la cookie automáticamente.
      await stack.clock.advance(30_000);
      const renewedManifest = await fetch(`${stack.base}${session.manifestUrl}`, {
        headers: { cookie: cookiePair },
      });
      assert.equal(renewedManifest.status, 200);
      const renewedSetCookie = renewedManifest.headers.get("set-cookie") ?? "";
      assert.equal(renewedSetCookie.includes("bootlyga_hls="), true);
      const renewedPair = renewedSetCookie.split(";")[0] ?? "";

      // La cookie antigua caduca, pero la renovada sigue funcionando.
      await stack.clock.advance(25_000);
      const oldRes = await fetch(`${stack.base}${session.manifestUrl}`, {
        headers: { cookie: cookiePair },
      });
      assert.equal(oldRes.status, 401);
      const newRes = await fetch(`${stack.base}${session.manifestUrl}`, {
        headers: { cookie: renewedPair },
      });
      assert.equal(newRes.status, 200);
    } finally {
      await stack.close();
    }
  });

  it("limita importación M3U a 500 canales y /v1/events/import a 1000 eventos con 400", async () => {
    const stack = await startStack();
    try {
      const m3uLines = ["#EXTM3U"];
      for (let i = 0; i <= MAX_M3U_IMPORT_CHANNELS; i += 1) {
        m3uLines.push(`#EXTINF:-1,Canal ${i}`);
        m3uLines.push(`acestream://${i.toString(16).padStart(40, "0")}`);
      }
      const tooManyM3u = await fetch(`${stack.base}/v1/import/m3u`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ text: m3uLines.join("\n") }),
      });
      assert.equal(tooManyM3u.status, 400);

      const badM3u = await fetch(`${stack.base}/v1/import/m3u`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ text: "no es un m3u" }),
      });
      assert.equal(badM3u.status, 400);

      const events = Array.from({ length: MAX_EVENTS_IMPORT + 1 }, (_unused, index) => ({
        sport: "football",
        competition: "Liga",
        title: `Partido ${index}`,
        startsAt: "2026-12-22",
        timeKnown: false,
      }));
      const tooManyEvents = await fetch(`${stack.base}/v1/events/import`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ source: "feed-test", events }),
      });
      assert.equal(tooManyEvents.status, 400);
    } finally {
      await stack.close();
    }
  });
});
