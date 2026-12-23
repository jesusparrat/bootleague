import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  afterNativeReload,
  afterNativeTimeAdvance,
  createNativeWatchdogSnapshot,
  decideNativeStall,
  decideNativeStartup,
  NATIVE_STARTUP_GRACE_MS,
  resetNativeWatchdog,
  NATIVE_STALL_TIMEOUT_MS,
} from "../src/native-watchdog.ts";

describe("watchdog HLS nativo", () => {
  it("pide recarga antes de escalar a fatal y reinicia lastTime a 0 tras recarga", () => {
    const start = 1_000;
    const snapshot = createNativeWatchdogSnapshot(120, start);
    const stallAt = start + NATIVE_STALL_TIMEOUT_MS + 1;
    assert.equal(decideNativeStall(snapshot, 120, stallAt, false, false), "reload");

    const after = afterNativeReload(snapshot, stallAt);
    assert.equal(after.reloadUsed, true);
    assert.equal(after.lastTime, 0);
    assert.equal(after.lastAdvanceAt, stallAt);

    // Tras video.load(), currentTime vuelve a empezar desde 0 y avanza con normalidad.
    assert.equal(decideNativeStall(after, 1.5, stallAt + NATIVE_STALL_TIMEOUT_MS + 1, false, false), "ok");
    const advanced = afterNativeTimeAdvance(after, 1.5, stallAt + 3_000);
    assert.equal(advanced.lastTime, 1.5);
    assert.equal(advanced.reloadUsed, true);

    // Si tras la recarga sigue clavado en 0 hasta superar el timeout, escala a fatal.
    const fatal = decideNativeStall(after, 0, stallAt + NATIVE_STALL_TIMEOUT_MS + 1, false, false);
    assert.equal(fatal, "fatal");
  });

  it("no marca parada si el vídeo avanza", () => {
    const snapshot = createNativeWatchdogSnapshot(1, 0);
    assert.equal(decideNativeStall(snapshot, 2, 20_000, false, false), "ok");
  });
});
describe("watchdog HLS nativo: arranque y visibilidad", () => {
  it("separa la gracia de arranque (40 s) de la congelación en directo (22 s)", () => {
    assert.equal(NATIVE_STARTUP_GRACE_MS, 40_000);
    assert.equal(NATIVE_STALL_TIMEOUT_MS, 22_000);
    assert.ok(NATIVE_STARTUP_GRACE_MS > NATIVE_STALL_TIMEOUT_MS);
    assert.equal(decideNativeStartup(0, NATIVE_STARTUP_GRACE_MS - 1), "wait");
    assert.equal(decideNativeStartup(0, NATIVE_STARTUP_GRACE_MS), "timeout");
  });

  it("resetNativeWatchdog reinicia contadores y conserva reloadUsed", () => {
    const snap = { lastTime: 3, lastAdvanceAt: 0, reloadUsed: true };
    const next = resetNativeWatchdog(snap, 9, 100_000);
    assert.deepEqual(next, { lastTime: 9, lastAdvanceAt: 100_000, reloadUsed: true });
    assert.equal(decideNativeStall(next, 9, 100_000 + 5_000, false, false), "ok");
  });
});

describe("recordNativeTimeout", () => {
  it("anota el tiempo agotado nativo como fallo del reproductor", async () => {
    const { clearIncidents, getIncidents } = await import("../src/diagnostics.ts");
    const { recordNativeTimeout } = await import("../src/native-watchdog.ts");
    clearIncidents();
    recordNativeTimeout("startup");
    const [incident] = getIncidents();
    assert.equal(incident?.source, "native");
    assert.equal(incident?.cause, "player_error");
  });
});
