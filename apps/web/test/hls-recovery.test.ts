import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createHlsRecoveryCounters,
  decideHlsFatalError,
  HLS_ERROR_MEDIA,
  HLS_ERROR_NETWORK,
  markHlsPlaying,
  MAX_MEDIA_RETRIES,
  MAX_NETWORK_RETRIES,
  networkBackoffMs,
  STABLE_PLAYBACK_RESET_MS,
} from "../src/hls-recovery.ts";

describe("recuperación hls.js", () => {
  it("reintenta errores de red con backoff acotado", () => {
    const counters = createHlsRecoveryCounters();
    const first = decideHlsFatalError({ type: HLS_ERROR_NETWORK, fatal: true }, counters, 0);
    assert.deepEqual(first, { action: "retry-network", delayMs: networkBackoffMs(1) });
    assert.equal(counters.networkRetries, 1);
  });

  it("agota los reintentos de red y escala a fatal", () => {
    const counters = createHlsRecoveryCounters();
    counters.networkRetries = MAX_NETWORK_RETRIES;
    const end = decideHlsFatalError({ type: HLS_ERROR_NETWORK, fatal: true }, counters, 0);
    assert.deepEqual(end, { action: "fatal" });
  });

  it("recupera errores de media con tope", () => {
    const counters = createHlsRecoveryCounters();
    const now = 10_000;
    const first = decideHlsFatalError({ type: HLS_ERROR_MEDIA, fatal: true }, counters, now);
    assert.deepEqual(first, { action: "retry-media" });
    counters.mediaRetries = MAX_MEDIA_RETRIES;
    counters.lastMediaRecoverAt = now;
    const end = decideHlsFatalError({ type: HLS_ERROR_MEDIA, fatal: true }, counters, now + 2_500);
    assert.deepEqual(end, { action: "fatal" });
  });

  it("resetea contadores tras reproducción estable sostenida de 60 s", () => {
    const counters = createHlsRecoveryCounters();
    let now = 1_000;

    // 3 microcortes espaciados más de 60 s entre sí no agotan el cupo.
    for (let i = 0; i < MAX_NETWORK_RETRIES + 2; i += 1) {
      const decision = decideHlsFatalError({ type: HLS_ERROR_NETWORK, fatal: true }, counters, now);
      assert.deepEqual(decision, { action: "retry-network", delayMs: networkBackoffMs(1) });
      markHlsPlaying(counters, now + 2_000);
      assert.equal(markHlsPlaying(counters, now + 30_000), false);
      assert.equal(markHlsPlaying(counters, now + 2_000 + STABLE_PLAYBACK_RESET_MS), true);
      assert.equal(counters.networkRetries, 0);
      assert.equal(counters.mediaRetries, 0);
      now += STABLE_PLAYBACK_RESET_MS + 10_000;
    }

    // También resetea al entrar un error si llevaba >= 60 s estable sin poll intermedio.
    decideHlsFatalError({ type: HLS_ERROR_MEDIA, fatal: true }, counters, now);
    assert.equal(counters.mediaRetries, 1);
    markHlsPlaying(counters, now + 1_000);
    const afterLongStable = decideHlsFatalError(
      { type: HLS_ERROR_MEDIA, fatal: true },
      counters,
      now + 1_000 + STABLE_PLAYBACK_RESET_MS,
    );
    assert.deepEqual(afterLongStable, { action: "retry-media" });
    assert.equal(counters.mediaRetries, 1);
  });
});
describe("micro-cortes con colchón", () => {
  it("un corte de red con colchón no cambia de fuente ni gasta reintentos", () => {
    const counters = createHlsRecoveryCounters();
    const decision = decideHlsFatalError({ type: "networkError", fatal: true }, counters, 1_000, 8);
    assert.equal(decision.action, "micro-cut");
    assert.equal(counters.networkRetries, 0);
  });

  it("sin colchón se usa el camino normal", () => {
    const counters = createHlsRecoveryCounters();
    const decision = decideHlsFatalError({ type: "networkError", fatal: true }, counters, 1_000, 0.5);
    assert.equal(decision.action, "retry-network");
  });

  it("el presupuesto global se agota y vuelve el camino normal", () => {
    const counters = createHlsRecoveryCounters();
    for (let i = 0; i < 4; i += 1) {
      assert.equal(decideHlsFatalError({ type: "networkError", fatal: true }, counters, 1_000 + i, 8).action, "micro-cut");
    }
    assert.equal(decideHlsFatalError({ type: "networkError", fatal: true }, counters, 1_010, 8).action, "retry-network");
  });
});
