import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Source } from "@bootleague/domain";
import { agendaPlaySource } from "../src/catalog-view.ts";

const ACE = "a".repeat(40);

function ace(id: string): Source {
  return {
    id,
    channelId: "ch",
    acestreamId: ACE,
    quality: "HD",
    label: null,
    priority: 0,
    health: { checks: 0, ok: 0, lastOkAt: null },
  };
}

function directHls(id: string): Source {
  return {
    id,
    channelId: "ch",
    acestreamId: "",
    kind: "hls",
    hlsUrl: "https://example.test/live.m3u8",
    quality: null,
    label: null,
    priority: 0,
    health: { checks: 0, ok: 0, lastOkAt: null },
  };
}

describe("agendaPlaySource", () => {
  it("elige la primera fuente reproducible aunque el orden ponga HLS directo primero", () => {
    const pick = agendaPlaySource([directHls("h"), ace("ok")]);
    assert.equal(pick?.id, "ok");
  });

  it("devuelve undefined si solo hay HLS directo", () => {
    assert.equal(agendaPlaySource([directHls("only")]), undefined);
  });
});