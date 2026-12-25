import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Source } from "@bootleague/domain";
import { pickFailoverSource } from "../src/failover.ts";

function source(id: string, priority = 0, overrides: Partial<Source> = {}): Source {
  return {
    id,
    channelId: "ch-1",
    acestreamId: "a".repeat(40),
    label: null,
    quality: "HD",
    priority,
    health: { checks: 0, ok: 0, lastOkAt: null },
    ...overrides,
  };
}

describe("failover entre fuentes", () => {
  it("elige la siguiente fuente no intentada", () => {
    const sources = [source("a", 0), source("b", 1)];
    const next = pickFailoverSource({
      sources,
      attemptedSourceIds: new Set(["a"]),
      failedSourceIds: new Set(["a"]),
      manualSourcePick: false,
    });
    assert.equal(next?.id, "b");
  });

  it("no entra en bucle cuando ya se probaron todas", () => {
    const sources = [source("a"), source("b")];
    const next = pickFailoverSource({
      sources,
      attemptedSourceIds: new Set(["a", "b"]),
      failedSourceIds: new Set(["a", "b"]),
      manualSourcePick: false,
    });
    assert.equal(next, null);
  });

  it("omite HLS directo sin identificador en el failover automático", () => {
    const direct = source("hls", 0, {
      kind: "hls",
      acestreamId: "",
      hlsUrl: "https://example.test/stream.m3u8",
    });
    const ace = source("ace", 1);
    const next = pickFailoverSource({
      sources: [direct, ace],
      attemptedSourceIds: new Set(["fail"]),
      failedSourceIds: new Set(["fail"]),
      manualSourcePick: false,
    });
    assert.equal(next?.id, "ace");
  });

  it("respeta elección manual sin saltar de fuente", () => {
    const next = pickFailoverSource({
      sources: [source("a"), source("b")],
      attemptedSourceIds: new Set(["a"]),
      failedSourceIds: new Set(["a"]),
      manualSourcePick: true,
    });
    assert.equal(next, null);
  });
});