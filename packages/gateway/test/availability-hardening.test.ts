import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createAuthStore } from "../src/authStore.ts";
import { manualClock } from "../src/clock.ts";
import {
  DEFAULT_HTTP_HEADERS_TIMEOUT_MS,
  DEFAULT_HTTP_REQUEST_TIMEOUT_MS,
  loadConfig,
} from "../src/config.ts";
import type { Engine, EngineResponse, PlaybackHandle } from "../src/engine.ts";
import { createApp, type AppDeps } from "../src/server.ts";

const TOKEN = "test-bootleague-token-pr111-123456";
const ACE_ID = "a".repeat(40);
const MANIFEST = [
  "#EXTM3U",
  "#EXT-X-VERSION:3",
  "#EXT-X-TARGETDURATION:4",
  "#EXTINF:4.0,",
  "seg0.ts",
].join("\n");

type PendingFetch = {
  path: string;
  signal?: AbortSignal;
  resolve: (res: EngineResponse) => void;
  reject: (err: unknown) => void;
};

function createControlledEngine(opts: {
  ignoreAbortInFetch?: boolean;
  failMedia?: boolean;
  holdMediaUntilReleased?: boolean;
} = {}) {
  const pendingFetches: PendingFetch[] = [];
  const openStreams: Array<{ close: () => void; error: (e: unknown) => void }> = [];
  let openedCount = 0;

  const engine: Engine = {
    async open(aceId: string): Promise<PlaybackHandle> {
      openedCount += 1;
      return {
        aceId,
        infohash: aceId,
        playbackPath: `/ace/m/${aceId}/index.m3u8`,
        commandPath: `/ace/cmd/${aceId}`,
        statPath: null,
      };
    },
    async stop() {},
    async stat() {
      return { ok: false, reason: "no_stat_url" };
    },
    async probe() {
      return { ok: true, version: "3.2.11-test" };
    },
    fetch(fetchPath, fetchOpts) {
      if (fetchPath.endsWith("index.m3u8")) {
        return Promise.resolve({
          status: 200,
          contentType: "application/vnd.apple.mpegurl",
          contentLength: null,
          contentRange: null,
          acceptRanges: null,
          text: async () => MANIFEST,
          stream: null,
        });
      }
      if (opts.failMedia) {
        return Promise.reject(new Error("boom upstream"));
      }
      if (opts.ignoreAbortInFetch) {
        return new Promise<EngineResponse>((resolve, reject) => {
          pendingFetches.push({ path: fetchPath, signal: fetchOpts.signal, resolve, reject });
        });
      }
      if (opts.holdMediaUntilReleased) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([0x47, 0x40, 0x00, 0x10]));
            openStreams.push({
              close: () => {
                try {
                  controller.close();
                } catch {
                  // already closed
                }
              },
              error: (err) => {
                try {
                  controller.error(err);
                } catch {
                  // already closed
                }
              },
            });
          },
        });
        return Promise.resolve({
          status: 200,
          contentType: "video/mp2t",
          contentLength: null,
          contentRange: null,
          acceptRanges: null,
          text: async () => "",
          stream,
        });
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([0x47, 0x40, 0x00, 0x10]));
          controller.close();
        },
      });
      return Promise.resolve({
        status: 200,
        contentType: "video/mp2t",
        contentLength: "4",
        contentRange: null,
        acceptRanges: "bytes",
        text: async () => "",
        stream,
      });
    },
  };

  return {
    engine,
    pendingFetches,
    openStreams,
    get openedCount() {
      return openedCount;
    },
    releaseAllStreams() {
      for (const s of openStreams.splice(0)) s.close();
    },
  };
}

async function createTestStack(opts: {
  maxViewers?: number;
  maxHlsStreamsPerDevice?: number;
  maxHlsStreamsGlobal?: number;
  maxDevicesPerAccount?: number;
  httpHeadersTimeoutMs?: number;
  httpRequestTimeoutMs?: number;
  bodyReadTimeoutMs?: number;
  engine?: Engine;
} = {}) {
  const clock = manualClock(Date.parse("2026-12-29T19:00:00.000Z"));
  const dir = await mkdtemp(path.join(tmpdir(), "bootleague-pr111-"));
  const catalogPath = path.join(dir, "catalog.json");
  const authDbPath = path.join(dir, "auth.db");
  const authStore = createAuthStore({ dbPath: authDbPath, clock });
  const controlled = opts.engine ? null : createControlledEngine({ holdMediaUntilReleased: true });
  const config = loadConfig({
    BOOTLEAGUE_TOKEN: TOKEN,
    ACE_BASE: "http://127.0.0.1:6878",
    CATALOG_PATH: catalogPath,
    BOOTLEAGUE_AUTH_DB: authDbPath,
    BOOTLEAGUE_SECURE_COOKIE: "false",
    MAX_P2P_SESSIONS: "5",
    MAX_VIEWERS_PER_SESSION: String(opts.maxViewers ?? 20),
    MAX_HLS_STREAMS_PER_DEVICE: String(opts.maxHlsStreamsPerDevice ?? 8),
    MAX_HLS_STREAMS_GLOBAL: String(opts.maxHlsStreamsGlobal ?? 50),
    MAX_DEVICES_PER_ACCOUNT: String(opts.maxDevicesPerAccount ?? 25),
    MAX_SESSIONS_PER_DEVICE: "2",
    MAX_SESSIONS_PER_ACCOUNT: "3",
    PUBLIC_API_RATE_LIMIT: "10000",
    PUBLIC_HLS_RATE_LIMIT: "10000",
    SESSION_OPEN_RATE_LIMIT: "1000",
    SESSION_VIEWER_GRACE_MS: "0",
    NODE_ENV: "test",
  }, clock);

  const deps: AppDeps = {
    authStore,
    enablePublicListener: true,
    healthReportThrottleMs: 0,
    engine: opts.engine ?? controlled!.engine,
    httpHeadersTimeoutMs: opts.httpHeadersTimeoutMs,
    httpRequestTimeoutMs: opts.httpRequestTimeoutMs,
    bodyReadTimeoutMs: opts.bodyReadTimeoutMs,
  };
  const app = createApp(config, deps);
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  await new Promise<void>((resolve) => app.publicServer!.listen(0, "127.0.0.1", resolve));
  const adminPort = (app.address() as AddressInfo).port;
  const publicPort = (app.publicServer!.address() as AddressInfo).port;
  const adminBase = `http://127.0.0.1:${adminPort}`;
  const publicBase = `http://127.0.0.1:${publicPort}`;

  const seedChannel = await fetch(`${adminBase}/v1/channels`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      name: "Canal Prueba PR111",
      group: "Deportes",
      aceId: ACE_ID,
    }),
  });
  assert.equal(seedChannel.status, 201, `seedChannel failed: ${await seedChannel.clone().text()}`);

  const nowMs = clock.now();
  const nowIso = new Date(nowMs).toISOString();
  const expiresIso = new Date(nowMs + 72 * 3_600_000).toISOString();

  function createAccount(name: string) {
    return authStore.createAccount(name, nowIso);
  }

  async function createReader(name: string, accountId: string): Promise<{ deviceId: string; token: string }> {
    const invite = authStore.createInvite(accountId, nowIso, expiresIso);
    assert.equal(invite.ok, true, `createInvite failed for ${name}`);
    if (!invite.ok) throw new Error("createInvite failed");
    const redeemed = authStore.redeemInvite(
      invite.token,
      name,
      nowMs,
      config.maxDevicesPerAccount,
    );
    assert.equal(redeemed.ok, true, `redeemInvite failed for ${name}`);
    if (!redeemed.ok) throw new Error("redeemInvite failed");
    return { deviceId: redeemed.deviceId, token: redeemed.token };
  }

  async function openSessionAndManifest(readerToken: string): Promise<{ sessionId: string; mediaUrl: string }> {
    const openRes = await fetch(`${publicBase}/v1/sessions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${readerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ aceId: ACE_ID }),
    });
    assert.equal(openRes.status, 201, `openSession failed: ${await openRes.clone().text()}`);
    const opened = (await openRes.json()) as { sessionId: string };
    const manifestRes = await fetch(`${publicBase}/v1/hls/${opened.sessionId}/index.m3u8`, {
      headers: { authorization: `Bearer ${readerToken}` },
    });
    assert.equal(manifestRes.status, 200, `manifest failed: ${await manifestRes.clone().text()}`);
    const m3u8 = await manifestRes.text();
    const segLine = m3u8.split("\n").find((line) => line.startsWith("/v1/hls/"));
    assert.ok(segLine, `Segment line missing in manifest:\n${m3u8}`);
    return { sessionId: opened.sessionId, mediaUrl: `${publicBase}${segLine}` };
  }

  return {
    app,
    authStore,
    controlled,
    adminPort,
    publicPort,
    adminBase,
    publicBase,
    createAccount,
    createReader,
    openSessionAndManifest,
    async cleanup() {
      controlled?.releaseAllStreams();
      await app.shutdown();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

function sendRawTcp(port: number, payload: string, waitMs = 2_000): Promise<{
  closed: boolean;
  elapsedMs: number;
  response: string;
}> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (closed: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        closed,
        elapsedMs: Date.now() - start,
        response: Buffer.concat(chunks).toString("utf8"),
      });
    };
    const sock = net.createConnection({ host: "127.0.0.1", port }, () => {
      sock.write(payload);
    });
    const timer = setTimeout(() => {
      sock.destroy();
      finish(false);
    }, waitMs);
    sock.on("data", (c) => chunks.push(c));
    sock.once("close", () => finish(true));
    sock.once("error", (err) => {
      if (chunks.length > 0 || settled) {
        finish(true);
      } else {
        clearTimeout(timer);
        reject(err);
      }
    });
  });
}

async function waitForCount(fn: () => number, expected: number, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn() === expected) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(fn(), expected);
}

describe("PR #111: timeouts HTTP lentos y concurrencia de streams HLS", () => {
  it("valida defaults y techos de MAX_HLS_STREAMS_PER_DEVICE (8, <=20) y MAX_HLS_STREAMS_GLOBAL (50, <=100)", () => {
    const defaults = loadConfig({ BOOTLEAGUE_TOKEN: TOKEN, NODE_ENV: "test" });
    assert.equal(defaults.maxHlsStreamsPerDevice, 8);
    assert.equal(defaults.maxHlsStreamsGlobal, 50);

    for (const v of ["1", "8", "20"]) {
      assert.equal(
        loadConfig({ BOOTLEAGUE_TOKEN: TOKEN, MAX_HLS_STREAMS_PER_DEVICE: v }).maxHlsStreamsPerDevice,
        Number(v),
      );
    }
    for (const invalid of ["0", "-1", "21", "100", "1.5", "abc"]) {
      assert.throws(
        () => loadConfig({ BOOTLEAGUE_TOKEN: TOKEN, MAX_HLS_STREAMS_PER_DEVICE: invalid }),
        /Límite numérico no válido/,
      );
    }

    for (const v of ["1", "50", "100"]) {
      assert.equal(
        loadConfig({ BOOTLEAGUE_TOKEN: TOKEN, MAX_HLS_STREAMS_GLOBAL: v }).maxHlsStreamsGlobal,
        Number(v),
      );
    }
    for (const invalid of ["0", "-1", "101", "200", "1.5", "abc"]) {
      assert.throws(
        () => loadConfig({ BOOTLEAGUE_TOKEN: TOKEN, MAX_HLS_STREAMS_GLOBAL: invalid }),
        /Límite numérico no válido/,
      );
    }
  });

  it("configura headersTimeout=10s y requestTimeout=30s en admin y public sin server.setTimeout() global", async () => {
    const stack = await createTestStack();
    try {
      assert.equal(stack.app.headersTimeout, DEFAULT_HTTP_HEADERS_TIMEOUT_MS);
      assert.equal(stack.app.requestTimeout, DEFAULT_HTTP_REQUEST_TIMEOUT_MS);
      assert.equal(stack.app.timeout, 0);
      assert.ok(stack.app.publicServer);
      assert.equal(stack.app.publicServer.headersTimeout, DEFAULT_HTTP_HEADERS_TIMEOUT_MS);
      assert.equal(stack.app.publicServer.requestTimeout, DEFAULT_HTTP_REQUEST_TIMEOUT_MS);
      assert.equal(stack.app.publicServer.timeout, 0);
    } finally {
      await stack.cleanup();
    }
  });

  it("cierra conexiones con cabeceras lentas, body JSON incompleto (408) y body > 1 MB (413)", async () => {
    const stack = await createTestStack({
      httpHeadersTimeoutMs: 250,
      httpRequestTimeoutMs: 600,
      bodyReadTimeoutMs: 250,
    });
    try {
      // 1. Cabeceras lentas en listener público y admin
      const slowHeaderPublic = await sendRawTcp(
        stack.publicPort,
        "GET /health/live HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Partial: ",
        1_500,
      );
      assert.equal(slowHeaderPublic.closed, true, "Debe cerrar cabeceras lentas en public");
      assert.ok(slowHeaderPublic.elapsedMs < 1_500);

      const slowHeaderAdmin = await sendRawTcp(
        stack.adminPort,
        "GET /health/live HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Partial: ",
        1_500,
      );
      assert.equal(slowHeaderAdmin.closed, true, "Debe cerrar cabeceras lentas en admin");
      assert.ok(slowHeaderAdmin.elapsedMs < 1_500);

      // 2. Body JSON incompleto en ruta JSON -> 408 request_timeout con Connection: close
      const incompleteBody = await sendRawTcp(
        stack.adminPort,
        [
          "POST /v1/accounts HTTP/1.1",
          "Host: 127.0.0.1",
          `Authorization: Bearer ${TOKEN}`,
          "Content-Type: application/json",
          "Content-Length: 100",
          "",
          '{"name":"incompleto',
        ].join("\r\n"),
        1_500,
      );
      assert.equal(incompleteBody.closed, true, "Debe cerrar el socket tras body incompleto");
      assert.match(incompleteBody.response, /^HTTP\/1\.1 408\b/i);
      assert.match(incompleteBody.response, /"code":"request_timeout"/);
      assert.match(incompleteBody.response, /connection:\s*close/i);

      // 3. Body superior a 1 MB -> 413 con Connection: close
      const hugePayload = JSON.stringify({ name: "a".repeat(1_050_000) });
      const res413 = await fetch(`${stack.adminBase}/v1/accounts`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "content-type": "application/json",
        },
        body: hugePayload,
      });
      assert.equal(res413.status, 413);
    } finally {
      await stack.cleanup();
    }
  });

  it("limita a 8 streams simultáneos por dispositivo (429 hls_stream_limit + Retry-After) y libera slots al cerrar", async () => {
    const stack = await createTestStack({ maxHlsStreamsPerDevice: 8, maxHlsStreamsGlobal: 50 });
    try {
      const account = stack.createAccount("Familia");
      const reader = await stack.createReader("Tele", account.id);
      const { mediaUrl } = await stack.openSessionAndManifest(reader.token);

      const controllers: AbortController[] = [];
      const readersList: Array<ReadableStreamDefaultReader<Uint8Array>> = [];
      for (let i = 0; i < 8; i += 1) {
        const ac = new AbortController();
        controllers.push(ac);
        const res = await fetch(mediaUrl, {
          headers: { authorization: `Bearer ${reader.token}` },
          signal: ac.signal,
        });
        assert.equal(res.status, 200);
        // Consumir primer chunk sin cerrar para mantener el stream abierto.
        const readerStream = res.body!.getReader();
        const first = await readerStream.read();
        assert.equal(first.done, false);
        readersList.push(readerStream);
      }

      await waitForCount(() => stack.app.activeHlsStreamCount(), 8);

      // 9.º stream del mismo dispositivo -> 429 hls_stream_limit + Retry-After, sin registrar slot
      const ninth = await fetch(mediaUrl, {
        headers: { authorization: `Bearer ${reader.token}` },
      });
      assert.equal(ninth.status, 429);
      assert.equal(ninth.headers.get("retry-after"), "2");
      const ninthBody = (await ninth.json()) as { code?: string };
      assert.equal(ninthBody.code, "hls_stream_limit");
      assert.equal(stack.app.activeHlsStreamCount(), 8);

      // Liberar 1 stream y verificar que el siguiente entra
      controllers[0]!.abort();
      await readersList[0]!.cancel().catch(() => {});
      await waitForCount(() => stack.app.activeHlsStreamCount(), 7);

      const acNext = new AbortController();
      controllers.push(acNext);
      const tenth = await fetch(mediaUrl, {
        headers: { authorization: `Bearer ${reader.token}` },
        signal: acNext.signal,
      });
      assert.equal(tenth.status, 200);
      const tenthReader = tenth.body!.getReader();
      const tenthFirst = await tenthReader.read();
      assert.equal(tenthFirst.done, false);
      readersList.push(tenthReader);
      await waitForCount(() => stack.app.activeHlsStreamCount(), 8);

      for (const ac of controllers) ac.abort();
      await Promise.allSettled(readersList.map((r) => r.cancel().catch(() => {})));
      await waitForCount(() => stack.app.activeHlsStreamCount(), 0);
    } finally {
      await stack.cleanup();
    }
  });

  it("libera slots ante desconexión con upstream colgado, error upstream, revocación y shutdown", async () => {
    // Caso A: upstream ignora AbortSignal (hung fetch) -> desconexión cliente libera slot igualmente
    const hungEngine = createControlledEngine({ ignoreAbortInFetch: true });
    const stackHung = await createTestStack({ engine: hungEngine.engine });
    try {
      const account = stackHung.createAccount("Hung");
      const reader = await stackHung.createReader("Movil", account.id);
      const { mediaUrl } = await stackHung.openSessionAndManifest(reader.token);

      const ac = new AbortController();
      const pendingReq = fetch(mediaUrl, {
        headers: { authorization: `Bearer ${reader.token}` },
        signal: ac.signal,
      }).catch(() => {});
      await waitForCount(() => stackHung.app.activeHlsStreamCount(), 1);
      ac.abort();
      await pendingReq;
      await waitForCount(() => stackHung.app.activeHlsStreamCount(), 0);
    } finally {
      await stackHung.cleanup();
    }

    // Caso B: error upstream -> slot liberado
    const failEngine = createControlledEngine({ failMedia: true });
    const stackFail = await createTestStack({ engine: failEngine.engine });
    try {
      const account = stackFail.createAccount("Fail");
      const reader = await stackFail.createReader("Movil", account.id);
      const { mediaUrl } = await stackFail.openSessionAndManifest(reader.token);

      const res = await fetch(mediaUrl, {
        headers: { authorization: `Bearer ${reader.token}` },
      });
      assert.ok(res.status >= 500);
      await waitForCount(() => stackFail.app.activeHlsStreamCount(), 0);
    } finally {
      await stackFail.cleanup();
    }

    // Caso C: revocación durante HLS y shutdown con streams activos -> 0 slots residuales
    const stackRevoke = await createTestStack();
    try {
      const account = stackRevoke.createAccount("Revocar");
      const r1 = await stackRevoke.createReader("D1", account.id);
      const r2 = await stackRevoke.createReader("D2", account.id);
      const s1 = await stackRevoke.openSessionAndManifest(r1.token);
      const s2 = await stackRevoke.openSessionAndManifest(r2.token);

      const res1 = await fetch(s1.mediaUrl, { headers: { authorization: `Bearer ${r1.token}` } });
      assert.equal(res1.status, 200);
      const chunk1 = await res1.body!.getReader().read();
      assert.equal(chunk1.done, false);

      const res2 = await fetch(s2.mediaUrl, { headers: { authorization: `Bearer ${r2.token}` } });
      assert.equal(res2.status, 200);
      const chunk2 = await res2.body!.getReader().read();
      assert.equal(chunk2.done, false);

      await waitForCount(() => stackRevoke.app.activeHlsStreamCount(), 2);

      // Revocar r1 desde admin y cortar también su cliente a la vez -> finish() idempotente, baja a 1 sin afectar a r2
      const [revokeRes] = await Promise.all([
        fetch(`${stackRevoke.adminBase}/v1/devices/${r1.deviceId}`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${TOKEN}` },
        }),
        res1.body!.cancel().catch(() => {}),
      ]);
      assert.equal(revokeRes.status, 200);
      await waitForCount(() => stackRevoke.app.activeHlsStreamCount(), 1);
      // Confirmar que llamar a shutdown dos veces es idempotente y deja 0 registros residuales
      await Promise.all([stackRevoke.app.shutdown(), stackRevoke.app.shutdown()]);
      assert.equal(stackRevoke.app.activeHlsStreamCount(), 0);
    } finally {
      await stackRevoke.cleanup();
    }
  });

  it("capacidad normal: 15 y 20 dispositivos simultáneos en 1 sesión compartida sin 429/503, con desconexiones y revocación", async () => {
    for (const totalDevices of [15, 20]) {
      const fastEngine = createControlledEngine({ holdMediaUntilReleased: false });
      const stack = await createTestStack({
        maxViewers: 20,
        maxHlsStreamsPerDevice: 8,
        maxHlsStreamsGlobal: 50,
        maxDevicesPerAccount: 25,
        engine: fastEngine.engine,
      });
      try {
        const account = stack.createAccount(`Evento-${totalDevices}`);
        const readers = [];
        for (let i = 0; i < totalDevices; i += 1) {
          readers.push(await stack.createReader(`Device-${i + 1}`, account.id));
        }

        // Todos abren la misma sesión compartida (fan-out sobre 1 sola sesión AceStream)
        const sessions = await Promise.all(
          readers.map((reader) => stack.openSessionAndManifest(reader.token)),
        );
        assert.equal(fastEngine.openedCount, 1, "Debe reutilizar una única sesión AceStream compartida");

        // Cada dispositivo hace 2 peticiones HLS concurrentes (30 / 40 total < límite global 50 y < 8 por dispositivo)
        const responses = await Promise.all(
          readers.flatMap((reader, idx) =>
            [0, 1].map(() =>
              fetch(sessions[idx]!.mediaUrl, {
                headers: { authorization: `Bearer ${reader.token}` },
              }),
            ),
          ),
        );
        for (const res of responses) {
          assert.equal(res.status, 200, "En capacidad normal no debe aparecer 429 ni 503");
          await res.arrayBuffer();
        }

        // Revocar 1 dispositivo y comprobar que el resto siguen reproduciendo sin incidentes
        const revoked = readers[0]!;
        const delRes = await fetch(`${stack.adminBase}/v1/devices/${revoked.deviceId}`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${TOKEN}` },
        });
        assert.equal(delRes.status, 200);

        const afterRevoke = await Promise.all(
          readers.slice(1).map((reader, idx) =>
            fetch(sessions[idx + 1]!.mediaUrl, {
              headers: { authorization: `Bearer ${reader.token}` },
            }),
          ),
        );
        for (const res of afterRevoke) {
          assert.equal(res.status, 200);
          await res.arrayBuffer();
        }

        const denied = await fetch(sessions[0]!.mediaUrl, {
          headers: { authorization: `Bearer ${revoked.token}` },
        });
        assert.equal(denied.status, 401);

        await waitForCount(() => stack.app.activeHlsStreamCount(), 0);
      } finally {
        await stack.cleanup();
      }
    }
  });

  it("saturación global (50 slots): devuelve 503 hls_server_busy + Retry-After y recupera tras desconectar clientes", async () => {
    const stack = await createTestStack({
      maxViewers: 20,
      maxHlsStreamsPerDevice: 8,
      maxHlsStreamsGlobal: 50,
      maxDevicesPerAccount: 20,
    });
    try {
      const account = stack.createAccount("Saturacion");
      // 11 dispositivos: 10 ocupan 5 streams cada uno = 50 slots globales; el 11.º choca con 503
      const readers: Array<{ deviceId: string; token: string }> = [];
      for (let i = 0; i < 11; i += 1) {
        readers.push(await stack.createReader(`Viewer-${i + 1}`, account.id));
      }
      const sessions = await Promise.all(
        readers.map((reader) => stack.openSessionAndManifest(reader.token)),
      );

      const controllers: AbortController[] = [];
      const streamReaders: Array<ReadableStreamDefaultReader<Uint8Array>> = [];
      for (let d = 0; d < 10; d += 1) {
        const readerInfo = readers[d]!;
        const sessionInfo = sessions[d]!;
        for (let s = 0; s < 5; s += 1) {
          const ac = new AbortController();
          controllers.push(ac);
          const streamRes = await fetch(sessionInfo.mediaUrl, {
            headers: { authorization: `Bearer ${readerInfo.token}` },
            signal: ac.signal,
          });
          assert.equal(streamRes.status, 200);
          const sr = streamRes.body!.getReader();
          const first = await sr.read();
          assert.equal(first.done, false);
          streamReaders.push(sr);
        }
      }

      await waitForCount(() => stack.app.activeHlsStreamCount(), 50);

      // El 11.º dispositivo intenta reproducir -> 503 hls_server_busy + Retry-After, sin registrar slot
      const busy = await fetch(sessions[10]!.mediaUrl, {
        headers: { authorization: `Bearer ${readers[10]!.token}` },
      });
      assert.equal(busy.status, 503);
      assert.equal(busy.headers.get("retry-after"), "3");
      const busyBody = (await busy.json()) as { code?: string };
      assert.equal(busyBody.code, "hls_server_busy");
      assert.equal(stack.app.activeHlsStreamCount(), 50);

      // Desconectar los 50 clientes -> todos los slots se liberan y el 11.º dispositivo reproduce con éxito
      for (const ac of controllers) ac.abort();
      await Promise.allSettled(streamReaders.map((r) => r.cancel().catch(() => {})));
      await waitForCount(() => stack.app.activeHlsStreamCount(), 0);

      const recoveredAc = new AbortController();
      const recovered = await fetch(sessions[10]!.mediaUrl, {
        headers: { authorization: `Bearer ${readers[10]!.token}` },
        signal: recoveredAc.signal,
      });
      assert.equal(recovered.status, 200);
      const firstRecovered = await recovered.body!.getReader().read();
      assert.equal(firstRecovered.done, false);
      recoveredAc.abort();
      await waitForCount(() => stack.app.activeHlsStreamCount(), 0);
    } finally {
      await stack.cleanup();
    }
  });
});
