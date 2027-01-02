import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { startMock } from "../../mock-engine/src/server.ts";
import {
  createHlsCookieSigner,
  createSessionCookieSigner,
  HLS_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  validateCsrfRequest,
} from "../src/auth.ts";
import { createAuthStore } from "../src/authStore.ts";
import { manualClock } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
import type { Engine, PlaybackHandle } from "../src/engine.ts";
import type { LogoProxy } from "../src/logoProxy.ts";
import { createApp, startGatewayServers, type AppDeps } from "../src/server.ts";
import {
  normalizeIpAddress,
  normalizeRateLimitIpKey,
  parseTrustedProxyIps,
  resolveClientIp,
} from "../src/trustedProxy.ts";
import { ace, TOKEN } from "./stack.ts";

function rawHttpRequest(
  port: number,
  method: string,
  rawPath: string,
  reqHeaders: Record<string, string> = {},
): Promise<{ status: number; headers: IncomingMessage["headers"]; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method,
        path: rawPath,
        headers: reqHeaders,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

async function startDualStack(opts: {
  trustedProxyIps?: string;
  publicOrigin?: string;
  corsOrigins?: string;
  secureCookie?: "auto" | "true" | "false";
  publicUnauthRateLimit?: number;
  publicApiRateLimit?: number;
  publicHlsRateLimit?: number;
  publicRateWindowMs?: number;
  publicRateLimitMaxKeys?: number;
  maxSessions?: number;
  maxViewers?: number;
  maxSessionsPerDevice?: number;
  webRoot?: boolean;
  engine?: Engine;
  logoProxy?: LogoProxy;
  shutdownTimeoutMs?: number;
} = {}) {
  const clock = manualClock(1_000_000);
  const mock = opts.engine ? null : await startMock();
  const dir = await mkdtemp(path.join(tmpdir(), "bootleague-public-"));
  const catalogPath = path.join(dir, "catalog.json");
  const authDbPath = path.join(dir, "auth.db");
  let webRootDir: string | undefined;
  if (opts.webRoot) {
    webRootDir = path.join(dir, "public");
    await mkdir(webRootDir, { recursive: true });
    await writeFile(path.join(webRootDir, "index.html"), "<!doctype html><html><body>BootLeague PWA</body></html>");
    await writeFile(path.join(webRootDir, "bundle.js.map"), "{\"version\":3,\"sources\":[]}");
  }
  const authStore = createAuthStore({ dbPath: authDbPath, clock });
  const config = loadConfig({
    BOOTLEAGUE_TOKEN: TOKEN,
    ACE_BASE: mock ? mock.url : "http://127.0.0.1:6878",
    CATALOG_PATH: catalogPath,
    BOOTLEAGUE_AUTH_DB: authDbPath,
    BOOTLEAGUE_SECURE_COOKIE: opts.secureCookie ?? "false",
    BOOTLEAGUE_CORS_ORIGINS: opts.corsOrigins ?? "",
    TRUSTED_PROXY_IPS: opts.trustedProxyIps ?? "",
    PUBLIC_ORIGIN: opts.publicOrigin ?? "",
    PUBLIC_UNAUTH_RATE_LIMIT: String(opts.publicUnauthRateLimit ?? 30),
    PUBLIC_API_RATE_LIMIT: String(opts.publicApiRateLimit ?? 300),
    PUBLIC_HLS_RATE_LIMIT: String(opts.publicHlsRateLimit ?? 1_200),
    PUBLIC_RATE_WINDOW_MS: String(opts.publicRateWindowMs ?? 60_000),
    MAX_P2P_SESSIONS: String(opts.maxSessions ?? 5),
    MAX_VIEWERS_PER_SESSION: String(opts.maxViewers ?? 10),
    MAX_SESSIONS_PER_DEVICE: String(opts.maxSessionsPerDevice ?? 2),
    SESSION_VIEWER_GRACE_MS: "0",
    WEB_ROOT: webRootDir ?? "",
    NODE_ENV: "test",
  }, clock);

  const deps: AppDeps = {
    authStore,
    enablePublicListener: true,
    healthReportThrottleMs: 0,
    publicRateLimitMaxKeys: opts.publicRateLimitMaxKeys,
    shutdownTimeoutMs: opts.shutdownTimeoutMs,
    engine: opts.engine,
    logoProxy: opts.logoProxy,
  };
  const app = createApp(config, deps);
  assert.ok(app.publicServer, "publicServer debe existir con enablePublicListener");

  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  await new Promise<void>((resolve) => app.publicServer!.listen(0, "127.0.0.1", resolve));

  const adminPort = (app.address() as AddressInfo).port;
  const publicPort = (app.publicServer.address() as AddressInfo).port;

  return {
    clock,
    mock,
    app,
    authStore,
    adminPort,
    publicPort,
    adminBase: `http://127.0.0.1:${adminPort}`,
    publicBase: `http://127.0.0.1:${publicPort}`,
    createFamilyLector(name: string, accountName = `Cuenta ${name}`) {
      const nowIso = new Date(clock.now()).toISOString();
      const account = authStore.createAccount(accountName, nowIso);
      const dev = authStore.createLectorDevice(name, nowIso, account.id);
      return { ...dev, accountId: account.id, accountName: account.name };
    },
    async addChannel(aceId: string, name = "Canal Uno") {
      const res = await fetch(`http://127.0.0.1:${adminPort}/v1/channels`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ name, group: "Deportes", acestreamId: aceId }),
      });
      assert.equal(res.status, 201);
      return res.json() as Promise<{ channel: { id: string }; source: { id: string } }>;
    },
    async close() {
      await app.shutdown();
      if (mock) await mock.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

describe("trustedProxy y configuración de ingreso público", () => {
  it("normaliza IPv4, IPv6 y direcciones IPv4-mapped IPv6 correctamente", () => {
    assert.equal(normalizeIpAddress("127.0.0.1"), "127.0.0.1");
    assert.equal(normalizeIpAddress("::ffff:192.168.1.5"), "192.168.1.5");
    assert.equal(normalizeIpAddress("::ffff:7f00:0001"), "127.0.0.1");
    assert.equal(normalizeIpAddress("[2001:DB8::1]"), "2001:db8::1");
    assert.equal(normalizeIpAddress("not-an-ip"), null);
    assert.equal(normalizeIpAddress("fe80::1%eth0"), null);
    assert.equal(normalizeIpAddress("fe80::1%eth0", { allowZone: true }), "fe80::1");
  });

  it("genera clave exacta en IPv4 y prefijo /64 normalizado en IPv6", () => {
    assert.equal(normalizeRateLimitIpKey("203.0.113.10"), "203.0.113.10");
    assert.equal(normalizeRateLimitIpKey("::ffff:203.0.113.10"), "203.0.113.10");
    assert.equal(
      normalizeRateLimitIpKey("2001:0db8:abcd:0012:0000:0000:0000:0001"),
      "2001:db8:abcd:12::/64",
    );
    assert.equal(
      normalizeRateLimitIpKey("2001:db8:abcd:12:ffff:9999:aaaa:bbbb"),
      "2001:db8:abcd:12::/64",
    );
    assert.equal(normalizeRateLimitIpKey("::1"), "0:0:0:0::/64");
  });

  it("rechaza configuraciones inválidas de PUBLIC_PORT y TRUSTED_PROXY_IPS", () => {
    const base = { BOOTLEAGUE_TOKEN: TOKEN, PORT: "8080", NODE_ENV: "test" };
    assert.throws(() => loadConfig({ ...base, PUBLIC_PORT: "8080" }), /PUBLIC_PORT/);
    assert.throws(() => loadConfig({ ...base, PUBLIC_PORT: "0" }), /PUBLIC_PORT/);
    assert.throws(() => loadConfig({ ...base, PUBLIC_PORT: "70000" }), /PUBLIC_PORT/);
    assert.throws(() => loadConfig({ ...base, PUBLIC_PORT: "abc" }), /PUBLIC_PORT/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "*" }), /TRUSTED_PROXY_IPS/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "0/0" }), /TRUSTED_PROXY_IPS/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "0.0.0.0/0" }), /TRUSTED_PROXY_IPS/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "10.0.0.0/7" }), /TRUSTED_PROXY_IPS/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "128.0.0.0/1" }), /TRUSTED_PROXY_IPS/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "::/0" }), /TRUSTED_PROXY_IPS/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "fc00::/7" }), /TRUSTED_PROXY_IPS/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "2001:db8::/31" }), /TRUSTED_PROXY_IPS/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "::ffff:0:0/96" }), /TRUSTED_PROXY_IPS/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "::ffff:0.0.0.0/96" }), /TRUSTED_PROXY_IPS/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "::ffff:10.0.0.0/103" }), /TRUSTED_PROXY_IPS/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "0:0:0:0:0:ffff:0:0/96" }), /TRUSTED_PROXY_IPS/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "0:0:0:0:0:ffff:0.0.0.0/96" }), /TRUSTED_PROXY_IPS/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "::0:ffff:0:0/96" }), /TRUSTED_PROXY_IPS/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "::/32" }), /TRUSTED_PROXY_IPS/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "::/64" }), /TRUSTED_PROXY_IPS/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "::/80" }), /TRUSTED_PROXY_IPS/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "10.0.0.1/33" }), /TRUSTED_PROXY_IPS/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "::1/129" }), /TRUSTED_PROXY_IPS/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "::ffff:10.0.0.1/64" }), /TRUSTED_PROXY_IPS/);
    assert.throws(() => loadConfig({ ...base, TRUSTED_PROXY_IPS: "basura" }), /TRUSTED_PROXY_IPS/);

    const ok = loadConfig({
      ...base,
      PUBLIC_PORT: "8081",
      TRUSTED_PROXY_IPS: "10.0.0.0/8, 172.18.0.0/16, 127.0.0.1, ::ffff:100.64.0.0/106, 0:0:0:0:0:ffff:192.168.0.0/112, 2001:db8::/32",
    });
    assert.equal(ok.publicPort, 8081);
    assert.equal(ok.publicHost, "127.0.0.1");
    assert.equal(ok.trustedProxyIps.isTrusted("10.1.2.3"), true);
    assert.equal(ok.trustedProxyIps.isTrusted("172.18.0.5"), true);
    assert.equal(ok.trustedProxyIps.isTrusted("::ffff:172.18.0.5"), true);
    assert.equal(ok.trustedProxyIps.isTrusted("100.64.10.2"), true);
    assert.equal(ok.trustedProxyIps.isTrusted("192.168.1.50"), true);
    assert.equal(ok.trustedProxyIps.isTrusted("0:0:0:0:0:ffff:192.168.1.50"), true);
    assert.equal(ok.trustedProxyIps.isTrusted("2001:db8:abcd::1"), true);
    assert.equal(ok.trustedProxyIps.isTrusted("198.51.100.1"), false);
    assert.equal(ok.trustedProxyIps.isTrusted("2001:db9::1"), false);
  });

  it("resuelve X-Forwarded-For de derecha a izquierda solo desde proxies confiables y descarta malformados", () => {
    const trusted = parseTrustedProxyIps("127.0.0.1/32, 172.18.0.0/16");
    const fakeReq = (remoteAddress: string, xff?: string) =>
      ({
        socket: { remoteAddress },
        headers: xff !== undefined ? { "x-forwarded-for": xff } : {},
      }) as unknown as IncomingMessage;

    assert.equal(resolveClientIp(fakeReq("198.51.100.9", "1.2.3.4"), trusted), "198.51.100.9");
    assert.equal(resolveClientIp(fakeReq("::ffff:127.0.0.1", "1.1.1.1, 203.0.113.5, 172.18.0.4"), trusted), "203.0.113.5");
    assert.equal(resolveClientIp(fakeReq("127.0.0.1", "203.0.113.5, basura"), trusted), "127.0.0.1");
    assert.equal(resolveClientIp(fakeReq("127.0.0.1", "basura, 203.0.113.5"), trusted), "203.0.113.5");
    assert.equal(resolveClientIp(fakeReq("127.0.0.1", "172.18.0.2"), trusted), "127.0.0.1");
  });

  it("no abre listener público por defecto cuando PUBLIC_PORT no está definido", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-default-"));
    const config = loadConfig({
      BOOTLEAGUE_TOKEN: TOKEN,
      CATALOG_PATH: path.join(dir, "catalog.json"),
      BOOTLEAGUE_AUTH_DB: path.join(dir, "auth.db"),
      NODE_ENV: "test",
    });
    const app = createApp(config);
    try {
      assert.equal(app.publicServer, null);
    } finally {
      await app.shutdown();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("separación de ingreso público y administrativo (PR #92)", () => {
  it("aísla todas las rutas administrativas, pairing legacy, /health y /health/ready con 404 incluso con credenciales admin", async () => {
    const stack = await startDualStack({ corsOrigins: "https://app.example" });
    try {
      const adminDev = stack.authStore.createLectorDevice("Admin", new Date(stack.clock.now()).toISOString());
      stack.authStore.updateDevice(adminDev.deviceId, { role: "admin" }, { allowLastAdmin: true });
      const fakeId = "11111111-1111-4111-8111-111111111111";

      const blocked: Array<[string, string]> = [
        ["GET", "/health"],
        ["GET", "/health/ready"],
        ["POST", "/v1/pairing"],
        ["POST", "/v1/pairing/redeem"],
        ["GET", "/v1/devices"],
        ["PATCH", `/v1/devices/${fakeId}`],
        ["DELETE", `/v1/devices/${fakeId}`],
        ["GET", "/v1/m3u-sources"],
        ["POST", "/v1/m3u-sources"],
        ["PUT", `/v1/m3u-sources/${fakeId}`],
        ["DELETE", `/v1/m3u-sources/${fakeId}`],
        ["POST", `/v1/m3u-sources/${fakeId}/refresh`],
        ["POST", "/v1/catalog/check"],
        ["POST", "/v1/import/m3u"],
        ["POST", "/v1/channels"],
        ["PATCH", `/v1/channels/${fakeId}`],
        ["DELETE", `/v1/channels/${fakeId}`],
        ["POST", `/v1/channels/${fakeId}/sources`],
        ["PUT", `/v1/channels/${fakeId}/sources/order`],
        ["PATCH", `/v1/sources/${fakeId}`],
        ["DELETE", `/v1/sources/${fakeId}`],
        ["POST", "/v1/events"],
        ["POST", "/v1/events/import"],
        ["DELETE", `/v1/events/${fakeId}`],
        ["DELETE", `/v1/sessions/${fakeId}`],
        ["POST", "/v1/catalog"],
        ["DELETE", "/v1/events"],
        ["PUT", "/v1/me"],
      ];

      for (const token of [TOKEN, adminDev.token]) {
        for (const [method, routePath] of blocked) {
          const res = await rawHttpRequest(stack.publicPort, method, routePath, {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          });
          assert.equal(res.status, 404, `${method} ${routePath} debe devolver 404 en público`);
        }
      }

      // En el listener privado /health exige sesión y funciona con Bearer, igual que /v1/devices
      const adminHealthUnauth = await fetch(`${stack.adminBase}/health`);
      assert.equal(adminHealthUnauth.status, 401);
      const adminHealth = await fetch(`${stack.adminBase}/health`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(adminHealth.status, 200);
      const adminDevices = await fetch(`${stack.adminBase}/v1/devices`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(adminDevices.status, 200);
    } finally {
      await stack.close();
    }
  });

  it("rechaza HEAD y OPTIONS sin emitir cabeceras CORS en el listener público", async () => {
    const stack = await startDualStack({
      corsOrigins: "https://app.example",
      webRoot: true,
    });
    try {
      const lector = stack.createFamilyLector("Lector");
      const fakeId = "11111111-1111-4111-8111-111111111111";

      for (const headPath of ["/health/live", "/v1/catalog", `/v1/hls/${fakeId}/index.m3u8`, "/"]) {
        const res = await rawHttpRequest(stack.publicPort, "HEAD", headPath, {
          authorization: `Bearer ${lector.token}`,
        });
        assert.equal(res.status, 404, `HEAD ${headPath} debe devolver 404 en público`);
      }

      for (const optPath of ["/v1/catalog", "/v1/sessions", "/v1/devices"]) {
        const res = await rawHttpRequest(stack.publicPort, "OPTIONS", optPath, {
          origin: "https://app.example",
          "access-control-request-method": "GET",
          "access-control-request-headers": "Authorization",
        });
        assert.equal(res.status, 404, `OPTIONS ${optPath} debe devolver 404 en público`);
        assert.equal(res.headers["access-control-allow-origin"], undefined);
        assert.equal(res.headers["access-control-allow-methods"], undefined);
      }

      // GET real en público con Origin configurado tampoco emite cabeceras Access-Control-*
      const pubGet = await rawHttpRequest(stack.publicPort, "GET", "/v1/catalog", {
        authorization: `Bearer ${lector.token}`,
        origin: "https://app.example",
      });
      assert.equal(pubGet.status, 200);
      assert.equal(pubGet.headers["access-control-allow-origin"], undefined);
      assert.equal(pubGet.headers["access-control-allow-credentials"], undefined);

      // En el listener admin CORS sigue intacto
      const adminOpt = await rawHttpRequest(stack.adminPort, "OPTIONS", "/v1/catalog", {
        origin: "https://app.example",
      });
      assert.equal(adminOpt.status, 204);
      assert.equal(adminOpt.headers["access-control-allow-origin"], "https://app.example");
    } finally {
      await stack.close();
    }
  });

  it("rechaza BOOTLEAGUE_TOKEN y credenciales admin (Bearer y cookie HLS) en todas las rutas públicas incluido /media", async () => {
    const stack = await startDualStack();
    try {
      const aceId = ace("a");
      await stack.addChannel(aceId);

      // Abrir sesión desde admin para tener sessionId y ruta media real en allowlist
      const openAdmin = await fetch(`${stack.adminBase}/v1/sessions`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ aceId }),
      });
      assert.equal(openAdmin.status, 201);
      const session = await openAdmin.json() as { sessionId: string; manifestUrl: string };
      const manifestRes = await fetch(`${stack.adminBase}${session.manifestUrl}`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(manifestRes.status, 200);
      const manifestText = await manifestRes.text();
      const mediaPath = manifestText.split("\n").find((line) => line.startsWith("/v1/hls/")) ?? "";
      assert.ok(mediaPath, "el manifiesto debe contener una ruta /v1/hls/.../media");

      // Dispositivo admin y cookies firmadas para master y para el dispositivo admin
      const adminDev = stack.authStore.createLectorDevice("Dueño", new Date(stack.clock.now()).toISOString());
      stack.authStore.updateDevice(adminDev.deviceId, { role: "admin" }, { allowLastAdmin: true });
      const signer = createHlsCookieSigner(stack.authStore.getHmacSecret());
      const masterCookie = `${HLS_COOKIE_NAME}=${signer.issue(stack.clock.now(), 3_600, "master")}`;
      const adminCookie = `${HLS_COOKIE_NAME}=${signer.issue(stack.clock.now(), 3_600, adminDev.deviceId)}`;

      // Bearer master y admin en rutas permitidas
      for (const bearer of [TOKEN, adminDev.token]) {
        const auth = { authorization: `Bearer ${bearer}` };
        assert.equal((await fetch(`${stack.publicBase}/v1/me`, { headers: auth })).status, 401);
        assert.equal((await fetch(`${stack.publicBase}/v1/catalog`, { headers: auth })).status, 401);
        assert.equal(
          (await fetch(`${stack.publicBase}/v1/sessions`, {
            method: "POST",
            headers: { ...auth, "content-type": "application/json" },
            body: JSON.stringify({ aceId }),
          })).status,
          401,
        );
        const hlsManifest = await fetch(`${stack.publicBase}${session.manifestUrl}`, { headers: auth });
        assert.equal(hlsManifest.status, 401);
        assert.match(hlsManifest.headers.get("set-cookie") ?? "", /Secure/i);

        const hlsMediaRes = await fetch(`${stack.publicBase}${mediaPath}`, { headers: auth });
        assert.equal(hlsMediaRes.status, 401);
        assert.match(hlsMediaRes.headers.get("set-cookie") ?? "", /Secure/i);
      }

      // Cookies HLS de master y de admin en manifest y en /media
      for (const cookie of [masterCookie, adminCookie]) {
        const hlsManifest = await fetch(`${stack.publicBase}${session.manifestUrl}`, {
          headers: { cookie },
        });
        assert.equal(hlsManifest.status, 401);
        assert.match(hlsManifest.headers.get("set-cookie") ?? "", /Max-Age=0.*Secure/i);

        const hlsMediaCookieRes = await fetch(`${stack.publicBase}${mediaPath}`, {
          headers: { cookie },
        });
        assert.equal(hlsMediaCookieRes.status, 401);
        assert.match(hlsMediaCookieRes.headers.get("set-cookie") ?? "", /Max-Age=0.*Secure/i);
      }

      // lastSeenAt del dispositivo admin no debe haberse actualizado por los intentos en público
      const devices = stack.authStore.listDevices();
      const storedAdmin = devices.find((d) => d.id === adminDev.deviceId);
      assert.equal(storedAdmin?.lastSeenAt, null);
    } finally {
      await stack.close();
    }
  });

  it("rechaza con 404 rutas con .., //, \\, %2e, %2f, %5c, %25 y NUL antes de la allowlist sin romper queries legítimas", async () => {
    const stack = await startDualStack({ webRoot: true });
    try {
      const lector = stack.createFamilyLector("Lector");
      const badPaths = [
        "/v1/catalog/../devices",
        "/v1//catalog",
        "/v1\\catalog",
        "/v1/%2e%2e/devices",
        "/v1/%2E%2e/devices",
        "/v1/%252e%252e/devices",
        "/v1/catalog%2f..%2fdevices",
        "/v1/catalog%252f",
        "/v1/catalog%5c",
        "/v1/catalog%00",
        "/health//live",
        "//v1/catalog",
      ];
      for (const bad of badPaths) {
        const res = await rawHttpRequest(stack.publicPort, "GET", bad, {
          authorization: `Bearer ${lector.token}`,
        });
        assert.equal(res.status, 404, `la ruta malformada ${bad} debe devolver 404`);
      }

      // Estático PWA funciona, emite X-Robots-Tag y robots.txt, bloquea *.map y rutas /v1/* o /health/* nunca caen a serveStatic
      const rootRes = await fetch(`${stack.publicBase}/`);
      assert.equal(rootRes.status, 200);
      assert.equal(rootRes.headers.get("x-robots-tag"), "noindex, nofollow");
      assert.match(await rootRes.text(), /BootLeague PWA/);

      const robotsRes = await fetch(`${stack.publicBase}/robots.txt`);
      assert.equal(robotsRes.status, 200);
      assert.equal(robotsRes.headers.get("x-robots-tag"), "noindex, nofollow");
      assert.match(await robotsRes.text(), /Disallow:\s*\//);

      assert.equal((await fetch(`${stack.publicBase}/bundle.js.map`)).status, 404);
      assert.equal((await fetch(`${stack.adminBase}/bundle.js.map`)).status, 404);
      assert.equal((await fetch(`${stack.publicBase}/health/ready`)).status, 404);
      assert.equal((await fetch(`${stack.publicBase}/v1/devices`)).status, 404);

      // Precedencia: HEAD, OPTIONS, rutas admin y rutas malformadas con ?token=x siguen devolviendo 404
      const tokenInDisallowed: Array<[string, string]> = [
        ["HEAD", "/v1/catalog?token=secret"],
        ["OPTIONS", "/v1/catalog?token=secret"],
        ["GET", "/v1/devices?token=secret"],
        ["GET", "/v1/catalog/../devices?token=secret"],
        ["GET", "/v1//catalog?token=secret"],
        ["GET", "/v1/%252e%252e/devices?token=secret"],
      ];
      for (const [method, rawPath] of tokenInDisallowed) {
        const res = await rawHttpRequest(stack.publicPort, method, rawPath);
        assert.equal(res.status, 404, `${method} ${rawPath} debe devolver 404 y no 400`);
      }

      // En una ruta pública permitida, ?token=x sí devuelve 400
      const allowedWithQueryToken = await rawHttpRequest(stack.publicPort, "GET", "/v1/catalog?token=secret");
      assert.equal(allowedWithQueryToken.status, 400);
    } finally {
      await stack.close();
    }
  });

  it("permite /v1/logo?url=... con query codificada en el listener público para lectores válidos", async () => {
    const requestedUrls: string[] = [];
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const logoProxy: LogoProxy = {
      async fetchLogo(_deviceId, targetUrl) {
        requestedUrls.push(targetUrl);
        return { ok: true, status: 200, mime: "image/png", body: fakePng };
      },
    };
    const stack = await startDualStack({ logoProxy });
    try {
      const lector = stack.createFamilyLector("LogoLector");
      const encodedUrl = encodeURIComponent("https://cdn.example/crests/team%201.png");
      assert.equal(encodedUrl.startsWith("https%3A%2F%2F"), true);
      const res = await fetch(`${stack.publicBase}/v1/logo?url=${encodedUrl}`, {
        headers: { authorization: `Bearer ${lector.token}` },
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "image/png");
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), fakePng);
      assert.deepEqual(requestedUrls, ["https://cdn.example/crests/team%201.png"]);

      // Petición HTTP cruda con https%3A%2F%2F en query tampoco recibe 404 por el guardián de rutas
      const rawRes = await rawHttpRequest(
        stack.publicPort,
        "GET",
        "/v1/logo?url=https%3A%2F%2Fcdn.example%2Fcrests%2Fraw.png",
        { authorization: `Bearer ${lector.token}` },
      );
      assert.equal(rawRes.status, 200);
      assert.equal(requestedUrls[1], "https://cdn.example/crests/raw.png");
    } finally {
      await stack.close();
    }
  });

  it("ejecuta flujo completo de lector en público con cookie siempre Secure y revocación inmediata desde privado", async () => {
    const stack = await startDualStack({ secureCookie: "false", webRoot: true });
    try {
      const aceId = ace("b");
      const { source } = await stack.addChannel(aceId, "Canal Dos");
      const lector = stack.createFamilyLector("TV Salon", "Casa Salon");
      const auth = { authorization: `Bearer ${lector.token}` };

      assert.equal((await fetch(`${stack.publicBase}/health/live`)).status, 200);
      const me = await fetch(`${stack.publicBase}/v1/me`, { headers: auth });
      assert.equal(me.status, 200);
      assert.deepEqual(await me.json(), {
        role: "lector",
        deviceId: lector.deviceId,
        accountId: lector.accountId,
        accountName: lector.accountName,
      });

      assert.equal((await fetch(`${stack.publicBase}/v1/catalog`, { headers: auth })).status, 200);
      assert.equal((await fetch(`${stack.publicBase}/v1/events`, { headers: auth })).status, 200);
      assert.equal((await fetch(`${stack.publicBase}/v1/stats`, { headers: auth })).status, 200);

      // Abrir sesión en público: Set-Cookie lleva Secure incluso con BOOTLEAGUE_SECURE_COOKIE=false
      const open = await fetch(`${stack.publicBase}/v1/sessions`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ aceId }),
      });
      assert.equal(open.status, 201);
      const setCookie = open.headers.get("set-cookie") ?? "";
      assert.match(setCookie, /bootleague_hls=/);
      assert.match(setCookie, /HttpOnly/i);
      assert.match(setCookie, /Secure/i);
      const cookiePair = setCookie.split(";")[0]!;
      const session = await open.json() as { sessionId: string; playbackId: string; manifestUrl: string };

      // Leer manifest y segmento /media con cookie HLS (query ?path=%2Face%2F... funciona)
      const manifestRes = await fetch(`${stack.publicBase}${session.manifestUrl}`, {
        headers: { cookie: cookiePair },
      });
      assert.equal(manifestRes.status, 200);
      const manifestText = await manifestRes.text();
      const mediaLine = manifestText.split("\n").find((line) => line.startsWith("/v1/hls/"));
      assert.ok(mediaLine);
      const mediaRes = await fetch(`${stack.publicBase}${mediaLine}`, {
        headers: { cookie: cookiePair },
      });
      assert.equal(mediaRes.status, 200);
      assert.ok((await mediaRes.arrayBuffer()).byteLength > 0);

      // Stat, health report y liberación de viewer
      assert.equal((await fetch(`${stack.publicBase}/v1/sessions/${session.sessionId}/stat`, { headers: auth })).status, 200);
      assert.equal(
        (await fetch(`${stack.publicBase}/v1/sources/${source.id}/health`, {
          method: "POST",
          headers: { ...auth, "content-type": "application/json" },
          body: JSON.stringify({ ok: true }),
        })).status,
        200,
      );

      // Revocación desde admin corta inmediatamente Bearer y cookie HLS en público
      const revokeRes = await fetch(`${stack.adminBase}/v1/devices/${lector.deviceId}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(revokeRes.status, 200);

      assert.equal((await fetch(`${stack.publicBase}/v1/catalog`, { headers: auth })).status, 401);
      assert.equal((await fetch(`${stack.publicBase}${mediaLine}`, { headers: { cookie: cookiePair } })).status, 401);

      // DELETE /v1/hls/auth con otro lector activo limpia cookie con Secure
      const lector2 = stack.createFamilyLector("Movil");
      const clearRes = await fetch(`${stack.publicBase}/v1/hls/auth`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${lector2.token}` },
      });
      assert.equal(clearRes.status, 200);
      assert.match(clearRes.headers.get("set-cookie") ?? "", /Max-Age=0.*Secure/i);
    } finally {
      await stack.close();
    }
  });

  it("comparte bucket unauth en IPv6 /64, no expulsa entradas activas con Map lleno y nunca bloquea a lectores válidos", async () => {
    const stack = await startDualStack({
      trustedProxyIps: "127.0.0.1/32",
      publicUnauthRateLimit: 30,
      publicRateLimitMaxKeys: 3,
    });
    try {
      const lector = stack.createFamilyLector("Familiar");

      // 50 direcciones distintas dentro del mismo /64 comparten un único bucket unauth (límite 30)
      let got401 = 0;
      let got429 = 0;
      for (let i = 1; i <= 50; i += 1) {
        const ipv6 = `2001:db8:abcd:0012::${i.toString(16)}`;
        const res = await fetch(`${stack.publicBase}/v1/catalog`, {
          headers: {
            "x-forwarded-for": ipv6,
            authorization: "Bearer token-invalido",
          },
        });
        if (res.status === 401) got401 += 1;
        else if (res.status === 429) {
          got429 += 1;
          assert.ok(Number(res.headers.get("retry-after")) >= 1);
        }
      }
      assert.equal(got401, 30);
      assert.equal(got429, 20);

      // Un lector válido desde ese mismo /64 agotado sigue funcionando con 200
      const validSameSubnet = await fetch(`${stack.publicBase}/v1/catalog`, {
        headers: {
          "x-forwarded-for": "2001:db8:abcd:12::9999",
          authorization: `Bearer ${lector.token}`,
        },
      });
      assert.equal(validSameSubnet.status, 200);

      // Llenar el Map (maxKeys=3: ya hay 1 entrada activa, añadimos 2 prefijos /64 distintos más)
      assert.equal(
        (await fetch(`${stack.publicBase}/v1/catalog`, { headers: { "x-forwarded-for": "2001:db8:1:1::1" } })).status,
        401,
      );
      assert.equal(
        (await fetch(`${stack.publicBase}/v1/catalog`, { headers: { "x-forwarded-for": "2001:db8:2:2::1" } })).status,
        401,
      );
      // Map lleno: un cuarto prefijo /64 nuevo sin autenticar recibe 429 sin expulsar el primero
      const overflowRes = await fetch(`${stack.publicBase}/v1/catalog`, {
        headers: { "x-forwarded-for": "2001:db8:3:3::1" },
      });
      assert.equal(overflowRes.status, 429);

      // El primer /64 sigue en 429 (no fue expulsado)
      const stillBlocked = await fetch(`${stack.publicBase}/v1/catalog`, {
        headers: { "x-forwarded-for": "2001:db8:abcd:12::beef" },
      });
      assert.equal(stillBlocked.status, 429);

      // El lector válido sigue respondiendo 200 pese al Map de unauth lleno
      const validDuringFlood = await fetch(`${stack.publicBase}/v1/catalog`, {
        headers: {
          "x-forwarded-for": "2001:db8:99:99::1",
          authorization: `Bearer ${lector.token}`,
        },
      });
      assert.equal(validDuringFlood.status, 200);
    } finally {
      await stack.close();
    }
  });

  it("acota los mapas api y hls por deviceId sin expulsar entradas activas y libera el bucket al revocar", async () => {
    const stack = await startDualStack({
      publicApiRateLimit: 2,
      publicHlsRateLimit: 2,
      publicRateLimitMaxKeys: 2,
    });
    try {
      const d1 = stack.createFamilyLector("D1");
      const d2 = stack.createFamilyLector("D2");
      const d3 = stack.createFamilyLector("D3");

      // d1 agota su límite de 2 peticiones API; d2 sigue funcionando en la misma IP
      assert.equal((await fetch(`${stack.publicBase}/v1/catalog`, { headers: { authorization: `Bearer ${d1.token}` } })).status, 200);
      assert.equal((await fetch(`${stack.publicBase}/v1/catalog`, { headers: { authorization: `Bearer ${d1.token}` } })).status, 200);
      assert.equal((await fetch(`${stack.publicBase}/v1/catalog`, { headers: { authorization: `Bearer ${d1.token}` } })).status, 429);
      assert.equal((await fetch(`${stack.publicBase}/v1/catalog`, { headers: { authorization: `Bearer ${d2.token}` } })).status, 200);

      // Map api lleno (maxKeys=2): d3 recibe 429 sin expulsar a d1
      assert.equal((await fetch(`${stack.publicBase}/v1/catalog`, { headers: { authorization: `Bearer ${d3.token}` } })).status, 429);
      assert.equal((await fetch(`${stack.publicBase}/v1/catalog`, { headers: { authorization: `Bearer ${d1.token}` } })).status, 429);

      // Revocar d1 elimina su bucket api inmediatamente y permite a d3 entrar
      const rev = await fetch(`${stack.adminBase}/v1/devices/${d1.deviceId}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(rev.status, 200);
      assert.equal((await fetch(`${stack.publicBase}/v1/catalog`, { headers: { authorization: `Bearer ${d3.token}` } })).status, 200);
    } finally {
      await stack.close();
    }
  });

  it("acota el mapa hls a su capacidad máxima sin expulsar entradas activas y libera el bucket al revocar", async () => {
    const stack = await startDualStack({
      publicApiRateLimit: 10,
      publicHlsRateLimit: 2,
      publicRateLimitMaxKeys: 2,
    });
    try {
      const aceId = ace("e");
      await stack.addChannel(aceId, "Canal HLS Limit");
      const d1 = stack.createFamilyLector("HLS1");
      const d2 = stack.createFamilyLector("HLS2");
      const d3 = stack.createFamilyLector("HLS3");

      const openFor = async (token: string) => {
        const res = await fetch(`${stack.adminBase}/v1/sessions`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ aceId }),
        });
        assert.equal(res.status, 201);
        return res.json() as Promise<{ manifestUrl: string }>;
      };

      const s1 = await openFor(d1.token);
      const s2 = await openFor(d2.token);
      const s3 = await openFor(d3.token);

      // d1 llena su bucket (2/2) y d2 ocupa la segunda clave del Map hls (maxKeys=2)
      assert.equal((await fetch(`${stack.publicBase}${s1.manifestUrl}`, { headers: { authorization: `Bearer ${d1.token}` } })).status, 200);
      assert.equal((await fetch(`${stack.publicBase}${s1.manifestUrl}`, { headers: { authorization: `Bearer ${d1.token}` } })).status, 200);
      assert.equal((await fetch(`${stack.publicBase}${s1.manifestUrl}`, { headers: { authorization: `Bearer ${d1.token}` } })).status, 429);
      assert.equal((await fetch(`${stack.publicBase}${s2.manifestUrl}`, { headers: { authorization: `Bearer ${d2.token}` } })).status, 200);

      // Map hls lleno (maxKeys=2): d3 recibe 429 y d1 no es expulsado (sigue en 429)
      assert.equal((await fetch(`${stack.publicBase}${s3.manifestUrl}`, { headers: { authorization: `Bearer ${d3.token}` } })).status, 429);
      assert.equal((await fetch(`${stack.publicBase}${s1.manifestUrl}`, { headers: { authorization: `Bearer ${d1.token}` } })).status, 429);

      // Revocar d1 elimina su entrada del Map hls inmediatamente y permite a d3 reproducir
      const rev = await fetch(`${stack.adminBase}/v1/devices/${d1.deviceId}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(rev.status, 200);
      assert.equal((await fetch(`${stack.publicBase}${s3.manifestUrl}`, { headers: { authorization: `Bearer ${d3.token}` } })).status, 200);
    } finally {
      await stack.close();
    }
  });

  it("ignora X-Forwarded-For cuando el peer no está en TRUSTED_PROXY_IPS", async () => {
    const stack = await startDualStack({
      trustedProxyIps: "10.99.0.1/32",
      publicUnauthRateLimit: 2,
    });
    try {
      // Peer real es 127.0.0.1 (no confiable): cambiar X-Forwarded-For no evade el límite
      assert.equal((await fetch(`${stack.publicBase}/v1/catalog`, { headers: { "x-forwarded-for": "198.51.100.1" } })).status, 401);
      assert.equal((await fetch(`${stack.publicBase}/v1/catalog`, { headers: { "x-forwarded-for": "198.51.100.2" } })).status, 401);
      assert.equal((await fetch(`${stack.publicBase}/v1/catalog`, { headers: { "x-forwarded-for": "198.51.100.3" } })).status, 429);
    } finally {
      await stack.close();
    }
  });

  it("soporta 8 dispositivos lector concurrentes detrás de la misma IP pública reproduciendo HLS sin falsos 429", async () => {
    const stack = await startDualStack({
      trustedProxyIps: "127.0.0.1/32",
      publicUnauthRateLimit: 10,
      publicApiRateLimit: 300,
      publicHlsRateLimit: 1_200,
      maxViewers: 10,
    });
    try {
      const aceId = ace("c");
      await stack.addChannel(aceId, "Canal Partido");
      const sharedIp = "203.0.113.50";

      // Un atacante en la misma IP agota el bucket unauth
      for (let i = 0; i < 15; i += 1) {
        await fetch(`${stack.publicBase}/v1/catalog`, {
          headers: { "x-forwarded-for": sharedIp, authorization: "Bearer bad-key" },
        });
      }
      const blockedAttacker = await fetch(`${stack.publicBase}/v1/catalog`, {
        headers: { "x-forwarded-for": sharedIp, authorization: "Bearer bad-key" },
      });
      assert.equal(blockedAttacker.status, 429);

      // 8 dispositivos lector en la misma IP abren sesión, reproducen HLS y consultan stats/events
      const devices = Array.from({ length: 8 }, (_, idx) =>
        stack.createFamilyLector(`Familiar-${idx + 1}`),
      );

      const results = await Promise.all(
        devices.map(async (dev) => {
          const h = { authorization: `Bearer ${dev.token}`, "x-forwarded-for": sharedIp };
          const open = await fetch(`${stack.publicBase}/v1/sessions`, {
            method: "POST",
            headers: { ...h, "content-type": "application/json" },
            body: JSON.stringify({ aceId }),
          });
          assert.equal(open.status, 201);
          const session = await open.json() as { sessionId: string; manifestUrl: string };
          const statuses: number[] = [];
          for (let round = 0; round < 3; round += 1) {
            const m = await fetch(`${stack.publicBase}${session.manifestUrl}`, { headers: h });
            statuses.push(m.status);
            const text = await m.text();
            const seg = text.split("\n").find((l) => l.startsWith("/v1/hls/"));
            assert.ok(seg);
            const s = await fetch(`${stack.publicBase}${seg}`, { headers: h });
            statuses.push(s.status);
            await s.arrayBuffer();
            statuses.push((await fetch(`${stack.publicBase}/v1/stats`, { headers: h })).status);
            statuses.push((await fetch(`${stack.publicBase}/v1/events`, { headers: h })).status);
          }
          return statuses;
        }),
      );

      for (const devStatuses of results) {
        assert.equal(devStatuses.every((code) => code === 200), true, `no debe haber ningún 429: ${devStatuses.join(",")}`);
      }
    } finally {
      await stack.close();
    }
  });

  it("hace rollback completo del listener privado si falla el bind del listener público", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-rollback-"));
    // Ocupar un puerto para forzar EADDRINUSE en el listener público
    const blocker = createServer((_req, res) => res.end());
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    const busyPort = (blocker.address() as AddressInfo).port;

    // Obtener un puerto libre para el listener privado
    const probe = createServer((_req, res) => res.end());
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const freeAdminPort = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    try {
      const config = loadConfig({
        BOOTLEAGUE_TOKEN: TOKEN,
        HOST: "127.0.0.1",
        PORT: String(freeAdminPort),
        PUBLIC_HOST: "127.0.0.1",
        PUBLIC_PORT: String(busyPort),
        CATALOG_PATH: path.join(dir, "catalog.json"),
        BOOTLEAGUE_AUTH_DB: path.join(dir, "auth.db"),
        NODE_ENV: "test",
      });

      await assert.rejects(
        () => startGatewayServers(config),
        (error: NodeJS.ErrnoException) => error.code === "EADDRINUSE",
      );

      // El puerto privado debe haber quedado libre (sin socket huérfano)
      const verifyBind = createServer((_req, res) => res.end());
      await new Promise<void>((resolve, reject) => {
        verifyBind.once("error", reject);
        verifyBind.listen(freeAdminPort, "127.0.0.1", resolve);
      });
      await new Promise<void>((resolve) => verifyBind.close(() => resolve()));
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("aborta streams HLS activos, cierra conexiones cliente y no deja sesiones huérfanas durante shutdown()", async () => {
    let upstreamAborted = false;
    let firstChunkSent!: () => void;
    const firstChunkPromise = new Promise<void>((resolve) => {
      firstChunkSent = resolve;
    });
    let stopCalls = 0;

    const handle: PlaybackHandle = {
      aceId: ace("d"),
      infohash: ace("d"),
      playbackPath: "/ace/m/sess1/index.m3u8",
      commandPath: "/ace/cmd/sess1/tok",
      statPath: null,
    };

    const streamingEngine: Engine = {
      async probe() {
        return { ok: true, version: "test" };
      },
      async open() {
        return handle;
      },
      async stop() {
        stopCalls += 1;
      },
      async stat() {
        return { ok: false, reason: "no_stat_url" };
      },
      async fetch(enginePath, opts) {
        if (enginePath.endsWith(".m3u8")) {
          const body = "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:2.0,\n/ace/c/sess1/live.ts\n";
          return {
            status: 200,
            contentType: "application/vnd.apple.mpegurl",
            contentLength: String(Buffer.byteLength(body)),
            contentRange: null,
            acceptRanges: null,
            stream: null,
            async text() {
              return body;
            },
          };
        }
        // Segmento lento/colgado que envía un paquete MPEG-TS completo (188 bytes) y espera al abort/cancel de shutdown()
        let closed = false;
        const onAbort = () => {
          upstreamAborted = true;
          if (!closed) {
            closed = true;
            try {
              streamController?.error(new Error("aborted"));
            } catch {
              // ignore
            }
          }
        };
        let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            streamController = controller;
            const packet = new Uint8Array(188);
            packet[0] = 0x47;
            packet[1] = 0x40;
            controller.enqueue(packet);
            firstChunkSent();
            if (opts?.signal?.aborted) {
              onAbort();
            } else {
              opts?.signal?.addEventListener("abort", onAbort, { once: true });
            }
          },
          cancel() {
            closed = true;
            upstreamAborted = true;
            opts?.signal?.removeEventListener("abort", onAbort);
          },
        });
        return {
          status: 200,
          contentType: "video/mp2t",
          contentLength: null,
          contentRange: null,
          acceptRanges: null,
          stream,
          async text() {
            return "";
          },
        };
      },
    };

    const stack = await startDualStack({ engine: streamingEngine, shutdownTimeoutMs: 1_500 });
    try {
      const aceId = ace("d");
      await stack.addChannel(aceId, "Canal Directo");
      const lector = stack.createFamilyLector("Tele");
      const auth = { authorization: `Bearer ${lector.token}` };

      const open = await fetch(`${stack.publicBase}/v1/sessions`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ aceId }),
      });
      assert.equal(open.status, 201);
      const session = await open.json() as { sessionId: string; manifestUrl: string };
      const manifestRes = await fetch(`${stack.publicBase}${session.manifestUrl}`, { headers: auth });
      assert.equal(manifestRes.status, 200);
      const segLine = (await manifestRes.text()).split("\n").find((l) => l.startsWith("/v1/hls/"));
      assert.ok(segLine);

      // Iniciar streaming HLS sin reutilización keep-alive (robusto en Node 22 y 24)
      let clientStreamClosed = false;
      let clientReceivedData!: () => void;
      const clientReceivedPromise = new Promise<void>((resolve) => {
        clientReceivedData = resolve;
      });
      const clientStreamDone = new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clientStreamClosed = true;
          resolve();
        };
        const req = httpRequest(
          {
            host: "127.0.0.1",
            port: stack.publicPort,
            method: "GET",
            path: segLine,
            headers: { ...auth, connection: "close" },
            agent: false,
          },
          (res) => {
            res.once("data", () => clientReceivedData());
            res.on("data", () => {});
            res.once("end", finish);
            res.once("close", finish);
            res.once("error", finish);
          },
        );
        req.once("error", finish);
        req.once("close", finish);
        req.end();
      });

      await Promise.all([firstChunkPromise, clientReceivedPromise]);
      await stack.app.shutdown();
      await stack.app.shutdown(); // idempotente
      await clientStreamDone;

      assert.equal(upstreamAborted, true, "el fetch upstream debe recibir abort");
      assert.equal(clientStreamClosed, true, "la conexión HLS del cliente debe cerrarse realmente");
      assert.equal(stopCalls, 1, "la sesión AceStream debe haberse detenido en shutdown()");
      assert.equal(stack.app.listening, false, "el listener privado debe dejar de escuchar");
      assert.equal(stack.app.publicServer?.listening, false, "el listener público debe dejar de escuchar");
    } finally {
      await stack.close();
    }
  });

  it("rechaza dispositivos legacy sin account_id (Bearer, cookie de sesión, cookie HLS y pairing antiguo) en el listener público", async () => {
    const stack = await startDualStack();
    try {
      const aceId = ace("f");
      await stack.addChannel(aceId, "Canal Legacy Guard");

      // 1. Dispositivo lector legacy directo (account_id = NULL)
      const legacy = stack.authStore.createLectorDevice("Legacy Sin Cuenta", new Date(stack.clock.now()).toISOString());

      // Sigue funcionando en el listener privado/administrativo
      const adminMe = await fetch(`${stack.adminBase}/v1/me`, {
        headers: { authorization: `Bearer ${legacy.token}` },
      });
      assert.equal(adminMe.status, 200);

      // Abrir sesión en el listener privado para obtener manifest, media y cookie HLS de ese lector legacy
      const openAdmin = await fetch(`${stack.adminBase}/v1/sessions`, {
        method: "POST",
        headers: { authorization: `Bearer ${legacy.token}`, "content-type": "application/json" },
        body: JSON.stringify({ aceId }),
      });
      assert.equal(openAdmin.status, 201);
      const legacyHlsCookie = (openAdmin.headers.get("set-cookie") ?? "").split(";")[0]!;
      assert.match(legacyHlsCookie, /^bootleague_hls=/);
      const session = await openAdmin.json() as { sessionId: string; manifestUrl: string };
      const manifestText = await (await fetch(`${stack.adminBase}${session.manifestUrl}`, {
        headers: { authorization: `Bearer ${legacy.token}` },
      })).text();
      const mediaPath = manifestText.split("\n").find((l) => l.startsWith("/v1/hls/")) ?? "";
      assert.ok(mediaPath);

      // Cookie de sesión firmada para el dispositivo legacy sin account_id
      const sessionSigner = createSessionCookieSigner(stack.authStore.getSessionHmacSecret());
      const legacySessionCookie = `${SESSION_COOKIE_NAME}=${sessionSigner.issue(
        stack.clock.now(),
        3_600,
        legacy.deviceId,
        legacy.tokenHash,
      )}`;

      // En el listener público, el lector legacy sin cuenta es rechazado en TODAS las vías (Bearer, cookie sesión y cookie HLS)
      const legacyAuth = { authorization: `Bearer ${legacy.token}` };
      assert.equal((await fetch(`${stack.publicBase}/v1/me`, { headers: legacyAuth })).status, 401);
      assert.equal((await fetch(`${stack.publicBase}/v1/catalog`, { headers: legacyAuth })).status, 401);
      assert.equal(
        (await fetch(`${stack.publicBase}/v1/sessions`, {
          method: "POST",
          headers: { ...legacyAuth, "content-type": "application/json" },
          body: JSON.stringify({ aceId }),
        })).status,
        401,
      );
      assert.equal(
        (await fetch(`${stack.publicBase}/v1/hls/auth`, { method: "DELETE", headers: legacyAuth })).status,
        401,
      );
      assert.equal((await fetch(`${stack.publicBase}${session.manifestUrl}`, { headers: legacyAuth })).status, 401);
      assert.equal((await fetch(`${stack.publicBase}${mediaPath}`, { headers: legacyAuth })).status, 401);

      const pubSessionCookieRes = await fetch(`${stack.publicBase}/v1/me`, {
        headers: { cookie: legacySessionCookie },
      });
      assert.equal(pubSessionCookieRes.status, 401);
      assert.match(pubSessionCookieRes.headers.get("set-cookie") ?? "", /bootleague_session=.*Max-Age=0.*Secure/i);

      const pubHlsManifestRes = await fetch(`${stack.publicBase}${session.manifestUrl}`, {
        headers: { cookie: legacyHlsCookie },
      });
      assert.equal(pubHlsManifestRes.status, 401);
      assert.match(pubHlsManifestRes.headers.get("set-cookie") ?? "", /bootleague_hls=.*Max-Age=0.*Secure/i);

      const pubHlsMediaRes = await fetch(`${stack.publicBase}${mediaPath}`, {
        headers: { cookie: legacyHlsCookie },
      });
      assert.equal(pubHlsMediaRes.status, 401);
      assert.match(pubHlsMediaRes.headers.get("set-cookie") ?? "", /bootleague_hls=.*Max-Age=0.*Secure/i);

      // 2. Pairing legacy de 6 dígitos está retirado (410 en privado, 404 en público)
      const issuePairAdmin = await fetch(`${stack.adminBase}/v1/pairing`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(issuePairAdmin.status, 410);
      assert.equal((await issuePairAdmin.json() as { code: string }).code, "legacy_pairing_retired");

      const redeemPairAdmin = await fetch(`${stack.adminBase}/v1/pairing/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: "123456", name: "Legacy Pairing" }),
      });
      assert.equal(redeemPairAdmin.status, 410);
      assert.equal((await redeemPairAdmin.json() as { code: string }).code, "legacy_pairing_retired");

      const issuePairPub = await fetch(`${stack.publicBase}/v1/pairing`, { method: "POST" });
      assert.equal(issuePairPub.status, 404);
      const redeemPairPub = await fetch(`${stack.publicBase}/v1/pairing/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: "123456" }),
      });
      assert.equal(redeemPairPub.status, 404);
    } finally {
      await stack.close();
    }
  });

  it("expone GET /v1/capabilities sin secretos ni caché diferenciando listener público y privado", async () => {
    const stack = await startDualStack();
    try {
      const pubRes = await fetch(`${stack.publicBase}/v1/capabilities`);
      assert.equal(pubRes.status, 200);
      assert.equal(pubRes.headers.get("cache-control"), "no-store");
      assert.deepEqual(await pubRes.json(), {
        ingress: "public",
        inviteRedeem: true,
        deviceFlow: true,
        manualLogin: false,
        legacyPairing: false,
      });

      const adminRes = await fetch(`${stack.adminBase}/v1/capabilities`);
      assert.equal(adminRes.status, 200);
      assert.equal(adminRes.headers.get("cache-control"), "no-store");
      assert.deepEqual(await adminRes.json(), {
        ingress: "admin",
        inviteRedeem: true,
        deviceFlow: true,
        manualLogin: true,
        legacyPairing: false,
      });

      // En público HEAD y OPTIONS siguen rechazados con 404
      assert.equal((await rawHttpRequest(stack.publicPort, "HEAD", "/v1/capabilities")).status, 404);
      assert.equal((await rawHttpRequest(stack.publicPort, "OPTIONS", "/v1/capabilities")).status, 404);
    } finally {
      await stack.close();
    }
  });

  it("expone publicOrigin en GET /v1/capabilities exclusivamente en admin y nunca en public", async () => {
    const stack = await startDualStack({
      publicOrigin: "https://BOOTLEAGUE.DUCKDNS.ORG:8443/",
    });
    try {
      const adminRes = await fetch(`${stack.adminBase}/v1/capabilities`);
      assert.equal(adminRes.status, 200);
      assert.equal(adminRes.headers.get("cache-control"), "no-store");
      const adminBody = (await adminRes.json()) as Record<string, unknown>;
      assert.deepEqual(adminBody, {
        ingress: "admin",
        inviteRedeem: true,
        deviceFlow: true,
        manualLogin: true,
        legacyPairing: false,
        publicOrigin: "https://bootleague.duckdns.org:8443",
      });

      const pubRes = await fetch(`${stack.publicBase}/v1/capabilities`);
      assert.equal(pubRes.status, 200);
      assert.equal(pubRes.headers.get("cache-control"), "no-store");
      const pubBody = (await pubRes.json()) as Record<string, unknown>;
      assert.equal("publicOrigin" in pubBody, false);
      assert.deepEqual(pubBody, {
        ingress: "public",
        inviteRedeem: true,
        deviceFlow: true,
        manualLogin: false,
        legacyPairing: false,
      });
    } finally {
      await stack.close();
    }
  });

  it("valida CSRF detrás de proxy confiable en puerto :8443 (invitaciones, Device Flow, multi-XFH y peers no confiables)", async () => {
    // Verificación directa del motivo exacto origin_mismatch en validateCsrfRequest
    const trusted = parseTrustedProxyIps("127.0.0.1/32");
    const fakeReq = (
      headers: Record<string, string | string[]>,
      remoteAddress = "127.0.0.1",
    ) => ({ headers, socket: { remoteAddress } }) as unknown as IncomingMessage;

    assert.deepEqual(
      validateCsrfRequest(
        fakeReq({
          origin: "https://bootleague.duckdns.org:8443",
          "x-forwarded-proto": "https",
          "x-forwarded-host": "bootleague.duckdns.org:8443",
        }),
        { trustedProxies: trusted },
      ),
      { ok: true },
    );
    assert.deepEqual(
      validateCsrfRequest(
        fakeReq({
          origin: "https://bootleague.duckdns.org",
          "x-forwarded-proto": "https",
          "x-forwarded-host": "bootleague.duckdns.org:8443",
        }),
        { trustedProxies: trusted },
      ),
      { ok: false, reason: "origin_mismatch" },
    );
    assert.deepEqual(
      validateCsrfRequest(
        fakeReq({
          origin: "https://bootleague.duckdns.org:8443",
          "x-forwarded-proto": "https",
          "x-forwarded-host": "bootleague.duckdns.org:8443, evil.example",
        }),
        { trustedProxies: trusted },
      ),
      { ok: false, reason: "origin_mismatch" },
    );
    assert.deepEqual(
      validateCsrfRequest(
        fakeReq({
          origin: "https://evil.example",
          "x-forwarded-proto": "https",
          "x-forwarded-host": "evil.example, bootleague.duckdns.org:8443",
        }),
        { trustedProxies: trusted },
      ),
      { ok: false, reason: "origin_mismatch" },
    );
    assert.deepEqual(
      validateCsrfRequest(
        fakeReq({
          origin: "https://bootleague.duckdns.org:8443",
          "x-forwarded-proto": "https",
          "x-forwarded-host": ["bootleague.duckdns.org:8443", "evil.example"],
        }),
        { trustedProxies: trusted },
      ),
      { ok: false, reason: "origin_mismatch" },
    );

    // Integración HTTP real con proxy confiable (127.0.0.1/32)
    const trustedStack = await startDualStack({
      trustedProxyIps: "127.0.0.1/32",
      secureCookie: "auto",
    });
    try {
      const nowIso = new Date(trustedStack.clock.now()).toISOString();
      const account = trustedStack.authStore.createAccount("Familia 8443", nowIso);
      const makeInvite = () => {
        const expiresAt = new Date(trustedStack.clock.now() + 3_600_000).toISOString();
        const created = trustedStack.authStore.createInvite(account.id, nowIso, expiresAt);
        assert.equal(created.ok, true);
        return created.token;
      };
      const redeemHeaders = (origin: string, xfh = "bootleague.duckdns.org:8443") => ({
        "content-type": "application/json",
        origin,
        "x-forwarded-for": "198.51.100.20",
        "x-forwarded-proto": "https",
        "x-forwarded-host": xfh,
      });

      // 1) Origin sin :8443 -> 403 csrf_rejected
      const invMissingPort = makeInvite();
      const rMissing = await fetch(`${trustedStack.publicBase}/v1/invites/redeem`, {
        method: "POST",
        headers: redeemHeaders("https://bootleague.duckdns.org"),
        body: JSON.stringify({ token: invMissingPort, deviceName: "Sin Puerto" }),
      });
      assert.equal(rMissing.status, 403);
      assert.equal((await rMissing.json() as { code?: string }).code, "csrf_rejected");

      // 2) Origin con puerto distinto -> 403 csrf_rejected
      const rWrongPort = await fetch(`${trustedStack.publicBase}/v1/invites/redeem`, {
        method: "POST",
        headers: redeemHeaders("https://bootleague.duckdns.org:9443"),
        body: JSON.stringify({ token: invMissingPort, deviceName: "Otro Puerto" }),
      });
      assert.equal(rWrongPort.status, 403);
      assert.equal((await rWrongPort.json() as { code?: string }).code, "csrf_rejected");

      // 3) Origin con dominio distinto -> 403 csrf_rejected
      const rWrongHost = await fetch(`${trustedStack.publicBase}/v1/invites/redeem`, {
        method: "POST",
        headers: redeemHeaders("https://otro.ejemplo:8443"),
        body: JSON.stringify({ token: invMissingPort, deviceName: "Otro Dominio" }),
      });
      assert.equal(rWrongHost.status, 403);
      assert.equal((await rWrongHost.json() as { code?: string }).code, "csrf_rejected");

      // 4) X-Forwarded-Host multi-valor -> 403 csrf_rejected (fail-closed)
      const rMultiXfh1 = await fetch(`${trustedStack.publicBase}/v1/invites/redeem`, {
        method: "POST",
        headers: redeemHeaders("https://bootleague.duckdns.org:8443", "bootleague.duckdns.org:8443, evil.example"),
        body: JSON.stringify({ token: invMissingPort, deviceName: "Multi XFH 1" }),
      });
      assert.equal(rMultiXfh1.status, 403);
      assert.equal((await rMultiXfh1.json() as { code?: string }).code, "csrf_rejected");

      const rMultiXfh2 = await fetch(`${trustedStack.publicBase}/v1/invites/redeem`, {
        method: "POST",
        headers: redeemHeaders("https://evil.example", "evil.example, bootleague.duckdns.org:8443"),
        body: JSON.stringify({ token: invMissingPort, deviceName: "Multi XFH 2" }),
      });
      assert.equal(rMultiXfh2.status, 403);
      assert.equal((await rMultiXfh2.json() as { code?: string }).code, "csrf_rejected");

      // 5) Origin exacto con :8443 -> 201 Created y cookie HttpOnly + Secure
      const rOk = await fetch(`${trustedStack.publicBase}/v1/invites/redeem`, {
        method: "POST",
        headers: redeemHeaders("https://bootleague.duckdns.org:8443"),
        body: JSON.stringify({ token: invMissingPort, deviceName: "iPhone 4G" }),
      });
      assert.equal(rOk.status, 201);
      const setCookie = rOk.headers.get("set-cookie") ?? "";
      assert.match(setCookie, new RegExp(`^${SESSION_COOKIE_NAME}=`));
      assert.match(setCookie, /;\s*Secure\b/i);
      const sessionCookie = setCookie.split(";")[0]!;

      // 6) Mismo escenario CSRF en POST /v1/device-flow/approve
      const startRes = await fetch(`${trustedStack.publicBase}/v1/device-flow/start`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "198.51.100.21",
          "x-forwarded-proto": "https",
          "x-forwarded-host": "bootleague.duckdns.org:8443",
        },
        body: JSON.stringify({ deviceName: "Fire TV" }),
      });
      assert.equal(startRes.status, 201);
      const flow = (await startRes.json()) as { userCode: string };

      const approveBadPort = await fetch(`${trustedStack.publicBase}/v1/device-flow/approve`, {
        method: "POST",
        headers: {
          ...redeemHeaders("https://bootleague.duckdns.org"),
          cookie: sessionCookie,
        },
        body: JSON.stringify({ code: flow.userCode }),
      });
      assert.equal(approveBadPort.status, 403);
      assert.equal((await approveBadPort.json() as { code?: string }).code, "csrf_rejected");

      const approveBadMulti = await fetch(`${trustedStack.publicBase}/v1/device-flow/approve`, {
        method: "POST",
        headers: {
          ...redeemHeaders("https://bootleague.duckdns.org:8443", "bootleague.duckdns.org:8443, evil.example"),
          cookie: sessionCookie,
        },
        body: JSON.stringify({ code: flow.userCode }),
      });
      assert.equal(approveBadMulti.status, 403);
      assert.equal((await approveBadMulti.json() as { code?: string }).code, "csrf_rejected");

      const approveOk = await fetch(`${trustedStack.publicBase}/v1/device-flow/approve`, {
        method: "POST",
        headers: {
          ...redeemHeaders("https://bootleague.duckdns.org:8443"),
          cookie: sessionCookie,
        },
        body: JSON.stringify({ code: flow.userCode, deviceName: "Fire TV Salón" }),
      });
      assert.equal(approveOk.status, 200);
    } finally {
      await trustedStack.close();
    }

    // Peer NO confiable (TRUSTED_PROXY_IPS apunta a otra IP): X-Forwarded-Host falsificado se ignora
    const untrustedStack = await startDualStack({
      trustedProxyIps: "10.99.0.1/32",
      secureCookie: "false",
    });
    try {
      const nowIso = new Date(untrustedStack.clock.now()).toISOString();
      const account = untrustedStack.authStore.createAccount("Untrusted Test", nowIso);
      const expiresAt = new Date(untrustedStack.clock.now() + 3_600_000).toISOString();
      const created = untrustedStack.authStore.createInvite(account.id, nowIso, expiresAt);
      assert.equal(created.ok, true);
      const invToken = created.token;

      // XFH falsificado con Origin coincidente al XFH -> 403 porque XFH se ignora
      const forgedRes = await fetch(`${untrustedStack.publicBase}/v1/invites/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://bootleague.duckdns.org:8443",
          "x-forwarded-proto": "https",
          "x-forwarded-host": "bootleague.duckdns.org:8443",
        },
        body: JSON.stringify({ token: invToken, deviceName: "Spoofed" }),
      });
      assert.equal(forgedRes.status, 403);
      assert.equal((await forgedRes.json() as { code?: string }).code, "csrf_rejected");

      // Host y Origin reales coincidentes aunque lleve XFH falsificado -> aceptado según origen real
      const realHostRes = await fetch(`${untrustedStack.publicBase}/v1/invites/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: untrustedStack.publicBase,
          "x-forwarded-proto": "https",
          "x-forwarded-host": "evil.example:8443",
        },
        body: JSON.stringify({ token: invToken, deviceName: "Direct Peer" }),
      });
      assert.equal(realHostRes.status, 201);
    } finally {
      await untrustedStack.close();
    }
  });
});
