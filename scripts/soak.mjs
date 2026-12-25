/**
 * Prueba corta de resistencia contra mock-engine + gateway reales en proceso,
 * con fallos opt-in. Pensada para CI: segundos, sin Docker.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const faultEnv = {
  MOCK_FAULT_MANIFEST_LATENCY_MS: "15",
  MOCK_FAULT_SEGMENT_LATENCY_MS: "10",
  MOCK_FAULT_STOP_LATENCY_MS: "5",
};

for (const [key, value] of Object.entries(faultEnv)) {
  process.env[key] = value;
}

const { startMock } = await import("../packages/mock-engine/src/server.ts");
const { loadConfig } = await import("../packages/gateway/src/config.ts");
const { createApp } = await import("../packages/gateway/src/server.ts");

const token = randomBytes(24).toString("hex");
const authHeaders = { authorization: `Bearer ${token}` };
const dir = await mkdtemp(path.join(tmpdir(), "bootleague-soak-"));
const mock = await startMock();
const config = loadConfig({
  BOOTLEAGUE_TOKEN: token,
  ACE_BASE: mock.url,
  CATALOG_PATH: path.join(dir, "catalog.json"),
  MAX_P2P_SESSIONS: "5",
  MAX_VIEWERS_PER_SESSION: "10",
  SESSION_TTL_MS: "120000",
  NODE_ENV: "test",
});
const gateway = createApp(config);
await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
const address = gateway.address();
if (!address || typeof address === "string") {
  throw new Error("no se pudo leer el puerto del gateway");
}
const base = `http://127.0.0.1:${address.port}`;

const cycles = 12;
const concurrency = 4;

function idFor(slot) {
  const hex = slot.toString(16).padStart(8, "0");
  return `${"0a".repeat(16)}${hex}`;
}

async function oneCycle(slot) {
  const aceId = idFor(slot);
  const opened = await fetch(`${base}/v1/sessions`, {
    method: "POST",
    headers: { ...authHeaders, "content-type": "application/json" },
    body: JSON.stringify({ aceId }),
  });
  if (!opened.ok) {
    throw new Error(`POST /v1/sessions (${aceId.slice(0, 8)}..${aceId.slice(-4)}) ${opened.status}`);
  }
  const setCookie = opened.headers.get("set-cookie") ?? "";
  const hlsCookie = setCookie.split(";")[0] ?? "";
  const session = await opened.json();
  if (!session?.sessionId || !session?.playbackId || !session?.manifestUrl) {
    throw new Error("respuesta de sesión incompleta");
  }
  const manifestRes = await fetch(`${base}${session.manifestUrl}`, {
    headers: hlsCookie ? { cookie: hlsCookie } : authHeaders,
  });
  if (!manifestRes.ok) {
    throw new Error(`index.m3u8 ${manifestRes.status}`);
  }
  const playlist = await manifestRes.text();
  if (!playlist.includes("#EXTM3U")) throw new Error("playlist sin EXTM3U");
  const mediaPath = playlist.split("\n").find((line) => line.startsWith("/v1/hls/"));
  if (!mediaPath) throw new Error("playlist sin segmento");
  const segment = await fetch(`${base}${mediaPath}`, {
    headers: hlsCookie ? { cookie: hlsCookie } : authHeaders,
  });
  if (!segment.ok) throw new Error(`segmento ${segment.status}`);
  const bytes = new Uint8Array(await segment.arrayBuffer());
  if (bytes[0] !== 0x47) throw new Error("segmento MPEG-TS inválido");
  const released = await fetch(
    `${base}/v1/sessions/${session.sessionId}/viewers/${session.playbackId}`,
    { method: "DELETE", headers: authHeaders },
  );
  if (!released.ok) throw new Error(`release ${released.status}`);
}

const started = Date.now();
try {
  const tasks = [];
  for (let index = 0; index < cycles; index += 1) {
    tasks.push(oneCycle(index));
    if (tasks.length >= concurrency || index === cycles - 1) {
      await Promise.all(tasks);
      tasks.length = 0;
    }
  }

  const statsRes = await fetch(`${base}/v1/stats`, { headers: authHeaders });
  if (!statsRes.ok) throw new Error(`stats ${statsRes.status}`);
  const statsBody = await statsRes.json();
  if (statsBody.activeSessions !== 0) {
    throw new Error(`sesiones activas en gateway: ${statsBody.activeSessions}`);
  }

  const active = mock.snapshot().active;
  if (active.length !== 0) {
    throw new Error(`sesiones colgadas en mock: ${active.join(",")}`);
  }
} finally {
  await gateway.shutdown();
  await mock.close();
  await rm(dir, { recursive: true, force: true });
}

const elapsedMs = Date.now() - started;
if (elapsedMs > 20_000) {
  throw new Error(`soak demasiado lento: ${elapsedMs}ms`);
}

console.log(JSON.stringify({ ok: true, cycles, concurrency, elapsedMs }));