import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Source } from "@bootleague/domain";
import {
  DIRECT_HLS_NOT_CONNECTED_MESSAGE,
  firstPlayableSource,
  isPlayableSource,
} from "../src/playable-source.ts";

const ACE = "a".repeat(40);

function base(id: string, overrides: Partial<Source> = {}): Source {
  return {
    id,
    channelId: "ch-1",
    acestreamId: ACE,
    quality: "HD",
    label: null,
    priority: 0,
    health: { checks: 0, ok: 0, lastOkAt: null },
    ...overrides,
  };
}

describe("isPlayableSource", () => {
  it("acepta Acestream y HLS con identificador", () => {
    assert.equal(isPlayableSource(base("a1")), true);
    assert.equal(isPlayableSource(base("h1", { kind: "hls", acestreamId: ACE })), true);
  });

  it("rechaza HLS directo sin identificador", () => {
    assert.equal(
      isPlayableSource(base("h2", { kind: "hls", acestreamId: "", hlsUrl: "https://example.test/live.m3u8" })),
      false,
    );
  });

  it("elige la primera reproducible", () => {
    const direct = base("d", { kind: "hls", acestreamId: "", hlsUrl: "https://example.test/x.m3u8" });
    const ace = base("ok");
    assert.equal(firstPlayableSource([direct, ace])?.id, "ok");
  });

  it("expone el mensaje de HLS directo", () => {
    assert.match(DIRECT_HLS_NOT_CONNECTED_MESSAGE, /HLS directas/);
  });
});