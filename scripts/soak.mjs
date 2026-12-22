/**
 * Prueba corta de resistencia contra mock-engine en proceso, con fallos opt-in.
 * Pensada para CI: segundos, sin Docker.
 */

const faultEnv = {
  MOCK_FAULT_MANIFEST_LATENCY_MS: "15",
  MOCK_FAULT_SEGMENT_LATENCY_MS: "10",
  MOCK_FAULT_STOP_LATENCY_MS: "5",
};

for (const [key, value] of Object.entries(faultEnv)) {
  process.env[key] = value;
}

const { startMock } = await import("../packages/mock-engine/src/server.ts");

const mock = await startMock();
const base = mock.url;
const cycles = 12;
const concurrency = 4;

function idFor(slot) {
  const hex = slot.toString(16).padStart(2, "0");
  return `0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a${hex}`.slice(0, 40);
}

async function oneCycle(slot) {
  const aceId = idFor(slot);
  const manifestUrl = `${base}/ace/manifest.m3u8?id=${aceId}&format=json&use_api_stop=1`;
  const opened = await fetch(manifestUrl);
  if (!opened.ok) throw new Error(`manifiesto ${opened.status}`);
  const payload = await opened.json();
  const playbackUrl = payload?.response?.playback_url;
  const commandUrl = payload?.response?.command_url;
  if (typeof playbackUrl !== "string" || typeof commandUrl !== "string") {
    throw new Error("respuesta de manifiesto incompleta");
  }
  const playlist = await (await fetch(playbackUrl)).text();
  if (!playlist.includes("#EXTM3U")) throw new Error("playlist sin EXTM3U");
  const segmentUrl = playlist.split("\n").find((line) => line.startsWith("http"));
  if (!segmentUrl) throw new Error("playlist sin segmento");
  const segment = await fetch(segmentUrl);
  if (!segment.ok) throw new Error(`segmento ${segment.status}`);
  const bytes = new Uint8Array(await segment.arrayBuffer());
  if (bytes[0] !== 0x47) throw new Error("segmento MPEG-TS inválido");
  const stop = await fetch(`${commandUrl}?method=stop`);
  if (!stop.ok) throw new Error(`stop ${stop.status}`);
}

const started = Date.now();
const tasks = [];
for (let index = 0; index < cycles; index += 1) {
  tasks.push(oneCycle(index));
  if (tasks.length >= concurrency || index === cycles - 1) {
    await Promise.all(tasks);
    tasks.length = 0;
  }
}

const active = mock.snapshot().active;
if (active.length !== 0) {
  throw new Error(`sesiones colgadas: ${active.join(",")}`);
}

await mock.close();

const elapsedMs = Date.now() - started;
if (elapsedMs > 20_000) {
  throw new Error(`soak demasiado lento: ${elapsedMs}ms`);
}

console.log(JSON.stringify({ ok: true, cycles, concurrency, elapsedMs }));