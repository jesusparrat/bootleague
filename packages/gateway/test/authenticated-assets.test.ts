import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { startMock } from "../../mock-engine/src/server.ts";
import { SESSION_COOKIE_NAME } from "../src/auth.ts";
import { createAuthStore } from "../src/authStore.ts";
import { manualClock } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
import { createApp } from "../src/server.ts";
import { TOKEN } from "./stack.ts";

function cookiePair(res: Response, name: string): string | null {
  const getSetCookie = (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  const cookies = typeof getSetCookie === "function"
    ? getSetCookie.call(res.headers)
    : [res.headers.get("set-cookie") ?? ""];
  const match = cookies.find((cookie) => cookie.startsWith(`${name}=`));
  return match ? match.split(";")[0]! : null;
}

async function startAssetStack() {
  const clock = manualClock(1_000_000);
  const mock = await startMock();
  const dir = await mkdtemp(path.join(tmpdir(), "bootleague-auth-assets-"));
  const webRoot = path.join(dir, "public");
  await mkdir(path.join(webRoot, "assets", "app"), { recursive: true });
  await writeFile(path.join(webRoot, "index.html"), "<!doctype html><html><body>BootLeague PWA</body></html>");
  await writeFile(path.join(webRoot, "assets", "index.js"), "console.log('landing');");
  await writeFile(
    path.join(webRoot, "assets", "app", "authenticated-app.js"),
    "console.log('Agenda Admin Futbol .m3u');",
  );
  const catalogPath = path.join(dir, "catalog.json");
  const authDbPath = path.join(dir, "auth.db");
  const authStore = createAuthStore({ dbPath: authDbPath, clock });
  const config = loadConfig({
    BOOTLEAGUE_TOKEN: TOKEN,
    ACE_BASE: mock.url,
    CATALOG_PATH: catalogPath,
    BOOTLEAGUE_AUTH_DB: authDbPath,
    BOOTLEAGUE_SECURE_COOKIE: "false",
    WEB_ROOT: webRoot,
    NODE_ENV: "test",
  }, clock);
  const app = createApp(config, {
    authStore,
    enablePublicListener: true,
    healthReportThrottleMs: 0,
  });
  assert.ok(app.publicServer);
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  await new Promise<void>((resolve) => app.publicServer!.listen(0, "127.0.0.1", resolve));
  const adminPort = (app.address() as AddressInfo).port;
  const publicPort = (app.publicServer.address() as AddressInfo).port;
  return {
    authStore,
    clock,
    adminBase: `http://127.0.0.1:${adminPort}`,
    publicBase: `http://127.0.0.1:${publicPort}`,
    createFamilyLector(name: string) {
      const nowIso = new Date(clock.now()).toISOString();
      const account = authStore.createAccount(`Cuenta ${name}`, nowIso);
      return authStore.createLectorDevice(name, nowIso, account.id);
    },
    async close() {
      await app.shutdown();
      await mock.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

describe("chunks autenticados de la PWA", () => {
  it("sin sesión el chunk autenticado responde 401 y la landing sigue pública", async () => {
    const stack = await startAssetStack();
    try {
      const landing = await fetch(`${stack.publicBase}/`);
      assert.equal(landing.status, 200);
      assert.match(await landing.text(), /BootLeague PWA/);

      const publicJs = await fetch(`${stack.publicBase}/assets/index.js`);
      assert.equal(publicJs.status, 200);

      const denied = await fetch(`${stack.publicBase}/assets/app/authenticated-app.js`);
      assert.equal(denied.status, 401);
      assert.equal(denied.headers.get("cache-control"), "no-store");
    } finally {
      await stack.close();
    }
  });

  it("con Bearer de lector o cookie de sesión el chunk autenticado responde 200", async () => {
    const stack = await startAssetStack();
    try {
      const lector = stack.createFamilyLector("Salon");
      const withBearer = await fetch(`${stack.publicBase}/assets/app/authenticated-app.js`, {
        headers: { authorization: `Bearer ${lector.token}` },
      });
      assert.equal(withBearer.status, 200);
      assert.match(await withBearer.text(), /Agenda/);
      assert.equal(withBearer.headers.get("cache-control"), "private, no-store");

      const accRes = await fetch(`${stack.adminBase}/v1/accounts`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ name: "Casa Cookie" }),
      });
      assert.equal(accRes.status, 201);
      const { account } = await accRes.json() as { account: { id: string } };
      const invRes = await fetch(`${stack.adminBase}/v1/accounts/${account.id}/invites`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(invRes.status, 201);
      const invite = await invRes.json() as { token: string };
      const redeem = await fetch(`${stack.publicBase}/v1/invites/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: stack.publicBase,
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({ token: invite.token, name: "Movil" }),
      });
      assert.equal(redeem.status, 201);
      const sessionCookie = cookiePair(redeem, SESSION_COOKIE_NAME);
      assert.ok(sessionCookie);

      const withCookie = await fetch(`${stack.publicBase}/assets/app/authenticated-app.js`, {
        headers: { cookie: sessionCookie },
      });
      assert.equal(withCookie.status, 200);
    } finally {
      await stack.close();
    }
  });

  it("el Bearer maestro no abre chunks autenticados en el listener público", async () => {
    const stack = await startAssetStack();
    try {
      const denied = await fetch(`${stack.publicBase}/assets/app/authenticated-app.js`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(denied.status, 401);
    } finally {
      await stack.close();
    }
  });
});
