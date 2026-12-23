import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  firstSegmentUrl,
  hasTsSyncByte,
  maskSecrets,
  parseArgs,
  pickTargets,
} from "./smoke-live.mjs";

const syntheticAce = () => `${"a".repeat(39)}b`;

describe("smoke-live helpers", () => {
  it("parseArgs aplica defaults y flags", () => {
    const prevUrl = process.env.BOOTLYGA_URL;
    const prevToken = process.env.BOOTLYGA_TOKEN;
    delete process.env.BOOTLYGA_URL;
    delete process.env.BOOTLYGA_TOKEN;
    try {
      const args = parseArgs([
        "node",
        "smoke-live.mjs",
        "--base-url",
        "https://ejemplo.test/",
        "--token",
        "secreto",
        "--limit",
        "2",
        "--channels",
        "DAZN,F1",
        "--min-ok",
        "2",
        "--timeout-ms",
        "5000",
        "--attempts",
        "3",
      ]);
      assert.equal(args.baseUrl, "https://ejemplo.test");
      assert.equal(args.token, "secreto");
      assert.equal(args.limit, 2);
      assert.deepEqual(args.channels, ["DAZN", "F1"]);
      assert.equal(args.minOk, 2);
      assert.equal(args.timeoutMs, 5000);
      assert.equal(args.attempts, 3);
    } finally {
      if (prevUrl !== undefined) process.env.BOOTLYGA_URL = prevUrl;
      if (prevToken !== undefined) process.env.BOOTLYGA_TOKEN = prevToken;
    }
  });

  it("maskSecrets enmascara aceId y token", () => {
    const ace = syntheticAce();
    const raw = `POST body aceId=${ace} token=abc123 Authorization: Bearer xyz`;
    const masked = maskSecrets(raw);
    assert.ok(!masked.includes(ace));
    assert.ok(masked.includes("<aceId>"));
    assert.ok(masked.includes("token=<masked>"));
    assert.ok(masked.includes("Bearer <masked>"));
  });

  it("pickTargets prioriza canales filtrados y limita", () => {
    const ace = syntheticAce();
    const ace2 = `${"b".repeat(39)}c`;
    const catalog = {
      channels: [
        { id: "c1", name: "Otros" },
        { id: "c2", name: "DAZN Liga" },
        { id: "c3", name: "F1 TV" },
      ],
      sources: [
        { id: "s1", channelId: "c1", acestreamId: ace, label: "A", priority: 0 },
        { id: "s2", channelId: "c2", acestreamId: ace2, label: "B", priority: 0 },
        { id: "s3", channelId: "c3", acestreamId: ace, label: "C", priority: 0 },
      ],
    };
    const picked = pickTargets(catalog, { limit: 2, channelFilters: ["dazn"] });
    assert.equal(picked.length, 2);
    assert.equal(picked[0].channel.name, "DAZN Liga");
  });

  it("firstSegmentUrl resuelve rutas relativas", () => {
    const playlist = `#EXTM3U
#EXT-X-VERSION:3
segment/000.ts
`;
    const url = firstSegmentUrl(playlist, "https://host.test/v1/hls/sid/index.m3u8");
    assert.equal(url, "https://host.test/v1/hls/sid/segment/000.ts");
  });

  it("hasTsSyncByte detecta cabecera MPEG-TS", () => {
    assert.equal(hasTsSyncByte(new Uint8Array([0x47, 0x00])), true);
    assert.equal(hasTsSyncByte(new Uint8Array([0x00])), false);
    assert.equal(hasTsSyncByte(new Uint8Array()), false);
  });
});