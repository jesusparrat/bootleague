import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  afterNativeReload,
  createNativeWatchdogSnapshot,
  decideNativeStall,
  NATIVE_STALL_TIMEOUT_MS,
} from "../src/native-watchdog.ts";

describe("watchdog HLS nativo", () => {
  it("pide recarga antes de escalar a fatal", () => {
    const start = 1_000;
    const snapshot = createNativeWatchdogSnapshot(12, start);
    const stalled = decideNativeStall(snapshot, 12, start + NATIVE_STALL_TIMEOUT_MS + 1, false, false);
    assert.equal(stalled, "reload");
    const after = afterNativeReload(snapshot, start + NATIVE_STALL_TIMEOUT_MS + 1);
    const fatal = decideNativeStall(after, 12, start + 2 * NATIVE_STALL_TIMEOUT_MS + 2, false, false);
    assert.equal(fatal, "fatal");
  });

  it("no marca parada si el vídeo avanza", () => {
    const snapshot = createNativeWatchdogSnapshot(1, 0);
    assert.equal(decideNativeStall(snapshot, 2, 20_000, false, false), "ok");
  });
});