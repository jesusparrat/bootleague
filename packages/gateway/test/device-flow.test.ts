import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { startMock } from "../../mock-engine/src/server.ts";
import { SESSION_COOKIE_NAME } from "../src/auth.ts";
import { createAuthStore } from "../src/authStore.ts";
import { manualClock } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
import {
  DEVICE_FLOW_ALPHABET,
  generateDeviceUserCode,
  normalizeDeviceUserCode,
} from "../src/deviceFlow.ts";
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
  assert.ok(match, `falta cookie ${name}`);
  return match.split(";")[0]!;
}

async function startDeviceFlowStack(opts: {
  trustedProxyIps?: string;
  approveIpLimit?: number;
  approveCodeLimit?: number;
  maxDevicesPerAccount?: number;
} = {}) {
  const clock = manualClock(Date.parse("2026-12-29T01:00:00.000Z"));
  const mock = await startMock();
  const dir = await mkdtemp(path.join(tmpdir(), "bootleague-df-"));
  const catalogPath = path.join(dir, "catalog.json");
  const authDbPath = path.join(dir, "auth.db");
  const authStore = createAuthStore({ dbPath: authDbPath, clock });
  const config = loadConfig({
    BOOTLEAGUE_TOKEN: TOKEN,
    ACE_BASE: mock.url,
    CATALOG_PATH: catalogPath,
    BOOTLEAGUE_AUTH_DB: authDbPath,
    BOOTLEAGUE_SECURE_COOKIE: "false",
    TRUSTED_PROXY_IPS: opts.trustedProxyIps ?? "",
    DEVICE_FLOW_APPROVE_IP_RATE_LIMIT: String(opts.approveIpLimit ?? 5),
    DEVICE_FLOW_APPROVE_CODE_RATE_LIMIT: String(opts.approveCodeLimit ?? 5),
    MAX_DEVICES_PER_ACCOUNT: String(opts.maxDevicesPerAccount ?? 8),
    SESSION_VIEWER_GRACE_MS: "0",
    NODE_ENV: "test",
  }, clock);
  const deps: AppDeps = {
    authStore,
    enablePublicListener: true,
    healthReportThrottleMs: 0,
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
    authDbPath,
    adminBase,
    publicBase,
    async createFamilyCookie(accountName: string) {
      const acc = authStore.createAccount(accountName, new Date(clock.now()).toISOString());
      const inv = authStore.createInvite(
        acc.id,
        new Date(clock.now()).toISOString(),
        new Date(clock.now() + 72 * 3_600_000).toISOString(),
      );
      assert.equal(inv.ok, true);
      const res = await fetch(`${publicBase}/v1/invites/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: publicBase,
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({ token: inv.token, name: "Móvil Familiar" }),
      });
      assert.equal(res.status, 201);
      return {
        account: acc,
        cookie: cookiePairByName(extractCookies(res), SESSION_COOKIE_NAME),
      };
    },
    async close() {
      await app.shutdown();
      await mock.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

describe("Fase 3: Device Flow para vincular TV con código Base32", () => {
  it("genera códigos de 8 caracteres Base32 sin 0/O ni 1/I y normaliza guiones/minúsculas", () => {
    assert.equal(DEVICE_FLOW_ALPHABET.length, 32);
    for (const forbidden of ["0", "O", "1", "I"]) {
      assert.equal(DEVICE_FLOW_ALPHABET.includes(forbidden), false);
    }
    for (let i = 0; i < 40; i += 1) {
      const { normalized, formatted } = generateDeviceUserCode();
      assert.equal(normalized.length, 8);
      assert.match(formatted, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
      assert.equal(normalizeDeviceUserCode(formatted.toLowerCase()), normalized);
      assert.equal(normalizeDeviceUserCode(` ${formatted.slice(0, 4)} ${formatted.slice(5)} `), normalized);
    }
    assert.equal(normalizeDeviceUserCode("0000-0000"), null);
    assert.equal(normalizeDeviceUserCode("IIII-OOOO"), null);
    assert.equal(normalizeDeviceUserCode("1111-1111"), null);
    assert.equal(normalizeDeviceUserCode("ABCD"), null);
  });

  it("completa el ciclo TV start -> poll pending/slow_down -> PWA approve con cookie -> poll approved -> lector ligado a la cuenta y revocable en cascada", async () => {
    const stack = await startDeviceFlowStack();
    try {
      const { account, cookie } = await stack.createFamilyCookie("Casa Salón");
      const aceId = ace("7");
      await fetch(`${stack.adminBase}/v1/channels`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ name: "Deportes TV", group: "Deportes", acestreamId: aceId }),
      });

      // 1. TV inicia Device Flow en el listener público
      const startRes = await fetch(`${stack.publicBase}/v1/device-flow/start`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ deviceName: "Fire TV Cube" }),
      });
      assert.equal(startRes.status, 201);
      const started = await startRes.json() as {
        userCode: string;
        pollSecret: string;
        expiresAt: string;
        expiresInSec: number;
        intervalSec: number;
      };
      assert.match(started.userCode, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
      assert.equal(started.expiresInSec, 600);
      assert.equal(started.intervalSec, 5);
      assert.ok(started.pollSecret.length >= 40);

      // 2. Primer poll devuelve pending; un poll inmediato sin esperar devuelve 429 slow_down
      const poll1 = await fetch(`${stack.publicBase}/v1/device-flow/poll`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pollSecret: started.pollSecret }),
      });
      assert.equal(poll1.status, 200);
      assert.equal((await poll1.json() as { status: string }).status, "pending");

      const pollTooFast = await fetch(`${stack.publicBase}/v1/device-flow/poll`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pollSecret: started.pollSecret }),
      });
      assert.equal(pollTooFast.status, 429);
      assert.equal((await pollTooFast.json() as { code: string }).code, "slow_down");

      // 3. Aprobar sin CSRF en cookie -> 403
      const approveNoCsrf = await fetch(`${stack.publicBase}/v1/device-flow/approve`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ code: started.userCode }),
      });
      assert.equal(approveNoCsrf.status, 403);

      // 4. Familiar aprueba desde PWA (cookie + CSRF)
      const approveRes = await fetch(`${stack.publicBase}/v1/device-flow/approve`, {
        method: "POST",
        headers: {
          cookie,
          "content-type": "application/json",
          origin: stack.publicBase,
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({ code: started.userCode.toLowerCase(), deviceName: "TV Salón" }),
      });
      assert.equal(approveRes.status, 200);
      const approvedBody = await approveRes.json() as {
        ok: boolean;
        deviceId: string;
        deviceName: string;
        role: string;
        accountId: string;
      };
      assert.equal(approvedBody.ok, true);
      assert.equal(approvedBody.role, "lector");
      assert.equal(approvedBody.deviceName, "TV Salón");
      assert.equal(approvedBody.accountId, account.id);

      // 5. TV hace poll tras esperar 5 s -> recibe token de un solo uso
      stack.clock.advance(5_000);
      const pollApproved = await fetch(`${stack.publicBase}/v1/device-flow/poll`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pollSecret: started.pollSecret }),
      });
      assert.equal(pollApproved.status, 200);
      const polledBody = await pollApproved.json() as {
        status: string;
        token: string;
        deviceId: string;
        role: string;
        accountId: string;
      };
      assert.equal(polledBody.status, "approved");
      assert.equal(polledBody.role, "lector");
      assert.equal(polledBody.accountId, account.id);
      assert.ok(polledBody.token.length >= 40);

      // Segundo poll tras consumir -> 401 (entrega de un solo uso) y issued_token_enc IS NULL en SQLite
      const checkDb = new DatabaseSync(stack.authDbPath, { readOnly: true });
      try {
        const pendingTokens = checkDb
          .prepare("SELECT COUNT(*) AS n FROM device_flow_requests WHERE issued_token_enc IS NOT NULL")
          .get() as { n: number };
        assert.equal(pendingTokens.n, 0, "issued_token_enc debe limpiarse a NULL al consumirse");
      } finally {
        checkDb.close();
      }
      stack.clock.advance(5_000);
      const pollReplay = await fetch(`${stack.publicBase}/v1/device-flow/poll`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pollSecret: started.pollSecret }),
      });
      assert.equal(pollReplay.status, 401);

      // 6. La TV funciona como lector en público y nunca como admin
      const tvMe = await fetch(`${stack.publicBase}/v1/me`, {
        headers: { authorization: `Bearer ${polledBody.token}` },
      });
      assert.equal(tvMe.status, 200);
      assert.deepEqual(await tvMe.json(), {
        role: "lector",
        deviceId: polledBody.deviceId,
        accountId: account.id,
        accountName: "Casa Salón",
      });
      const tvAdminTry = await fetch(`${stack.adminBase}/v1/devices`, {
        headers: { authorization: `Bearer ${polledBody.token}` },
      });
      assert.equal(tvAdminTry.status, 403);

      // 7. Revocar la cuenta revoca la TV en cascada al instante
      const revokeAcc = await fetch(`${stack.adminBase}/v1/accounts/${account.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(revokeAcc.status, 200);
      const tvAfterRevoke = await fetch(`${stack.publicBase}/v1/catalog`, {
        headers: { authorization: `Bearer ${polledBody.token}` },
      });
      assert.equal(tvAfterRevoke.status, 401);
    } finally {
      await stack.close();
    }
  });

  it("caduca a los 10 min y aplica límite fail-closed por IP (/64 en IPv6) y por código incluso si acierta tras superarlo", async () => {
    const stack = await startDeviceFlowStack({
      trustedProxyIps: "127.0.0.1/32",
      approveIpLimit: 3,
      approveCodeLimit: 2,
    });
    try {
      const fam = await stack.createFamilyCookie("Familia Limite");
      const start1 = await (await fetch(`${stack.publicBase}/v1/device-flow/start`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.1" },
        body: JSON.stringify({}),
      })).json() as { userCode: string; pollSecret: string };

      // 1) Agotar límite por IP en un /64 con códigos erróneos distintos -> al 4.º intento bloquea incluso el código correcto
      const bogusCodes = ["AAAA-BBB2", "AAAA-BBB3", "AAAA-BBB4"];
      for (let i = 1; i <= 3; i += 1) {
        const res = await fetch(`${stack.publicBase}/v1/device-flow/approve`, {
          method: "POST",
          headers: {
            cookie: fam.cookie,
            "content-type": "application/json",
            origin: stack.publicBase,
            "sec-fetch-site": "same-origin",
            "x-forwarded-for": `2001:db8:beef:0042::${i}`,
          },
          body: JSON.stringify({ code: bogusCodes[i - 1] }),
        });
        assert.equal(res.status, 401);
      }
      const blockedByIp = await fetch(`${stack.publicBase}/v1/device-flow/approve`, {
        method: "POST",
        headers: {
          cookie: fam.cookie,
          "content-type": "application/json",
          origin: stack.publicBase,
          "sec-fetch-site": "same-origin",
          "x-forwarded-for": "2001:db8:beef:42::9999",
        },
        body: JSON.stringify({ code: start1.userCode }),
      });
      assert.equal(blockedByIp.status, 429);

      // 2) Agotar límite por código (limit=2) desde IPs distintas -> 3.er intento sobre ese código bloqueado con 429
      const targetCode = "ZZZZ-YYYY";
      for (let i = 1; i <= 2; i += 1) {
        const res = await fetch(`${stack.publicBase}/v1/device-flow/approve`, {
          method: "POST",
          headers: {
            cookie: fam.cookie,
            "content-type": "application/json",
            origin: stack.publicBase,
            "sec-fetch-site": "same-origin",
            "x-forwarded-for": `203.0.113.${20 + i}`,
          },
          body: JSON.stringify({ code: targetCode }),
        });
        assert.equal(res.status, 401);
      }
      const blockedByCode = await fetch(`${stack.publicBase}/v1/device-flow/approve`, {
        method: "POST",
        headers: {
          cookie: fam.cookie,
          "content-type": "application/json",
          origin: stack.publicBase,
          "sec-fetch-site": "same-origin",
          "x-forwarded-for": "203.0.113.99",
        },
        body: JSON.stringify({ code: targetCode }),
      });
      assert.equal(blockedByCode.status, 429);

      // 3) Caducidad exacta a los 10 min + 1 s -> poll devuelve 410 expired y approve devuelve 401
      stack.clock.advance(10 * 60 * 1_000 + 1_000);
      const expiredPoll = await fetch(`${stack.publicBase}/v1/device-flow/poll`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.1" },
        body: JSON.stringify({ pollSecret: start1.pollSecret }),
      });
      assert.equal(expiredPoll.status, 410);
      assert.equal((await expiredPoll.json() as { code: string }).code, "device_flow_expired");
    } finally {
      await stack.close();
    }
  });

  it("rechaza aprobación administrativa sin cuenta y vincula la TV a la cuenta elegida cuando se indica accountId", async () => {
    const stack = await startDeviceFlowStack();
    try {
      const started = await (await fetch(`${stack.adminBase}/v1/device-flow/start`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ deviceName: "TV Admin Test" }),
      })).json() as { userCode: string; pollSecret: string };

      // 1. El administrador maestro NO puede aprobar una TV sin cuenta (evita lectores públicos sin cuenta)
      const missingAccount = await fetch(`${stack.adminBase}/v1/device-flow/approve`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ code: started.userCode }),
      });
      assert.equal(missingAccount.status, 400);
      assert.equal((await missingAccount.json() as { code: string }).code, "account_required");

      // La solicitud sigue pending (no se creó ningún dispositivo huérfano)
      const stillPending = await fetch(`${stack.adminBase}/v1/device-flow/poll`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pollSecret: started.pollSecret }),
      });
      assert.equal(stillPending.status, 200);
      assert.equal((await stillPending.json() as { status: string }).status, "pending");

      // 2. Con una cuenta explícita activa, el admin sí aprueba la TV como lector ligado a esa cuenta
      const accRes = await fetch(`${stack.adminBase}/v1/accounts`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ name: "Cuenta Salón" }),
      });
      assert.equal(accRes.status, 201);
      const { account } = await accRes.json() as { account: { id: string } };

      const approved = await fetch(`${stack.adminBase}/v1/device-flow/approve`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ code: started.userCode, accountId: account.id }),
      });
      assert.equal(approved.status, 200);
      const approvedBody = await approved.json() as { role: string; accountId: string };
      assert.equal(approvedBody.role, "lector");
      assert.equal(approvedBody.accountId, account.id);

      stack.clock.advance(5_000);
      const polled = await (await fetch(`${stack.adminBase}/v1/device-flow/poll`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pollSecret: started.pollSecret }),
      })).json() as { status: string; token: string; role: string; accountId: string };
      assert.equal(polled.status, "approved");
      assert.equal(polled.role, "lector");
      assert.equal(polled.accountId, account.id);

      // Puede acceder al listener público, pero nunca a endpoints admin
      assert.equal(
        (await fetch(`${stack.publicBase}/v1/catalog`, { headers: { authorization: `Bearer ${polled.token}` } })).status,
        200,
      );
      assert.equal(
        (await fetch(`${stack.adminBase}/v1/accounts`, { headers: { authorization: `Bearer ${polled.token}` } })).status,
        403,
      );

      // Al revocar la cuenta elegida, la TV pierde inmediatamente el acceso público
      const rev = await fetch(`${stack.adminBase}/v1/accounts/${account.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(rev.status, 200);
      assert.equal(
        (await fetch(`${stack.publicBase}/v1/catalog`, { headers: { authorization: `Bearer ${polled.token}` } })).status,
        401,
      );
    } finally {
      await stack.close();
    }
  });

  it("limpia issued_token_enc de solicitudes aprobadas caducadas al ejecutar mantenimiento en startDeviceFlow", async () => {
    const stack = await startDeviceFlowStack();
    try {
      const fam = await stack.createFamilyCookie("Cuenta Caducada");
      const started = await (await fetch(`${stack.publicBase}/v1/device-flow/start`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.77" },
        body: JSON.stringify({ deviceName: "TV Abandonada" }),
      })).json() as { userCode: string; pollSecret: string };

      const approved = await fetch(`${stack.publicBase}/v1/device-flow/approve`, {
        method: "POST",
        headers: {
          cookie: fam.cookie,
          "content-type": "application/json",
          origin: stack.publicBase,
          "sec-fetch-site": "same-origin",
          "x-forwarded-for": "203.0.113.77",
        },
        body: JSON.stringify({ code: started.userCode }),
      });
      assert.equal(approved.status, 200);

      // Caduca tras 10 min + 1 s (antes de la poda de 1 hora): otro startDeviceFlow limpia issued_token_enc
      stack.clock.advance(10 * 60 * 1_000 + 1_000);
      const trigger = await fetch(`${stack.publicBase}/v1/device-flow/start`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.78" },
        body: JSON.stringify({ deviceName: "TV Nueva" }),
      });
      assert.equal(trigger.status, 201);

      const db = new DatabaseSync(stack.authDbPath, { readOnly: true });
      try {
        const row = db
          .prepare("SELECT status, issued_token_enc FROM device_flow_requests WHERE device_name = ?")
          .get("TV Abandonada") as { status: string; issued_token_enc: string | null } | undefined;
        assert.ok(row);
        assert.equal(row.status, "expired");
        assert.equal(row.issued_token_enc, null);
      } finally {
        db.close();
      }

      const pollAfter = await fetch(`${stack.publicBase}/v1/device-flow/poll`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.77" },
        body: JSON.stringify({ pollSecret: started.pollSecret }),
      });
      assert.equal(pollAfter.status, 410);
      assert.equal((await pollAfter.json() as { code: string }).code, "device_flow_expired");
    } finally {
      await stack.close();
    }
  });

  it("rechaza con 403 account_mismatch si un lector intenta aprobar una TV para otra cuenta", async () => {
    const stack = await startDeviceFlowStack();
    try {
      const famA = await stack.createFamilyCookie("Cuenta A");
      const famB = await stack.createFamilyCookie("Cuenta B");

      const started = await (await fetch(`${stack.publicBase}/v1/device-flow/start`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.88" },
        body: JSON.stringify({ deviceName: "TV Cross Account" }),
      })).json() as { userCode: string; pollSecret: string };

      const mismatch = await fetch(`${stack.publicBase}/v1/device-flow/approve`, {
        method: "POST",
        headers: {
          cookie: famA.cookie,
          "content-type": "application/json",
          origin: stack.publicBase,
          "sec-fetch-site": "same-origin",
          "x-forwarded-for": "203.0.113.88",
        },
        body: JSON.stringify({ code: started.userCode, accountId: famB.account.id }),
      });
      assert.equal(mismatch.status, 403);
      assert.equal((await mismatch.json() as { code: string }).code, "account_mismatch");

      const stillPending = await fetch(`${stack.publicBase}/v1/device-flow/poll`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.88" },
        body: JSON.stringify({ pollSecret: started.pollSecret }),
      });
      assert.equal(stillPending.status, 200);
      assert.equal((await stillPending.json() as { status: string }).status, "pending");
    } finally {
      await stack.close();
    }
  });
});
