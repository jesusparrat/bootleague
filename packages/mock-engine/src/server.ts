import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import {
  applyLatency,
  emptyFaults,
  faultsFromEnv,
  resolveFaults,
  type FaultSnapshot,
} from "./faults.ts";

export type MockSnapshot = {
  active: string[];
  opens: { aceId: string; useApiStop: boolean }[];
  stops: { aceId: string }[];
};

type Stream = {
  aceId: string;
  token: string;
  playlistReads: number;
  frozenPlaylistBody?: string;
  faultPlaylistReads: number;
};

const defaultFixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures");

export function createMock(opts: { fixturesDir?: string; envFaults?: FaultSnapshot } = {}) {
  const fixturesDir = opts.fixturesDir ?? process.env.FIXTURES_DIR ?? defaultFixtures;
  const envFaults = opts.envFaults ?? faultsFromEnv();
  const segments = [
    readFileSync(path.join(fixturesDir, "seg0.ts")),
    readFileSync(path.join(fixturesDir, "seg1.ts")),
  ];
  const streams = new Map<string, Stream>();
  const opens: { aceId: string; useApiStop: boolean }[] = [];
  const stops: { aceId: string }[] = [];
  const startedAt = Date.now();

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://mock.local");
    void handle(req, res, url).catch((error) => {
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "text/plain" });
      }
      res.end(error instanceof Error ? error.message : "error");
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse, url: URL) {
    const faults = resolveFaults(req, url, envFaults);
    try {
      await route(req, res, url, faults);
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "text/plain" });
      }
      res.end(error instanceof Error ? error.message : "error");
    }
  }

  async function route(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    faults: FaultSnapshot,
  ) {
    if (req.method === "GET" && url.pathname === "/webui/api/service") {
      json(res, 200, { error: null, result: { platform: "mock", version: "mock-1", code: 1 } });
      return;
    }
    if (req.method === "GET" && url.pathname === "/ace/manifest.m3u8") {
      await applyLatency(faults.manifestLatencyMs);
      if (faults.manifestHttpStatus !== null) {
        res.writeHead(faults.manifestHttpStatus, { "cache-control": "no-store" });
        res.end();
        return;
      }
      const aceId = (url.searchParams.get("id") ?? "").toLowerCase();
      if (!/^[a-f0-9]{40}$/.test(aceId)) {
        json(res, 400, { error: "id", response: null });
        return;
      }
      const stream = openStream(aceId, url.searchParams.get("use_api_stop") === "1");
      const host = req.headers.host ?? "127.0.0.1";
      json(res, 200, {
        error: null,
        response: {
          playback_url: `http://${host}/ace/m/${aceId}/${stream.token}.m3u8`,
          stat_url: `http://${host}/ace/stat/${aceId}/${stream.token}`,
          command_url: `http://${host}/ace/cmd/${aceId}/${stream.token}`,
          infohash: aceId,
          playback_session_id: stream.token,
          is_live: 1,
        },
      });
      return;
    }
    const playlist = /^\/ace\/m\/([a-f0-9]{40})\/([a-f0-9]+)\.m3u8$/.exec(url.pathname);
    if (req.method === "GET" && playlist) {
      const stream = streams.get(playlist[1] ?? "");
      if (!stream || stream.token !== playlist[2]) {
        res.writeHead(404);
        res.end();
        return;
      }
      stream.playlistReads += 1;
      if (stream.aceId.startsWith("11111111") && stream.playlistReads <= 2) {
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
        res.end("buscando");
        return;
      }
      const host = req.headers.host ?? "127.0.0.1";
      const body = playlistBody(stream, host, faults);
      res.writeHead(200, {
        "content-type": "application/vnd.apple.mpegurl",
        "cache-control": "no-store",
      });
      res.end(body);
      return;
    }
    const segment = /^\/ace\/c\/([a-f0-9]{40})\/(\d+)\.ts$/.exec(url.pathname);
    if (req.method === "GET" && segment) {
      await applyLatency(faults.segmentLatencyMs);
      if (faults.segmentHttpStatus !== null) {
        res.writeHead(faults.segmentHttpStatus, { "cache-control": "no-store" });
        res.end();
        return;
      }
      const stream = streams.get(segment[1] ?? "");
      if (!stream) {
        res.writeHead(404);
        res.end();
        return;
      }
      const index = Number(segment[2]) % 2;
      const body = segments[index] ?? segments[0];
      const rangeHeader = typeof req.headers.range === "string" ? req.headers.range : "";
      const rangeMatch = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim());
      if (rangeMatch) {
        const start = Number(rangeMatch[1]);
        const end = rangeMatch[2] ? Math.min(Number(rangeMatch[2]), body.length - 1) : body.length - 1;
        if (start < body.length && start <= end) {
          const slice = body.subarray(start, end + 1);
          res.writeHead(206, {
            "content-type": "video/mp2t",
            "content-length": slice.length,
            "content-range": `bytes ${start}-${end}/${body.length}`,
            "accept-ranges": "bytes",
            "cache-control": "no-store",
          });
          res.end(slice);
          return;
        }
      }
      res.writeHead(200, {
        "content-type": "video/mp2t",
        "content-length": body.length,
        "accept-ranges": "bytes",
        "cache-control": "no-store",
      });
      res.end(body);
      return;
    }
    const command = /^\/ace\/cmd\/([a-f0-9]{40})\/([a-f0-9]+)$/.exec(url.pathname);
    if (req.method === "GET" && command && url.searchParams.get("method") === "stop") {
      await applyLatency(faults.stopLatencyMs);
      const stream = streams.get(command[1] ?? "");
      if (stream && stream.token === command[2]) {
        if (faults.stopHttpStatus !== null) {
          res.writeHead(faults.stopHttpStatus, { "cache-control": "no-store" });
          res.end();
          return;
        }
        streams.delete(stream.aceId);
        stops.push({ aceId: stream.aceId });
      }
      json(res, 200, { response: "ok", error: null });
      return;
    }
    const stat = /^\/ace\/stat\/([a-f0-9]{40})\/([a-f0-9]+)$/.exec(url.pathname);
    if (req.method === "GET" && stat) {
      const stream = streams.get(stat[1] ?? "");
      if (!stream || stream.token !== stat[2]) {
        json(res, 404, { error: "no session", response: null });
        return;
      }
      json(res, 200, { error: null, response: { status: "dl", peers: 1, downloaded: 1 } });
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("no");
  }

  function playlistBody(stream: Stream, host: string, faults: FaultSnapshot): string {
    if (faults.frozenPlaylistReads > 0 && stream.faultPlaylistReads < faults.frozenPlaylistReads) {
      stream.faultPlaylistReads += 1;
      if (!stream.frozenPlaylistBody) {
        stream.frozenPlaylistBody = livePlaylist(host, stream.aceId, startedAt);
      }
      return stream.frozenPlaylistBody;
    }
    if (faults.omitExtM3uReads > 0 && stream.faultPlaylistReads < faults.omitExtM3uReads) {
      stream.faultPlaylistReads += 1;
      const full = livePlaylist(host, stream.aceId, startedAt);
      return full.split("\n").filter((line) => line !== "#EXTM3U").join("\n");
    }
    return livePlaylist(host, stream.aceId, startedAt);
  }

  function openStream(aceId: string, useApiStop: boolean): Stream {
    const existing = streams.get(aceId);
    if (existing) return existing;
    const stream: Stream = {
      aceId,
      token: randomBytes(8).toString("hex"),
      playlistReads: 0,
      faultPlaylistReads: 0,
    };
    streams.set(aceId, stream);
    opens.push({ aceId, useApiStop });
    return stream;
  }

  return {
    server,
    snapshot(): MockSnapshot {
      return {
        active: [...streams.keys()],
        opens: opens.map((item) => ({ ...item })),
        stops: stops.map((item) => ({ ...item })),
      };
    },
    envFaults: envFaults ?? emptyFaults(),
  };
}

export async function startMock(opts: { fixturesDir?: string; envFaults?: FaultSnapshot } = {}) {
  const mock = createMock(opts);
  await new Promise<void>((resolve) => mock.server.listen(0, "127.0.0.1", resolve));
  const address = mock.server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    port: address.port,
    snapshot: () => mock.snapshot(),
    close() {
      return new Promise<void>((resolve, reject) => {
        mock.server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

function livePlaylist(host: string, infohash: string, startedAt: number): string {
  const seq = Math.floor((Date.now() - startedAt) / 2_000);
  const lines = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    "#EXT-X-TARGETDURATION:2",
    `#EXT-X-MEDIA-SEQUENCE:${seq}`,
  ];
  for (let offset = 0; offset < 3; offset += 1) {
    const number = seq + offset;
    lines.push("#EXTINF:2.000,", `http://${host}/ace/c/${infohash}/${number}.ts`);
  }
  return `${lines.join("\n")}\n`;
}

function json(res: ServerResponse, status: number, body: unknown) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(data),
    "cache-control": "no-store",
  });
  res.end(data);
}