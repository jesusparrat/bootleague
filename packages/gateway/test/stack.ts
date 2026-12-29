import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { startMock, type MockSnapshot } from "../../mock-engine/src/server.ts";
import { manualClock } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
import { createApp } from "../src/server.ts";

export const TOKEN = "test-token-value";

export function ace(char: string): string {
  if (!/^[a-f0-9]$/.test(char)) throw new Error("char");
  return char.repeat(40);
}

export async function startStack(opts: {
  ttlMs?: number;
  hlsCookieTtlSec?: number;
  secureCookie?: "auto" | "true" | "false";
  maxSessions?: number;
  maxViewers?: number;
  maxSessionsPerDevice?: number;
  sessionOpenRateLimit?: number;
  sessionOpenRateWindowMs?: number;
  origins?: string;
  healthReportThrottleMs?: number;
  viewerGraceMs?: number;
} = {}) {
  const clock = manualClock(1_000_000);
  const mock = await startMock();
  const dir = await mkdtemp(path.join(tmpdir(), "bootleague-"));
  const catalogPath = path.join(dir, "catalog.json");
  const authDbPath = path.join(dir, "auth.db");
  const config = loadConfig({
    BOOTLEAGUE_TOKEN: TOKEN,
    ACE_BASE: mock.url,
    CATALOG_PATH: catalogPath,
    BOOTLEAGUE_AUTH_DB: authDbPath,
    SESSION_TTL_MS: String(opts.ttlMs ?? 300_000),
    HLS_COOKIE_TTL_SEC: String(opts.hlsCookieTtlSec ?? 14_400),
    BOOTLEAGUE_SECURE_COOKIE: opts.secureCookie ?? "auto",
    MAX_P2P_SESSIONS: String(opts.maxSessions ?? 5),
    MAX_VIEWERS_PER_SESSION: String(opts.maxViewers ?? 10),
    MAX_SESSIONS_PER_DEVICE: String(opts.maxSessionsPerDevice ?? 2),
    SESSION_OPEN_RATE_LIMIT: String(opts.sessionOpenRateLimit ?? 15),
    SESSION_OPEN_RATE_WINDOW_MS: String(opts.sessionOpenRateWindowMs ?? 60_000),
    BOOTLEAGUE_CORS_ORIGINS: opts.origins ?? "",
    SESSION_VIEWER_GRACE_MS: String(opts.viewerGraceMs ?? 0),
    NODE_ENV: "test",
  }, clock);
  const server = createApp(config, {
    healthReportThrottleMs: opts.healthReportThrottleMs ?? 0,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    clock,
    mock,
    base: `http://127.0.0.1:${port}`,
    catalogPath,
    authDbPath,
    shutdown: () => server.shutdown(),
    async close() {
      await server.shutdown();
      await mock.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export function headers(extra: Record<string, string> = {}): Record<string, string> {
  return { authorization: `Bearer ${TOKEN}`, ...extra };
}

export async function openSession(base: string, aceId: string) {
  const response = await fetch(`${base}/v1/sessions`, {
    method: "POST",
    headers: headers({ "content-type": "application/json" }),
    body: JSON.stringify({ aceId }),
  });
  const body = await response.json() as {
    sessionId: string;
    playbackId: string;
    manifestUrl: string;
    error?: string;
    code?: string;
  };
  return { response, body };
}

export async function stats(base: string) {
  const response = await fetch(`${base}/v1/stats`, { headers: headers() });
  return response.json() as Promise<{ activeSessions: number; sessions: { viewers: number; aceId: string }[] }>;
}

export function engineLeaked(snapshot: MockSnapshot, body: string): boolean {
  return body.includes(":6878") || body.includes("acestream");
}

/**
 * Crea un dispositivo lector ligado a una cuenta familiar activa usando Device Flow
 * (sustituye al emparejamiento legacy de 6 dígitos retirado en PR 1).
 */
export async function createLectorDeviceViaDeviceFlow(
  base: string,
  name = "Lector Test",
  adminToken = TOKEN,
): Promise<{ token: string; deviceId: string; accountId: string }> {
  const auth = { authorization: `Bearer ${adminToken}`, "content-type": "application/json" };
  const accRes = await fetch(`${base}/v1/accounts`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ name: `Cuenta ${name}` }),
  });
  if (accRes.status !== 201) {
    throw new Error(`No se pudo crear cuenta de test (${accRes.status})`);
  }
  const { account } = (await accRes.json()) as { account: { id: string } };

  const startRes = await fetch(`${base}/v1/device-flow/start`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ deviceName: name }),
  });
  if (startRes.status !== 201) {
    throw new Error(`No se pudo iniciar device-flow (${startRes.status})`);
  }
  const started = (await startRes.json()) as { userCode: string; pollSecret: string };

  const approveRes = await fetch(`${base}/v1/device-flow/approve`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ code: started.userCode, accountId: account.id, deviceName: name }),
  });
  if (approveRes.status !== 200) {
    throw new Error(`No se pudo aprobar device-flow (${approveRes.status})`);
  }

  const pollRes = await fetch(`${base}/v1/device-flow/poll`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pollSecret: started.pollSecret }),
  });
  if (pollRes.status !== 200) {
    throw new Error(`No se pudo recoger token device-flow (${pollRes.status})`);
  }
  const polled = (await pollRes.json()) as { status: string; token: string; deviceId: string; accountId: string };
  return { token: polled.token, deviceId: polled.deviceId, accountId: polled.accountId };
}
