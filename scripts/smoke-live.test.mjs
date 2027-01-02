import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import http from "node:http";
import { describe, it } from "node:test";
import { promisify } from "node:util";

import {
  checkResidualSession,
  describeStatLine,
  firstSegmentUrl,
  formatJsonReport,
  formatResultsTable,
  hasTsSyncByte,
  hasValidTsSync,
  MAX_REPEAT,
  maskSecrets,
  parseArgs,
  parseRepeat,
  pickTargets,
  reportSourceHealth,
  teardownSmokePlayback,
  validatePublicSession,
} from "./smoke-live.mjs";

const execFileAsync = promisify(execFile);
const syntheticAce = () => `${"a".repeat(39)}b`;

describe("smoke-live helpers", () => {
  it("parseArgs aplica defaults y flags", () => {
    const prevUrl = process.env.BOOTLEAGUE_URL;
    const prevToken = process.env.BOOTLEAGUE_TOKEN;
    delete process.env.BOOTLEAGUE_URL;
    delete process.env.BOOTLEAGUE_TOKEN;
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
        "Arena,F1",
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
      assert.deepEqual(args.channels, ["Arena", "F1"]);
      assert.equal(args.minOk, 2);
      assert.equal(args.timeoutMs, 5000);
      assert.equal(args.attempts, 3);
      assert.equal(args.repeat, 1);
      assert.equal(args.reportHealth, false);
      assert.equal(args.allSources, false);
      assert.equal(args.json, false);

      const withFlags = parseArgs([
        "node",
        "smoke-live.mjs",
        "--report-health",
        "--all-sources",
        "--json",
      ]);
      assert.equal(withFlags.reportHealth, true);
      assert.equal(withFlags.allSources, true);
      assert.equal(withFlags.json, true);
    } finally {
      if (prevUrl !== undefined) process.env.BOOTLEAGUE_URL = prevUrl;
      if (prevToken !== undefined) process.env.BOOTLEAGUE_TOKEN = prevToken;
    }
  });

  it("maskSecrets enmascara aceId, cookie HLS y token", () => {
    const ace = syntheticAce();
    const raw = `cookie bootleague_hls=valor POST aceId=${ace} token=abc123 Bearer xyz`;
    const masked = maskSecrets(raw);
    assert.ok(!masked.includes(ace));
    assert.ok(!masked.includes("bootleague_hls=valor"));
    assert.ok(masked.includes("<aceId>"));
    assert.ok(masked.includes("bootleague_hls=<masked>"));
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
        { id: "c2", name: "Arena Liga" },
        { id: "c3", name: "F1 TV" },
      ],
      sources: [
        { id: "s1", channelId: "c1", acestreamId: ace, label: "A", priority: 0 },
        { id: "s2", channelId: "c2", acestreamId: ace2, label: "B", priority: 0 },
        { id: "s3", channelId: "c3", acestreamId: ace, label: "C", priority: 0 },
      ],
    };
    const picked = pickTargets(catalog, { limit: 2, channelFilters: ["arena"] });
    assert.equal(picked.length, 2);
    assert.equal(picked[0].channel.name, "Arena Liga");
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

  it("pickTargets con allSources incluye todas las fuentes ordenadas por priority ASC e id ASC hasta limit", () => {
    const ace = syntheticAce();
    const catalog = {
      channels: [
        { id: "c1", name: "Canal Uno" },
        { id: "c2", name: "Canal Dos" },
      ],
      sources: [
        { id: "s1-b", channelId: "c1", acestreamId: ace, label: "B", priority: 1 },
        { id: "s1-a", channelId: "c1", acestreamId: ace, label: "A", priority: 0 },
        { id: "s1-c", channelId: "c1", acestreamId: ace, label: "C", priority: 1 },
        { id: "s2-a", channelId: "c2", acestreamId: ace, label: "D", priority: 0 },
      ],
    };
    const picked = pickTargets(catalog, { limit: 3, channelFilters: null, allSources: true });
    assert.deepEqual(
      picked.map((t) => t.source.id),
      ["s1-a", "s1-b", "s1-c"],
    );
  });

  it("reportSourceHealth envía POST con Bearer, ok booleano y at ISO, y maneja errores sin lanzar", async () => {
    const calls = [];
    const okFetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return { status: 200, ok: true, text: async () => "{}" };
    };
    const at = "2026-12-23T15:00:00.000Z";
    const okRes = await reportSourceHealth(
      { baseUrl: "https://ejemplo.test", token: "clave-test", sourceId: "src-1", ok: true, at },
      okFetch,
    );
    assert.deepEqual(okRes, { ok: true, status: "200", error: null });
    assert.equal(calls[0].url, "https://ejemplo.test/v1/sources/src-1/health");
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.headers.authorization, "Bearer clave-test");
    assert.deepEqual(JSON.parse(calls[0].init.body), { ok: true, at });

    const ace = syntheticAce();
    const failFetch = async () => ({
      status: 500,
      ok: false,
      text: async () => `fallo Bearer secret-token ${ace}`,
    });
    const failRes = await reportSourceHealth(
      { baseUrl: "https://ejemplo.test", token: "clave-test", sourceId: "src-2", ok: false, at },
      failFetch,
    );
    assert.equal(failRes.ok, false);
    assert.equal(failRes.status, "http_500");
    assert.ok(!failRes.error.includes(ace));
    assert.ok(!failRes.error.includes("secret-token"));

    const netRes = await reportSourceHealth(
      { baseUrl: "https://ejemplo.test", token: "clave-test", sourceId: "src-3", ok: false, at },
      async () => {
        throw new Error(`timeout Bearer secret-net ${ace}`);
      },
    );
    assert.equal(netRes.ok, false);
    assert.equal(netRes.status, "error");
    assert.ok(!netRes.error.includes(ace));
    assert.ok(!netRes.error.includes("secret-net"));
  });

  it("formatJsonReport enmascara secretos y devuelve JSON válido", () => {
    const ace = syntheticAce();
    const raw = formatJsonReport({
      health: { status: "ok" },
      targets: [
        {
          channel: "Canal",
          sourceId: "s1",
          label: "A",
          ok: false,
          manifestStatus: 503,
          reason: `Bearer mi-token token=abc bootleague_hls=val ${ace}`,
          ms: 100,
          statLine: "status=prebuffering peers=0 progress=0 speedDown=0",
          seg: "-",
          del: "200/hls:200",
          healthReportStatus: "200",
        },
      ],
      okCount: 0,
      minOk: 1,
      deleteFailures: 0,
      reportFailures: 0,
    });
    const parsed = JSON.parse(raw);
    assert.ok(!raw.includes(ace));
    assert.ok(!raw.includes("mi-token"));
    assert.ok(!raw.includes("token=abc"));
    assert.ok(!raw.includes("bootleague_hls=val"));
    assert.equal(parsed.targets[0].del, "200/hls:200");
    assert.equal(parsed.targets[0].healthReportStatus, "200");
  });

  it("formatResultsTable no trunca reason, statErr ni del", () => {
    const table = formatResultsTable([
      {
        canal: "Canal Prueba",
        label: "Origen",
        resultado: "OK",
        manifest: 200,
        reason: "manifest_not_ready_upstream",
        ms: 123,
        statError: "status=prebuffering peers=0 progress=0 speedDown=0",
        seg: "200/188/0x47",
        del: "200/hls:200",
      },
    ]);
    assert.ok(table.includes("manifest_not_ready_upstream"));
    assert.ok(table.includes("status=prebuffering peers=0 progress=0 speedDown=0"));
    assert.ok(table.includes("200/hls:200"));
  });

  it("CLI respeta --report-health (off/on), --json y no aborta teardown si el reporte falla", async () => {
    const ace = syntheticAce();
    const sid = "11111111-1111-4111-8111-111111111111";
    const pid = "22222222-2222-4222-8222-222222222222";
    const healthCalls = [];
    const deleteCalls = [];
    let healthStatus = 500;

    const server = http.createServer(async (req, res) => {
      const url = req.url ?? "/";
      if (url === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ status: "ok", engine: { version: "mock" } }));
        return;
      }
      if (url === "/v1/catalog") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          channels: [{ id: "c1", name: "Canal Uno" }],
          sources: [
            { id: "s1", channelId: "c1", acestreamId: ace, label: "P1", priority: 0 },
            { id: "s2", channelId: "c1", acestreamId: ace, label: "P2", priority: 1 },
          ],
        }));
        return;
      }
      if (url === "/v1/sessions" && req.method === "POST") {
        res.writeHead(201, {
          "content-type": "application/json",
          "set-cookie": "bootleague_hls=abc; HttpOnly; Path=/v1/hls",
        });
        res.end(JSON.stringify({
          sessionId: sid,
          playbackId: pid,
          manifestUrl: `/v1/hls/${sid}/index.m3u8`,
        }));
        return;
      }
      if (url === `/v1/hls/${sid}/index.m3u8`) {
        res.writeHead(200, { "content-type": "application/vnd.apple.mpegurl" });
        res.end("#EXTM3U\n#EXT-X-VERSION:3\nseg0.ts\n");
        return;
      }
      if (url === `/v1/hls/${sid}/seg0.ts`) {
        res.writeHead(200, { "content-type": "video/mp2t" });
        res.end(Buffer.from([0x47, 0x00, 0x01, 0x02]));
        return;
      }
      if (url === `/v1/sessions/${sid}/stat`) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ stat: { status: "prebuffering", peers: 1, progress: 10, speedDown: 50 } }));
        return;
      }
      if (url === "/v1/stats" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ activeSessions: 0, sessions: [] }));
        return;
      }
      if (req.method === "DELETE" && url.includes(`/viewers/${pid}`)) {
        deleteCalls.push(url);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === "DELETE" && url === "/v1/hls/auth") {
        deleteCalls.push(url);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === "POST" && url.endsWith("/health")) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        healthCalls.push({
          url,
          auth: req.headers.authorization,
          body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
        });
        res.writeHead(healthStatus, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "boom" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      const noReport = await execFileAsync(process.execPath, [
        "scripts/smoke-live.mjs",
        "--base-url",
        baseUrl,
        "--token",
        "tok-demo",
        "--limit",
        "1",
        "--json",
      ]);
      const parsedNoReport = JSON.parse(noReport.stdout);
      assert.equal(healthCalls.length, 0);
      assert.equal(parsedNoReport.okCount, 1);
      assert.equal(parsedNoReport.deleteFailures, 0);
      assert.equal(parsedNoReport.reportFailures, 0);
      assert.equal(parsedNoReport.targets[0].del, "200/hls:200");
      assert.ok(!noReport.stdout.includes(ace));
      assert.ok(!noReport.stdout.includes("tok-demo"));

      deleteCalls.length = 0;
      healthStatus = 500;
      const withFailReport = await execFileAsync(process.execPath, [
        "scripts/smoke-live.mjs",
        "--base-url",
        baseUrl,
        "--token",
        "tok-demo",
        "--limit",
        "2",
        "--all-sources",
        "--report-health",
        "--json",
      ]);
      const parsedWithFail = JSON.parse(withFailReport.stdout);
      assert.equal(parsedWithFail.targets.length, 2);
      assert.equal(healthCalls.length, 2);
      assert.equal(healthCalls[0].url, "/v1/sources/s1/health");
      assert.equal(healthCalls[1].url, "/v1/sources/s2/health");
      assert.equal(healthCalls[0].auth, "Bearer tok-demo");
      assert.equal(healthCalls[0].body.ok, true);
      assert.ok(!Number.isNaN(Date.parse(healthCalls[0].body.at)));
      assert.equal(parsedWithFail.deleteFailures, 0);
      assert.equal(parsedWithFail.reportFailures, 2);
      assert.equal(deleteCalls.length, 4);
      assert.equal(parsedWithFail.targets[0].healthReportStatus, "http_500");
    } finally {
      server.close();
    }
  });

  it("parseRepeat valida enteros positivos estrictos y límite superior", () => {
    assert.equal(parseRepeat("1"), 1);
    assert.equal(parseRepeat("3"), 3);
    assert.equal(parseRepeat(String(MAX_REPEAT)), MAX_REPEAT);

    for (const invalid of ["", "0", "-1", "1.5", "2.0", "abc", "2abc", " 2", String(MAX_REPEAT + 1)]) {
      assert.throws(() => parseRepeat(invalid), /repeat/);
    }
    assert.throws(() => parseArgs(["node", "smoke-live.mjs", "--repeat"]), /Falta valor/);
    assert.equal(parseArgs(["node", "smoke-live.mjs", "--repeat", "4"]).repeat, 4);
  });

  it("hasValidTsSync verifica 0x47 al inicio y en fronteras de 188 bytes", () => {
    assert.equal(hasValidTsSync(new Uint8Array([0x47, 0x01, 0x02])), true);
    assert.equal(hasValidTsSync(new Uint8Array([0x00, 0x01, 0x02])), false);

    const twoValid = new Uint8Array(188 * 2);
    twoValid[0] = 0x47;
    twoValid[188] = 0x47;
    assert.equal(hasValidTsSync(twoValid), true);

    const badSecond = new Uint8Array(188 * 2);
    badSecond[0] = 0x47;
    badSecond[188] = 0x00;
    assert.equal(hasValidTsSync(badSecond), false);

    const badThird = new Uint8Array(188 * 3);
    badThird[0] = 0x47;
    badThird[188] = 0x47;
    badThird[376] = 0x11;
    assert.equal(hasValidTsSync(badThird), false);
  });

  it("checkResidualSession falla en cerrado ante 404, errores de red, JSON inválido o viewers ausente/inválido", async () => {
    const sid = "11111111-1111-4111-8111-111111111111";
    const mkFetch = (status, body) => async () => ({
      status,
      ok: status >= 200 && status < 300,
      json: async () => body,
    });

    const absent = await checkResidualSession(
      { baseUrl: "http://127.0.0.1:8080", token: "t", sessionId: sid, timeoutMs: 1000 },
      mkFetch(200, { sessions: [] }),
    );
    assert.equal(absent.ok, true);
    assert.equal(absent.status, "absent");

    const grace = await checkResidualSession(
      { baseUrl: "http://127.0.0.1:8080", token: "t", sessionId: sid, timeoutMs: 1000 },
      mkFetch(200, { sessions: [{ sessionId: sid, viewers: 0 }] }),
    );
    assert.equal(grace.ok, true);
    assert.equal(grace.status, "grace_0_viewers");

    const leaked = await checkResidualSession(
      { baseUrl: "http://127.0.0.1:8080", token: "t", sessionId: sid, timeoutMs: 1000 },
      mkFetch(200, { sessions: [{ sessionId: sid, viewers: 1 }] }),
    );
    assert.equal(leaked.ok, false);
    assert.equal(leaked.status, "residual_viewers");
    assert.equal(leaked.residualViewers, 1);

    const notFound = await checkResidualSession(
      { baseUrl: "http://127.0.0.1:8080", token: "t", sessionId: sid, timeoutMs: 1000 },
      mkFetch(404, {}),
    );
    assert.equal(notFound.ok, false);
    assert.equal(notFound.status, "unavailable");

    const netErr = await checkResidualSession(
      { baseUrl: "http://127.0.0.1:8080", token: "t", sessionId: sid, timeoutMs: 1000 },
      async () => {
        throw new Error("network down");
      },
    );
    assert.equal(netErr.ok, false);
    assert.equal(netErr.status, "unavailable");

    const badJson = await checkResidualSession(
      { baseUrl: "http://127.0.0.1:8080", token: "t", sessionId: sid, timeoutMs: 1000 },
      async () => ({
        status: 200,
        ok: true,
        json: async () => {
          throw new SyntaxError("bad json");
        },
      }),
    );
    assert.equal(badJson.ok, false);
    assert.equal(badJson.status, "invalid_stats");

    const missingSessions = await checkResidualSession(
      { baseUrl: "http://127.0.0.1:8080", token: "t", sessionId: sid, timeoutMs: 1000 },
      mkFetch(200, { activeSessions: 0 }),
    );
    assert.equal(missingSessions.ok, false);
    assert.equal(missingSessions.status, "invalid_stats");

    for (const badViewers of [undefined, null, "0", -1, Number.NaN]) {
      const invalid = await checkResidualSession(
        { baseUrl: "http://127.0.0.1:8080", token: "t", sessionId: sid, timeoutMs: 1000 },
        mkFetch(200, { sessions: [{ sessionId: sid, viewers: badViewers }] }),
      );
      assert.equal(invalid.ok, false);
      assert.equal(invalid.status, "invalid_stats");
    }
  });

  it("CLI --repeat ejecuta ciclos estrictamente secuenciales, libera en cada ciclo y falla con fase exacta ante errores", async () => {
    const ace = syntheticAce();
    const events = [];
    let openCount = 0;
    let activeViewers = 0;
    let maxActiveViewers = 0;
    let scenario = "ok";

    const server = http.createServer((req, res) => {
      const url = req.url ?? "/";
      if (url === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ status: "ok", engine: { version: "mock" } }));
        return;
      }
      if (url === "/v1/catalog") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          channels: [{ id: "c1", name: "Canal Repeat" }],
          sources: [{ id: "s1", channelId: "c1", acestreamId: ace, label: "P1", priority: 0 }],
        }));
        return;
      }
      if (url === "/v1/sessions" && req.method === "POST") {
        openCount += 1;
        const n = openCount;
        events.push(`open:${n}`);
        if (scenario === "fail_open" && n === 2) {
          res.writeHead(503, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "open failed" }));
          return;
        }
        activeViewers += 1;
        maxActiveViewers = Math.max(maxActiveViewers, activeViewers);
        const sid = `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;
        const pid = `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;
        res.writeHead(201, {
          "content-type": "application/json",
          "set-cookie": `bootleague_hls=tok${n}; HttpOnly; Path=/v1/hls`,
        });
        res.end(JSON.stringify({ sessionId: sid, playbackId: pid, manifestUrl: `/v1/hls/${sid}/index.m3u8` }));
        return;
      }
      if (url === "/v1/stats" && req.method === "GET") {
        if (scenario === "fail_stats" && openCount === 2) {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "stats unavailable" }));
          return;
        }
        const leakViewers = scenario === "fail_cleanup" && openCount === 2 ? 1 : 0;
        const sessions = openCount > 0 && leakViewers > 0
          ? [{ sessionId: `11111111-1111-4111-8111-${String(openCount).padStart(12, "0")}`, viewers: leakViewers }]
          : (scenario === "grace_then_stop" && !events.includes(`forceStop:${openCount}`) && openCount > 0
              ? [{ sessionId: `11111111-1111-4111-8111-${String(openCount).padStart(12, "0")}`, viewers: 0 }]
              : []);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ activeSessions: sessions.length, sessions }));
        return;
      }
      if (req.method === "DELETE" && /^\/v1\/sessions\/[^/]+$/.test(url)) {
        events.push(`forceStop:${openCount}`);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (/^\/v1\/hls\/[^/]+\/index\.m3u8$/.test(url)) {
        events.push(`manifest:${openCount}`);
        if (scenario === "fail_manifest" && openCount === 2) {
          res.writeHead(200, { "content-type": "text/plain" });
          res.end("not a playlist");
          return;
        }
        res.writeHead(200, { "content-type": "application/vnd.apple.mpegurl" });
        res.end("#EXTM3U\n#EXT-X-VERSION:3\nseg0.ts\n");
        return;
      }
      if (/^\/v1\/hls\/[^/]+\/seg0\.ts$/.test(url)) {
        events.push(`segment:${openCount}`);
        const buf = Buffer.alloc(188 * 2);
        buf[0] = 0x47;
        buf[188] = scenario === "fail_segment" && openCount === 2 ? 0x00 : 0x47;
        res.writeHead(200, { "content-type": "video/mp2t" });
        res.end(buf);
        return;
      }
      if (/^\/v1\/sessions\/[^/]+\/stat$/.test(url)) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ stat: { status: "dl", peers: 3, progress: 100, speedDown: 400 } }));
        return;
      }
      if (req.method === "DELETE" && url.includes("/viewers/")) {
        events.push(`stop:${openCount}`);
        if (scenario === "fail_stop" && openCount === 2) {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "stop failed" }));
          return;
        }
        activeViewers = Math.max(0, activeViewers - 1);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === "DELETE" && url === "/v1/hls/auth") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    async function runRepeat(mode) {
      scenario = mode;
      events.length = 0;
      openCount = 0;
      activeViewers = 0;
      maxActiveViewers = 0;
      try {
        const { stdout } = await execFileAsync(process.execPath, [
          "scripts/smoke-live.mjs",
          "--base-url",
          baseUrl,
          "--token",
          "tok-repeat",
          "--limit",
          "1",
          "--repeat",
          "3",
          "--attempts",
          "1",
          "--json",
        ]);
        return { code: 0, report: JSON.parse(stdout) };
      } catch (err) {
        return { code: err.code ?? 1, report: JSON.parse(err.stdout) };
      }
    }

    try {
      const okRun = await runRepeat("ok");
      assert.equal(okRun.code, 0);
      assert.equal(okRun.report.cyclesRequested, 3);
      assert.equal(okRun.report.cyclesCompleted, 3);
      assert.equal(okRun.report.cyclesFailed, 0);
      assert.equal(maxActiveViewers, 1);
      assert.equal(activeViewers, 0);
      assert.deepEqual(events, [
        "open:1", "manifest:1", "segment:1", "stop:1",
        "open:2", "manifest:2", "segment:2", "stop:2",
        "open:3", "manifest:3", "segment:3", "stop:3",
      ]);

      const graceRun = await runRepeat("grace_then_stop");
      assert.equal(graceRun.code, 0);
      assert.deepEqual(events, [
        "open:1", "manifest:1", "segment:1", "stop:1", "forceStop:1",
        "open:2", "manifest:2", "segment:2", "stop:2", "forceStop:2",
        "open:3", "manifest:3", "segment:3", "stop:3", "forceStop:3",
      ]);

      for (const [mode, expectedPhase] of [
        ["fail_open", "open"],
        ["fail_manifest", "manifest"],
        ["fail_segment", "segment"],
        ["fail_stop", "stop"],
        ["fail_cleanup", "cleanup"],
        ["fail_stats", "cleanup"],
      ]) {
        const failedRun = await runRepeat(mode);
        assert.notEqual(failedRun.code, 0, `${mode} debe devolver código distinto de cero`);
        assert.equal(failedRun.report.cyclesRequested, 3);
        assert.equal(failedRun.report.cyclesCompleted, 2);
        assert.equal(failedRun.report.cyclesFailed, 1);
        assert.equal(failedRun.report.cycles[1].ok, false);
        assert.equal(failedRun.report.cycles[1].failedPhase, expectedPhase);
        if (mode !== "fail_open") {
          assert.ok(events.includes("stop:2"), `${mode} debe ejecutar DELETE viewer en ciclo 2`);
        }
      }
    } finally {
      server.close();
    }
  });
});