import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createHlsRecoveryCounters,
  decideHlsFatalError,
  HLS_ERROR_MEDIA,
  HLS_ERROR_NETWORK,
  MAX_MEDIA_RETRIES,
  MAX_NETWORK_RETRIES,
  networkBackoffMs,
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
});