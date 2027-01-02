import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { startMock } from "../../mock-engine/src/server.ts";
import { HLS_COOKIE_NAME, SESSION_COOKIE_NAME } from "../src/auth.ts";
import { createAuthStore } from "../src/authStore.ts";
import { manualClock } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
import type { Engine, PlaybackHandle } from "../src/engine.ts";
import { createApp, type AppDeps } from "../src/server.ts";
import { ace, TOKEN } from "./stack.ts";

function extractCookies(res: Response): string[] {
  const getSetCookie = (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof getSetCookie === "function") return getSetCookie.call(res.headers);
  const raw = res.headers.get("set-cookie");
  return raw ? [raw] : [];
}

function cookiePairByName(cookies: string[], name: string): string {
  const match = cookies.find((c) => c.startsWith(`${name}=`));
  assert.ok(match, `falta cookie ${name} en ${JSON.stringify(cookies)}`);
  return match.split(";")[0]!;
}

async function startAccountStack(opts: {
  trustedProxyIps?: string;
  maxSessions?: number;
  maxSessionsPerDevice?: number;
  maxSessionsPerAccount?: number;
  maxDevicesPerAccount?: number;
  inviteIpRateLimit?: number;
  inviteTokenRateLimit?: number;
  inviteRateWindowMs?: number;
  engine?: Engine;
} = {}) {
  const clock = manualClock(Date.parse("2026-12-29T00:00:00.000Z"));
  const mock = opts.engine ? null : await startMock();
  const dir = await mkdtemp(path.join(tmpdir(), "bootleague-accounts-"));
  const catalogPath = path.join(dir, "catalog.json");
  const authDbPath = path.join(dir, "auth.db");
  const authStore = createAuthStore({ dbPath: authDbPath, clock });
  const config = loadConfig({
    BOOTLEAGUE_TOKEN: TOKEN,
    ACE_BASE: mock ? mock.url : "http://127.0.0.1:6878",
    CATALOG_PATH: catalogPath,
    BOOTLEAGUE_AUTH_DB: authDbPath,
    BOOTLEAGUE_SECURE_COOKIE: "false",
    TRUSTED_PROXY_IPS: opts.trustedProxyIps ?? "",
    MAX_P2P_SESSIONS: String(opts.maxSessions ?? 5),
    MAX_VIEWERS_PER_SESSION: "10",
    MAX_SESSIONS_PER_DEVICE: String(opts.maxSessionsPerDevice ?? 2),
    MAX_SESSIONS_PER_ACCOUNT: String(opts.maxSessionsPerAccount ?? 3),
    MAX_DEVICES_PER_ACCOUNT: String(opts.maxDevicesPerAccount ?? 8),
    INVITE_IP_RATE_LIMIT: String(opts.inviteIpRateLimit ?? 5),
    INVITE_TOKEN_RATE_LIMIT: String(opts.inviteTokenRateLimit ?? 5),
    INVITE_RATE_WINDOW_MS: String(opts.inviteRateWindowMs ?? 900_000),
    SESSION_VIEWER_GRACE_MS: "0",
    NODE_ENV: "test",
  }, clock);

  const deps: AppDeps = {
    authStore,
    enablePublicListener: true,
    healthReportThrottleMs: 0,
    engine: opts.engine,
  };
  const app = createApp(config, deps);
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  await new Promise<void>((resolve) => app.publicServer!.listen(0, "127.0.0.1", resolve));
  const adminPort = (app.address() as AddressInfo).port;
  const publicPort = (app.publicServer!.address() as AddressInfo).port;
  const adminBase = `http://127.0.0.1:${adminPort}`;
  const publicBase = `http://127.0.0.1:${publicPort}`;

  return {
    clock,
    mock,
    app,
    authStore,
    adminPort,
    publicPort,
    adminBase,
    publicBase,
    async addChannel(aceId: string, name = "Canal") {
      const res = await fetch(`${adminBase}/v1/channels`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ name, group: "Deportes", acestreamId: aceId }),
      });
      assert.equal(res.status, 201);
      return res.json();
    },
    async createAccountAndInvite(accountName: string, ttlHours?: number) {
      const accRes = await fetch(`${adminBase}/v1/accounts`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ name: accountName }),
      });
      assert.equal(accRes.status, 201);
      const { account } = await accRes.json() as { account: { id: string; name: string } };
      const invRes = await fetch(`${adminBase}/v1/accounts/${account.id}/invites`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify(ttlHours !== undefined ? { ttlHours } : {}),
      });
      assert.equal(invRes.status, 201);
      const inviteData = await invRes.json() as {
        invite: { id: string; expiresAt: string };
        token: string;
        inviteFragment: string;
      };
      return { account, ...inviteData };
    },
    async close() {
      await app.shutdown();
      if (mock) await mock.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

describe("Fase 2: cuentas, invitaciones, cookie PWA de 30 días, CSRF y revocación en cascada", () => {
  it("migra una base auth.db legacy sin columna account_id conservando dispositivos existentes", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-legacy-db-"));
    const dbPath = path.join(dir, "auth.db");
    const clock = manualClock(Date.parse("2026-12-29T00:00:00.000Z"));
    try {
      const legacy = new DatabaseSync(dbPath);
      legacy.exec(`
        CREATE TABLE devices (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          role TEXT NOT NULL CHECK(role IN ('admin','lector')),
          token_hash TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL,
          last_seen_at TEXT,
          revoked_at TEXT
        );
        CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      `);
      legacy
        .prepare("INSERT INTO devices (id, name, role, token_hash, created_at) VALUES (?, ?, 'lector', ?, ?)")
        .run("legacy-1", "TV Antigua", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "2026-01-01T00:00:00.000Z");
      legacy.close();

      const store = createAuthStore({ dbPath, clock });
      try {
        const list = store.listDevices();
        assert.equal(list.length, 1);
        assert.equal(list[0]!.id, "legacy-1");
        assert.equal(list[0]!.accountId, null);
        const acc = store.createAccount("Familia", new Date(clock.now()).toISOString());
        assert.equal(acc.name, "Familia");
      } finally {
        store.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("gestiona cuentas e invitaciones solo en admin, rechaza ?invite en query, aplica 72 h y emite cookie de 30 días", async () => {
    const stack = await startAccountStack();
    try {
      // Rutas administrativas de cuentas son 404 en el listener público
      assert.equal((await fetch(`${stack.publicBase}/v1/accounts`, { headers: { authorization: `Bearer ${TOKEN}` } })).status, 404);
      assert.equal(
        (await fetch(`${stack.publicBase}/v1/accounts`, {
          method: "POST",
          headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
          body: JSON.stringify({ name: "Intento" }),
        })).status,
        404,
      );

      // Crear cuenta e invitación de 72 h
      const { account, token, inviteFragment, invite } = await stack.createAccountAndInvite("Casa Padres");
      assert.ok(inviteFragment.startsWith("#invite="));
      assert.equal(Date.parse(invite.expiresAt) - stack.clock.now(), 72 * 3_600_000);

      // ttlHours > 72 rechazado
      const tooLong = await fetch(`${stack.adminBase}/v1/accounts/${account.id}/invites`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ ttlHours: 73 }),
      });
      assert.equal(tooLong.status, 400);

      // ?invite= en query string se rechaza con 400
      const queryInvite = await fetch(`${stack.publicBase}/v1/catalog?invite=${encodeURIComponent(token)}`);
      assert.equal(queryInvite.status, 400);

      // Canje manual sin CSRF (sin Origin ni Sec-Fetch-Site) o cross-site -> 403
      const noCsrf = await fetch(`${stack.publicBase}/v1/invites/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, name: "iPhone Mamá" }),
      });
      assert.equal(noCsrf.status, 403);

      const crossSite = await fetch(`${stack.publicBase}/v1/invites/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.example",
          "sec-fetch-site": "cross-site",
        },
        body: JSON.stringify({ token, name: "iPhone Mamá" }),
      });
      assert.equal(crossSite.status, 403);

      // Canje válido con Origin same-origin emite cookie bootleague_session de 30 días + HttpOnly + Secure + SameSite=Lax
      const redeemed = await fetch(`${stack.publicBase}/v1/invites/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: stack.publicBase,
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({ token, name: "iPhone Mamá" }),
      });
      assert.equal(redeemed.status, 201);
      const redeemedBody = await redeemed.json() as {
        accountId: string;
        accountName: string;
        deviceId: string;
        role: string;
      };
      assert.equal(redeemedBody.accountId, account.id);
      assert.equal(redeemedBody.accountName, "Casa Padres");
      assert.equal(redeemedBody.role, "lector");
      assert.equal("token" in redeemedBody, false, "el token no debe exponerse al JS de la PWA");

      const cookies = extractCookies(redeemed);
      const rawSessionSetCookie = cookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`)) ?? "";
      assert.match(rawSessionSetCookie, /HttpOnly/i);
      assert.match(rawSessionSetCookie, /Secure/i);
      assert.match(rawSessionSetCookie, /SameSite=Lax/i);
      assert.match(rawSessionSetCookie, /Path=\//i);
      assert.match(rawSessionSetCookie, /Max-Age=2592000/i);
      const sessionCookie = cookiePairByName(cookies, SESSION_COOKIE_NAME);

      // Un solo uso: reutilizar la misma invitación falla con 401
      const reuse = await fetch(`${stack.publicBase}/v1/invites/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: stack.publicBase,
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({ token }),
      });
      assert.equal(reuse.status, 401);

      // GET /v1/me con cookie devuelve rol lector + cuenta
      const meRes = await fetch(`${stack.publicBase}/v1/me`, {
        headers: { cookie: sessionCookie },
      });
      assert.equal(meRes.status, 200);
      assert.deepEqual(await meRes.json(), {
        role: "lector",
        deviceId: redeemedBody.deviceId,
        accountId: account.id,
        accountName: "Casa Padres",
      });

      // Mutación con cookie sin CSRF es rechazada (403); con Origin same-origin funciona (201)
      const aceId = ace("a");
      await stack.addChannel(aceId, "Canal Partido");
      const openNoCsrf = await fetch(`${stack.publicBase}/v1/sessions`, {
        method: "POST",
        headers: { cookie: sessionCookie, "content-type": "application/json" },
        body: JSON.stringify({ aceId }),
      });
      assert.equal(openNoCsrf.status, 403);

      const openOk = await fetch(`${stack.publicBase}/v1/sessions`, {
        method: "POST",
        headers: {
          cookie: sessionCookie,
          "content-type": "application/json",
          origin: stack.publicBase,
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({ aceId }),
      });
      assert.equal(openOk.status, 201);

      // Renovación deslizante tras superar la mitad del TTL (16 días)
      stack.clock.advance(16 * 86_400_000);
      const renewedMe = await fetch(`${stack.publicBase}/v1/me`, {
        headers: { cookie: sessionCookie },
      });
      assert.equal(renewedMe.status, 200);
      const renewedCookies = extractCookies(renewedMe);
      assert.ok(
        renewedCookies.some((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`) && /Max-Age=2592000/i.test(c) && /Secure/i.test(c)),
        "debe renovar bootleague_session a mitad de vida",
      );

      // Invitación caducada a las 72 h + 1 s
      const inv2Res = await fetch(`${stack.adminBase}/v1/accounts/${account.id}/invites`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      const inv2 = await inv2Res.json() as { token: string };
      stack.clock.advance(72 * 3_600_000 + 1_000);
      const expiredRedeem = await fetch(`${stack.publicBase}/v1/invites/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: stack.publicBase,
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({ token: inv2.token }),
      });
      assert.equal(expiredRedeem.status, 401);

      // Logout limpia ambas cookies con Secure
      const logoutNoCsrf = await fetch(`${stack.publicBase}/v1/auth/logout`, {
        method: "POST",
        headers: { cookie: sessionCookie },
      });
      assert.equal(logoutNoCsrf.status, 403);

      const logoutOk = await fetch(`${stack.publicBase}/v1/auth/logout`, {
        method: "POST",
        headers: {
          cookie: sessionCookie,
          origin: stack.publicBase,
          "sec-fetch-site": "same-origin",
        },
      });
      assert.equal(logoutOk.status, 200);
      const cleared = extractCookies(logoutOk);
      assert.ok(cleared.some((c) => c.startsWith(`${SESSION_COOKIE_NAME}=;`) && /Max-Age=0/i.test(c) && /Secure/i.test(c)));
      assert.ok(cleared.some((c) => c.startsWith(`${HLS_COOKIE_NAME}=;`) && /Max-Age=0/i.test(c) && /Secure/i.test(c)));

      // La cookie copiada antes de cerrar sesión queda revocada y devuelve 401
      const copiedMe = await fetch(`${stack.publicBase}/v1/me`, {
        headers: { cookie: sessionCookie },
      });
      assert.equal(copiedMe.status, 401);
      const copiedCatalog = await fetch(`${stack.publicBase}/v1/catalog`, {
        headers: { cookie: sessionCookie },
      });
      assert.equal(copiedCatalog.status, 401);

      // El dispositivo figura como revocado y se liberó su sesión activa
      const devicesAfterLogout = await (
        await fetch(`${stack.adminBase}/v1/devices`, {
          headers: { authorization: `Bearer ${TOKEN}` },
        })
      ).json() as { devices: Array<{ id: string; revokedAt: string | null }> };
      const loggedOutDevice = devicesAfterLogout.devices.find((d) => d.id === redeemedBody.deviceId);
      assert.ok(loggedOutDevice?.revokedAt, "logout debe revocar el dispositivo en authStore");
    } finally {
      await stack.close();
    }
  });

  it("logout con Bearer de un dispositivo lector de TV revoca el token y el mismo Bearer pasa a 401", async () => {
    const stack = await startAccountStack();
    try {
      const { account } = await stack.createAccountAndInvite("Casa TV");
      const started = await (
        await fetch(`${stack.publicBase}/v1/device-flow/start`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ deviceName: "TV Salón" }),
        })
      ).json() as { userCode: string; pollSecret: string };

      const approved = await fetch(`${stack.adminBase}/v1/device-flow/approve`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ code: started.userCode, accountId: account.id, deviceName: "TV Salón" }),
      });
      assert.equal(approved.status, 200);

      stack.clock.advance(5_000);
      const polled = await (
        await fetch(`${stack.publicBase}/v1/device-flow/poll`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ pollSecret: started.pollSecret }),
        })
      ).json() as { status: string; token: string; deviceId: string; role: string };
      assert.equal(polled.status, "approved");
      assert.equal(polled.role, "lector");
      assert.ok(polled.token.length >= 40);

      const tvAuth = { authorization: `Bearer ${polled.token}` };
      const meBefore = await fetch(`${stack.publicBase}/v1/me`, { headers: tvAuth });
      assert.equal(meBefore.status, 200);

      const logoutTv = await fetch(`${stack.publicBase}/v1/auth/logout`, {
        method: "POST",
        headers: tvAuth,
      });
      assert.equal(logoutTv.status, 200);

      const meAfter = await fetch(`${stack.publicBase}/v1/me`, { headers: tvAuth });
      assert.equal(meAfter.status, 401);
      const catalogAfter = await fetch(`${stack.publicBase}/v1/catalog`, { headers: tvAuth });
      assert.equal(catalogAfter.status, 401);

      const devicesAfterLogout = await (
        await fetch(`${stack.adminBase}/v1/devices`, {
          headers: { authorization: `Bearer ${TOKEN}` },
        })
      ).json() as { devices: Array<{ id: string; revokedAt: string | null }> };
      const loggedOutTv = devicesAfterLogout.devices.find((d) => d.id === polled.deviceId);
      assert.ok(loggedOutTv?.revokedAt, "logout Bearer de TV debe revocar el dispositivo lector");
    } finally {
      await stack.close();
    }
  });

  it("aplica límite fail-closed por IP (/64 en IPv6) y por invitación: bloquea aunque el token sea correcto tras agotarse", async () => {
    const stack = await startAccountStack({
      trustedProxyIps: "127.0.0.1/32",
      inviteIpRateLimit: 3,
      inviteTokenRateLimit: 2,
    });
    try {
      const { token: validToken1 } = await stack.createAccountAndInvite("Familia 1");
      const { token: validToken2 } = await stack.createAccountAndInvite("Familia 2");

      // 1) Agotar límite por IP en un prefijo IPv6 /64 con tokens falsos (3 intentos desde 3 IPs del mismo /64)
      for (let i = 1; i <= 3; i += 1) {
        const res = await fetch(`${stack.publicBase}/v1/invites/redeem`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: stack.publicBase,
            "sec-fetch-site": "same-origin",
            "x-forwarded-for": `2001:db8:cafe:0001::${i}`,
          },
          body: JSON.stringify({ token: `invalido-${i}` }),
        });
        assert.equal(res.status, 401);
      }
      // Al 4.º intento desde el mismo /64, incluso con validToken1 correcto, debe devolver 429 fail-closed
      const blockedByIp = await fetch(`${stack.publicBase}/v1/invites/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: stack.publicBase,
          "sec-fetch-site": "same-origin",
          "x-forwarded-for": "2001:db8:cafe:1::ffff",
        },
        body: JSON.stringify({ token: validToken1 }),
      });
      assert.equal(blockedByIp.status, 429);
      assert.ok(Number(blockedByIp.headers.get("retry-after")) >= 1);

      // 2) Agotar límite por invitación (limit = 2) desde IPs diferentes y verificar bloqueo fail-closed
      // Primero agotamos 2 intentos sobre una invitación (p. ej. 2 canjes / intentos desde IPs distintas)
      const firstOk = await fetch(`${stack.publicBase}/v1/invites/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: stack.publicBase,
          "sec-fetch-site": "same-origin",
          "x-forwarded-for": "203.0.113.10",
        },
        body: JSON.stringify({ token: validToken2 }),
      });
      assert.equal(firstOk.status, 201);
      const secondUsed = await fetch(`${stack.publicBase}/v1/invites/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: stack.publicBase,
          "sec-fetch-site": "same-origin",
          "x-forwarded-for": "203.0.113.11",
        },
        body: JSON.stringify({ token: validToken2 }),
      });
      assert.equal(secondUsed.status, 401);
      const thirdBlockedByToken = await fetch(`${stack.publicBase}/v1/invites/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: stack.publicBase,
          "sec-fetch-site": "same-origin",
          "x-forwarded-for": "203.0.113.12",
        },
        body: JSON.stringify({ token: validToken2 }),
      });
      assert.equal(thirdBlockedByToken.status, 429);
    } finally {
      await stack.close();
    }
  });

  it("aplica cuotas por cuenta (dispositivos máximos y canales simultáneos con fan-out permitido)", async () => {
    const stack = await startAccountStack({
      maxSessions: 5,
      maxSessionsPerDevice: 2,
      maxSessionsPerAccount: 2,
      maxDevicesPerAccount: 2,
    });
    try {
      const ch1 = ace("1");
      const ch2 = ace("2");
      const ch3 = ace("3");
      await stack.addChannel(ch1, "Canal 1");
      await stack.addChannel(ch2, "Canal 2");
      await stack.addChannel(ch3, "Canal 3");

      const acc = stack.authStore.createAccount("Casa Hermano", new Date(stack.clock.now()).toISOString());
      const redeemDevice = async (name: string) => {
        const inv = stack.authStore.createInvite(
          acc.id,
          new Date(stack.clock.now()).toISOString(),
          new Date(stack.clock.now() + 3_600_000).toISOString(),
        );
        assert.equal(inv.ok, true);
        return fetch(`${stack.publicBase}/v1/invites/redeem`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: stack.publicBase,
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ token: inv.token, name }),
        });
      };

      const d1Res = await redeemDevice("Móvil 1");
      assert.equal(d1Res.status, 201);
      const d1Cookie = cookiePairByName(extractCookies(d1Res), SESSION_COOKIE_NAME);

      const d2Res = await redeemDevice("Tele 2");
      assert.equal(d2Res.status, 201);
      const d2Cookie = cookiePairByName(extractCookies(d2Res), SESSION_COOKIE_NAME);

      // Tercer dispositivo sobre la misma cuenta choca con MAX_DEVICES_PER_ACCOUNT = 2
      const d3Res = await redeemDevice("Tablet 3");
      assert.equal(d3Res.status, 409);

      const openChannel = (cookie: string, aceId: string) =>
        fetch(`${stack.publicBase}/v1/sessions`, {
          method: "POST",
          headers: {
            cookie,
            "content-type": "application/json",
            origin: stack.publicBase,
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ aceId }),
        });

      // d1 abre ch1 y d2 abre ch2 (2 canales distintos = límite de la cuenta)
      assert.equal((await openChannel(d1Cookie, ch1)).status, 201);
      assert.equal((await openChannel(d2Cookie, ch2)).status, 201);

      // d2 intenta abrir ch3 (3.er canal distinto de la cuenta) -> 429 account_session_quota
      const thirdChannel = await openChannel(d2Cookie, ch3);
      assert.equal(thirdChannel.status, 429);
      const errBody = await thirdChannel.json() as { code?: string };
      assert.equal(errBody.code, "account_session_quota");

      // Fan-out en ch1 (ya abierto por la misma cuenta) SÍ está permitido
      assert.equal((await openChannel(d2Cookie, ch1)).status, 201);
    } finally {
      await stack.close();
    }
  });

  it("revocar una cuenta corta en cascada sus dispositivos, cookies y streams HLS en vuelo sin afectar a otras cuentas", async () => {
    const aceId = ace("f");
    const handle: PlaybackHandle = {
      aceId,
      infohash: aceId,
      playbackPath: "/ace/m/shared/index.m3u8",
      commandPath: "/ace/cmd/shared/tok",
      statPath: null,
    };

    const controllers: Array<{
      signal: AbortSignal | undefined;
      controller: ReadableStreamDefaultController<Uint8Array>;
      aborted: boolean;
    }> = [];
    let streamCount = 0;
    let bothStreamsStarted!: () => void;
    const bothStreamsPromise = new Promise<void>((resolve) => {
      bothStreamsStarted = resolve;
    });

    const streamingEngine: Engine = {
      async probe() {
        return { ok: true, version: "test" };
      },
      async open() {
        return handle;
      },
      async stop() {},
      async stat() {
        return { ok: false, reason: "no_stat_url" };
      },
      async fetch(enginePath, opts) {
        if (enginePath.endsWith(".m3u8")) {
          const body = "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:2.0,\n/ace/c/shared/seg.ts\n";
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
        const entry = {
          signal: opts?.signal,
          controller: null as unknown as ReadableStreamDefaultController<Uint8Array>,
          aborted: false,
        };
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            entry.controller = controller;
            controllers.push(entry);
            const pkt = new Uint8Array(188);
            pkt[0] = 0x47;
            controller.enqueue(pkt);
            streamCount += 1;
            if (streamCount === 2) bothStreamsStarted();
            opts?.signal?.addEventListener("abort", () => {
              entry.aborted = true;
              try {
                controller.error(new Error("aborted"));
              } catch {
                // ignore
              }
            }, { once: true });
          },
          cancel() {
            entry.aborted = true;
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

    const stack = await startAccountStack({ engine: streamingEngine });
    try {
      await stack.addChannel(aceId, "Partido Compartido");
      const accA = await stack.createAccountAndInvite("Cuenta A");
      const accB = await stack.createAccountAndInvite("Cuenta B");
      // Invitación extra pendiente en Cuenta A que debe revocarse en cascada
      const pendingInvARes = await fetch(`${stack.adminBase}/v1/accounts/${accA.account.id}/invites`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      const pendingInvA = await pendingInvARes.json() as { token: string };

      const redeem = async (token: string, name: string) => {
        const res = await fetch(`${stack.publicBase}/v1/invites/redeem`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: stack.publicBase,
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ token, name }),
        });
        assert.equal(res.status, 201);
        return cookiePairByName(extractCookies(res), SESSION_COOKIE_NAME);
      };

      const cookieA = await redeem(accA.token, "Dispositivo A");
      const cookieB = await redeem(accB.token, "Dispositivo B");

      // Ambas cuentas abren el mismo canal (fan-out en una misma sesión AceStream)
      const openFor = async (cookie: string) => {
        const res = await fetch(`${stack.publicBase}/v1/sessions`, {
          method: "POST",
          headers: {
            cookie,
            "content-type": "application/json",
            origin: stack.publicBase,
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ aceId }),
        });
        assert.equal(res.status, 201);
        const session = await res.json() as { sessionId: string; manifestUrl: string };
        const manifest = await fetch(`${stack.publicBase}${session.manifestUrl}`, {
          headers: { cookie },
        });
        assert.equal(manifest.status, 200);
        const seg = (await manifest.text()).split("\n").find((l) => l.startsWith("/v1/hls/"));
        assert.ok(seg);
        return { session, seg };
      };

      const playA = await openFor(cookieA);
      const playB = await openFor(cookieB);
      assert.equal(playA.session.sessionId, playB.session.sessionId);

      // Abrir stream .ts para A y para B simultáneamente
      const openStream = (segPath: string, cookie: string) => {
        let receivedChunks = 0;
        let closed = false;
        let firstChunkResolve!: () => void;
        const firstChunk = new Promise<void>((r) => { firstChunkResolve = r; });
        let secondChunkResolve!: () => void;
        const secondChunk = new Promise<void>((r) => { secondChunkResolve = r; });
        let closedResolve!: () => void;
        const closedPromise = new Promise<void>((r) => { closedResolve = r; });
        const finish = () => {
          if (closed) return;
          closed = true;
          closedResolve();
        };
        const req = httpRequest(
          {
            host: "127.0.0.1",
            port: stack.publicPort,
            method: "GET",
            path: segPath,
            headers: { cookie, connection: "close" },
            agent: false,
          },
          (res: IncomingMessage) => {
            res.on("data", () => {
              receivedChunks += 1;
              if (receivedChunks === 1) firstChunkResolve();
              if (receivedChunks >= 2) secondChunkResolve();
            });
            res.once("end", finish);
            res.once("close", finish);
            res.once("error", finish);
          },
        );
        req.once("error", finish);
        req.once("close", finish);
        req.end();
        return {
          firstChunk,
          secondChunk,
          closedPromise,
          isClosed: () => closed,
          chunks: () => receivedChunks,
          abortClient: () => req.destroy(),
        };
      };

      const streamA = openStream(playA.seg, cookieA);
      const streamB = openStream(playB.seg, cookieB);

      await Promise.all([bothStreamsPromise, streamA.firstChunk, streamB.firstChunk]);

      // Admin revoca Cuenta A en cascada
      const revRes = await fetch(`${stack.adminBase}/v1/accounts/${accA.account.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(revRes.status, 200);
      assert.deepEqual(await revRes.json(), { ok: true, revokedDevices: 1 });

      // El stream de A se cierra inmediatamente; el de B sigue vivo y recibe el siguiente paquete
      await streamA.closedPromise;
      assert.equal(streamA.isClosed(), true);
      assert.equal(controllers[0]!.aborted, true, "el AbortController de A debe haberse disparado");
      assert.equal(controllers[1]!.aborted, false, "el stream de B no debe haberse abortado");
      assert.equal(streamB.isClosed(), false, "la conexión cliente de B debe seguir abierta");

      // Enviar otro paquete TS a B y comprobar que le llega sin interrupciones
      const secondPkt = new Uint8Array(188);
      secondPkt[0] = 0x47;
      controllers[1]!.controller.enqueue(secondPkt);
      await streamB.secondChunk;
      assert.ok(streamB.chunks() >= 2);

      // Cookies de A rechazadas inmediatamente y limpiadas; B sigue autenticado
      const meA = await fetch(`${stack.publicBase}/v1/me`, { headers: { cookie: cookieA } });
      assert.equal(meA.status, 401);
      assert.ok(extractCookies(meA).some((c) => c.startsWith(`${SESSION_COOKIE_NAME}=;`) && /Max-Age=0/i.test(c)));

      const meB = await fetch(`${stack.publicBase}/v1/me`, { headers: { cookie: cookieB } });
      assert.equal(meB.status, 200);

      // La invitación pendiente de Cuenta A también quedó revocada
      const redeemRevokedInvite = await fetch(`${stack.publicBase}/v1/invites/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: stack.publicBase,
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({ token: pendingInvA.token }),
      });
      assert.equal(redeemRevokedInvite.status, 401);

      streamB.abortClient();
      await streamB.closedPromise;
    } finally {
      await stack.close();
    }
  });
});
