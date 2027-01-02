import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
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

async function listen(app: ReturnType<typeof createApp>): Promise<string> {
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  const port = (app.address() as AddressInfo).port;
  return `http://127.0.0.1:${port}`;
}

describe("sesión SQLite ante reinicio del gateway", () => {
  it("la cookie de invitado y /v1/me siguen válidos tras cerrar y volver a abrir el mismo auth.db", async () => {
    const clock = manualClock(1_000_000);
    const mock = await startMock();
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-restart-"));
    const catalogPath = path.join(dir, "catalog.json");
    const authDbPath = path.join(dir, "auth.db");
    const config = loadConfig({
      BOOTLEAGUE_TOKEN: TOKEN,
      ACE_BASE: mock.url,
      CATALOG_PATH: catalogPath,
      BOOTLEAGUE_AUTH_DB: authDbPath,
      BOOTLEAGUE_SECURE_COOKIE: "false",
      NODE_ENV: "test",
    }, clock);

    const authStore = createAuthStore({ dbPath: authDbPath, clock });
    const first = createApp(config, { authStore, healthReportThrottleMs: 0 });
    const firstBase = await listen(first);

    try {
      const accRes = await fetch(`${firstBase}/v1/accounts`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ name: "Casa reinicio" }),
      });
      assert.equal(accRes.status, 201);
      const { account } = await accRes.json() as { account: { id: string } };
      const invRes = await fetch(`${firstBase}/v1/accounts/${account.id}/invites`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(invRes.status, 201);
      const invite = await invRes.json() as { token: string };
      const redeem = await fetch(`${firstBase}/v1/invites/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: firstBase,
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({ token: invite.token, name: "Movil" }),
      });
      assert.equal(redeem.status, 201);
      const sessionCookie = cookiePair(redeem, SESSION_COOKIE_NAME);
      assert.ok(sessionCookie);

      const meBefore = await fetch(`${firstBase}/v1/me`, { headers: { cookie: sessionCookie } });
      assert.equal(meBefore.status, 200);

      await first.shutdown();

      const refused = await fetch(`${firstBase}/v1/me`, { headers: { cookie: sessionCookie } }).then(
        (res) => res.status,
        () => 0,
      );
      assert.equal(refused, 0, "durante el apagado el puerto deja de aceptar; no hay 401 de aplicación");

      const authStore2 = createAuthStore({ dbPath: authDbPath, clock });
      const second = createApp(config, { authStore: authStore2, healthReportThrottleMs: 0 });
      const secondBase = await listen(second);
      try {
        const meAfter = await fetch(`${secondBase}/v1/me`, { headers: { cookie: sessionCookie } });
        assert.equal(meAfter.status, 200);
        const body = await meAfter.json() as { role: string };
        assert.equal(body.role, "lector");

        const caps = await fetch(`${secondBase}/v1/capabilities`);
        assert.equal(caps.status, 200);

        const logout = await fetch(`${secondBase}/v1/auth/logout`, {
          method: "POST",
          headers: {
            cookie: sessionCookie,
            origin: secondBase,
            "sec-fetch-site": "same-origin",
          },
        });
        assert.equal(logout.status, 200);
        const meRevoked = await fetch(`${secondBase}/v1/me`, { headers: { cookie: sessionCookie } });
        assert.equal(meRevoked.status, 401);
      } finally {
        await second.shutdown();
      }
    } finally {
      await mock.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
