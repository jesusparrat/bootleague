import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Source } from "@bootlyga/domain";
import { pickFailoverSource } from "../src/failover.ts";

function source(id: string, priority = 0): Source {
  return {
    id,
    channelId: "ch-1",
    acestreamId: "0123456789abcdef0123456789abcdef01234567",
    label: null,
    quality: "HD",
    priority,
    health: { checks: 0, ok: 0, lastOkAt: null },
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