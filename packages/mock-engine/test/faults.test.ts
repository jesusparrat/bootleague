import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createMock, startMock } from "../src/server.ts";
import { emptyFaults, faultsFromEnv } from "../src/faults.ts";

const ENV_KEYS = [
  "MOCK_FAULT_MANIFEST_LATENCY_MS",
  "MOCK_FAULT_SEGMENT_LATENCY_MS",
  "MOCK_FAULT_MANIFEST_HTTP_STATUS",
  "MOCK_FAULT_SEGMENT_HTTP_STATUS",
  "MOCK_FAULT_STOP_LATENCY_MS",
  "MOCK_FAULT_STOP_HTTP_STATUS",
  "MOCK_FAULT_FROZEN_PLAYLIST_READS",
  "MOCK_FAULT_OMIT_EXTM3U_READS",
] as const;

function clearFaultEnv() {
  for (const key of ENV_KEYS) delete process.env[key];
}

afterEach(() => {
  clearFaultEnv();
});

function validId(suffix: string): string {
  const base = "fedcba9876543210fedcba9876543210fedcba98";
  return `${base.slice(0, 38)}${suffix}`;
}

describe("mock faults", () => {
  it("sin fallos sigue igual que antes", async () => {
    clearFaultEnv();
    assert.deepEqual(faultsFromEnv(), emptyFaults());
    const mock = await startMock({ envFaults: emptyFaults() });
    try {
      const id = "abcdeabcdeabcdeabcdeabcdeabcdeabcdeabcde";
      const opened = await fetch(`${mock.url}/ace/manifest.m3u8?id=${id}&format=json&use_api_stop=1`);
      const payload = await opened.json() as { response: { playback_url: string; command_url: string } };
      const playlist = await (await fetch(payload.response.playback_url)).text();
      assert.match(playlist, /#EXTM3U/);
      const segmentUrl = playlist.split("\n").find((line) => line.startsWith("http"));
      assert.ok(segmentUrl);
      const bytes = new Uint8Array(await (await fetch(segmentUrl)).arrayBuffer());
      assert.equal(bytes[0], 0x47);
      await fetch(`${payload.response.command_url}?method=stop`);
      assert.deepEqual(mock.snapshot().active, []);
    } finally {
      await mock.close();
    }
  });

  it("latencia en manifiesto por cabecera", async () => {
    const mock = await startMock({ envFaults: emptyFaults() });
    try {
      const id = validId("01");
      const start = Date.now();
      await fetch(`${mock.url}/ace/manifest.m3u8?id=${id}&format=json`, {
        headers: { "x-mock-fault-manifest-latency-ms": "80" },
      });
      assert.ok(Date.now() - start >= 70);
    } finally {
      await mock.close();
    }
  });

  it("503 en manifiesto no abre sesión nueva", async () => {
    const mock = await startMock({ envFaults: emptyFaults() });
    try {
      const id = validId("02");
      const response = await fetch(`${mock.url}/ace/manifest.m3u8?id=${id}&format=json`, {
        headers: { "x-mock-fault-manifest-http-status": "503" },
      });
      assert.equal(response.status, 503);
      assert.deepEqual(mock.snapshot().active, []);
    } finally {
      await mock.close();
    }
  });

  it("504 en segmento por query", async () => {
    const mock = await startMock({ envFaults: emptyFaults() });
    try {
      const id = validId("03");
      const opened = await fetch(`${mock.url}/ace/manifest.m3u8?id=${id}&format=json`);
      const payload = await opened.json() as { response: { playback_url: string } };
      const playlist = await (await fetch(payload.response.playback_url)).text();
      const segmentUrl = playlist.split("\n").find((line) => line.startsWith("http"));
      assert.ok(segmentUrl);
      const faulted = new URL(segmentUrl);
      faulted.searchParams.set("mock_fault_segment_http_status", "504");
      const segment = await fetch(faulted.toString());
      assert.equal(segment.status, 504);
    } finally {
      await mock.close();
    }
  });

  it("latencia en segmento por variable de entorno", async () => {
    const mock = await startMock({ envFaults: { ...emptyFaults(), segmentLatencyMs: 60 } });
    try {
      const id = validId("04");
      const opened = await fetch(`${mock.url}/ace/manifest.m3u8?id=${id}&format=json`);
      const payload = await opened.json() as { response: { playback_url: string } };
      const playlist = await (await fetch(payload.response.playback_url)).text();
      const segmentUrl = playlist.split("\n").find((line) => line.startsWith("http"));
      assert.ok(segmentUrl);
      const start = Date.now();
      await fetch(segmentUrl);
      assert.ok(Date.now() - start >= 50);
    } finally {
      await mock.close();
    }
  });

  it("stop con 503 deja la sesión activa", async () => {
    const mock = await startMock({ envFaults: emptyFaults() });
    try {
      const id = validId("05");
      const opened = await fetch(`${mock.url}/ace/manifest.m3u8?id=${id}&format=json`);
      const payload = await opened.json() as { response: { command_url: string } };
      const failed = await fetch(`${payload.response.command_url}?method=stop`, {
        headers: { "x-mock-fault-stop-http-status": "503" },
      });
      assert.equal(failed.status, 503);
      assert.deepEqual(mock.snapshot().active, [id]);
    } finally {
      await mock.close();
    }
  });

  it("latencia en stop", async () => {
    const mock = await startMock({ envFaults: emptyFaults() });
    try {
      const id = validId("06");
      const opened = await fetch(`${mock.url}/ace/manifest.m3u8?id=${id}&format=json`);
      const payload = await opened.json() as { response: { command_url: string } };
      const start = Date.now();
      await fetch(`${payload.response.command_url}?method=stop`, {
        headers: { "x-mock-fault-stop-latency-ms": "70" },
      });
      assert.ok(Date.now() - start >= 60);
      assert.deepEqual(mock.snapshot().active, []);
    } finally {
      await mock.close();
    }
  });

  it("playlist congelada repite el mismo cuerpo", async () => {
    const mock = await startMock({ envFaults: { ...emptyFaults(), frozenPlaylistReads: 2 } });
    try {
      const id = validId("07");
      const opened = await fetch(`${mock.url}/ace/manifest.m3u8?id=${id}&format=json`);
      const payload = await opened.json() as { response: { playback_url: string } };
      const first = await (await fetch(payload.response.playback_url)).text();
      await new Promise((resolve) => setTimeout(resolve, 30));
      const second = await (await fetch(payload.response.playback_url)).text();
      assert.equal(first, second);
      assert.match(first, /#EXTM3U/);
    } finally {
      await mock.close();
    }
  });

  it("omite EXTM3U durante N lecturas", async () => {
    const mock = await startMock({ envFaults: { ...emptyFaults(), omitExtM3uReads: 2 } });
    try {
      const id = validId("08");
      const opened = await fetch(`${mock.url}/ace/manifest.m3u8?id=${id}&format=json`);
      const payload = await opened.json() as { response: { playback_url: string } };
      const bad = await (await fetch(payload.response.playback_url)).text();
      assert.doesNotMatch(bad, /#EXTM3U/);
      const badAgain = await (await fetch(payload.response.playback_url)).text();
      assert.doesNotMatch(badAgain, /#EXTM3U/);
      const ok = await (await fetch(payload.response.playback_url)).text();
      assert.match(ok, /#EXTM3U/);
    } finally {
      await mock.close();
    }
  });

  it("aceId 11111111 conserva respuesta buscando", async () => {
    const mock = createMock({ envFaults: emptyFaults() });
    await new Promise<void>((resolve) => mock.server.listen(0, "127.0.0.1", resolve));
    const address = mock.server.address() as import("node:net").AddressInfo;
    const base = `http://127.0.0.1:${address.port}`;
    try {
      const id = "1111111111111111111111111111111111111111";
      const opened = await fetch(`${base}/ace/manifest.m3u8?id=${id}&format=json`);
      const payload = await opened.json() as { response: { playback_url: string } };
      const first = await (await fetch(payload.response.playback_url)).text();
      assert.equal(first, "buscando");
    } finally {
      await new Promise<void>((resolve, reject) => mock.server.close((error) => (error ? reject(error) : resolve())));
    }
  });
});