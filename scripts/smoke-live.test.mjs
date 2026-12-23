import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  describeStatLine,
  firstSegmentUrl,
  hasTsSyncByte,
  maskSecrets,
  parseArgs,
  pickTargets,
  teardownSmokePlayback,
  validatePublicSession,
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

  it("maskSecrets enmascara aceId, cookie HLS y token", () => {
    const ace = syntheticAce();
    const raw = `cookie bootlyga_hls=valor POST aceId=${ace} token=abc123 Bearer xyz`;
    const masked = maskSecrets(raw);
    assert.ok(!masked.includes(ace));
    assert.ok(!masked.includes("bootlyga_hls=valor"));
    assert.ok(masked.includes("<aceId>"));
    assert.ok(masked.includes("bootlyga_hls=<masked>"));
    assert.ok(masked.includes("token=<masked>"));
    assert.ok(masked.includes("Bearer <masked>"));
  });

  it("validatePublicSession exige manifestUrl del contrato sessions.ts", () => {
    const sid = "11111111-1111-4111-8111-111111111111";
    const ok = validatePublicSession({
      sessionId: sid,
      playbackId: "22222222-2222-4222-8222-222222222222",
      manifestUrl: `/v1/hls/${sid}/index.m3u8`,
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.manifestPath, `/v1/hls/${sid}/index.m3u8`);

    const bad = validatePublicSession({
      sessionId: sid,
      playbackId: "22222222-2222-4222-8222-222222222222",
      manifestUrl: "/v1/hls/otro/index.m3u8",
    });
    assert.equal(bad.ok, false);
  });

  it("describeStatLine combina statError y telemetría anidada", () => {
    const line = describeStatLine({
      statError: null,
      stat: { status: "dl", peers: 2, progress: 50, speedDown: 120 },
    });
    assert.ok(line.includes("status=dl"));
    assert.ok(line.includes("peers=2"));
    assert.ok(line.includes("progress=50"));
    assert.ok(line.includes("speedDown=120"));

    const errLine = describeStatLine({ statError: "timeout", stat: null });
    assert.equal(errLine, "timeout");
  });

  it("teardown tras 201 con cookie inválida libera viewer y hls/auth", async () => {
    const calls = [];
    const fakeFetch = async (url, init) => {
      calls.push({ url: String(url), method: init?.method ?? "GET" });
      return { status: 200, ok: true };
    };
    const sid = "11111111-1111-4111-8111-111111111111";
    const pid = "22222222-2222-4222-8222-222222222222";
    await teardownSmokePlayback(
      {
        baseUrl: "http://127.0.0.1:8080",
        token: "clave",
        sessionId: sid,
        playbackId: pid,
        hlsCookie: "",
        timeoutMs: 1000,
      },
      fakeFetch,
    );
    const delViewer = calls.find(
      (c) => c.method === "DELETE" && c.url.includes(`/viewers/${pid}`),
    );
    const delHls = calls.find((c) => c.method === "DELETE" && c.url.endsWith("/v1/hls/auth"));
    assert.ok(delViewer, "DELETE viewer");
    assert.ok(delHls, "DELETE /v1/hls/auth");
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