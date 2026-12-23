import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CatalogError,
  channelSection,
  isHlsPlaylistUrl,
  isVodUrl,
  normalizeHlsUrl,
  normalizeHttpsUrl,
  parseCatalog,
  parseM3u,
  SECTIONS,
  SOURCE_KINDS,
} from "../src/index.ts";

const CH_1 = "11111111-1111-4111-8111-111111111111";
const CH_2 = "22222222-2222-4222-8222-222222222222";
const SRC_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SRC_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SYNTHETIC_ACE = "0123456789abcdef0123456789abcdef01234567";

describe("catalog-v2 tipos y compatibilidad v1", () => {
  it("expone SECTIONS y SOURCE_KINDS esperados", () => {
    assert.deepEqual(SECTIONS, ["sports", "tdt", "fast", "other"]);
    assert.deepEqual(SOURCE_KINDS, ["acestream", "hls"]);
  });

  it("carga intacto un catálogo v1 sin añadir propiedades opcionales", () => {
    const raw = {
      version: 1,
      channels: [
        {
          id: CH_1,
          name: "Canal Clasico",
          aliases: ["Clasico"],
          group: "General",
          broadcaster: null,
          sports: [],
        },
      ],
      sources: [
        {
          id: SRC_1,
          channelId: CH_1,
          acestreamId: SYNTHETIC_ACE,
          quality: "HD",
          label: "Principal",
          priority: 0,
          health: { checks: 2, ok: 1, lastOkAt: "2026-12-23T12:00:00.000Z" },
        },
      ],
      events: [],
    };
    const parsed = parseCatalog(raw);
    assert.deepEqual(parsed, raw);
    assert.equal("section" in parsed.channels[0]!, false);
    assert.equal("logoUrl" in parsed.channels[0]!, false);
    assert.equal("kind" in parsed.sources[0]!, false);
    assert.equal("hlsUrl" in parsed.sources[0]!, false);
    assert.equal("origin" in parsed.sources[0]!, false);
  });

  it("channelSection respeta section explícita, sports y nunca auto-clasifica como tdt", () => {
    assert.equal(channelSection({ section: "tdt", sports: ["football"] }), "tdt");
    assert.equal(channelSection({ section: "fast", sports: [] }), "fast");
    assert.equal(channelSection({ sports: ["f1"] }), "sports");
    assert.equal(channelSection({ sports: [] }), "other");
  });

  it("valida section y logoUrl en Channel (solo https sin credenciales)", () => {
    const ok = parseCatalog({
      version: 1,
      channels: [
        {
          id: CH_1,
          name: "Canal TDT",
          aliases: [],
          group: "TDT",
          broadcaster: null,
          sports: [],
          section: "tdt",
          logoUrl: "https://cdn.example.test/logos/canal.png",
        },
      ],
      sources: [],
      events: [],
    });
    assert.equal(ok.channels[0]?.section, "tdt");
    assert.equal(ok.channels[0]?.logoUrl, "https://cdn.example.test/logos/canal.png");

    assert.throws(
      () => parseCatalog({
        version: 1,
        channels: [{ id: CH_1, name: "Mal", aliases: [], group: "G", broadcaster: null, sports: [], section: "cine" }],
        sources: [],
        events: [],
      }),
      (err: unknown) => err instanceof CatalogError && err.code === "invalid",
    );

    assert.throws(
      () => parseCatalog({
        version: 1,
        channels: [{ id: CH_1, name: "HttpLogo", aliases: [], group: "G", broadcaster: null, sports: [], logoUrl: "http://cdn.example.test/logo.png" }],
        sources: [],
        events: [],
      }),
      (err: unknown) => err instanceof CatalogError && err.code === "invalid",
    );

    assert.throws(
      () => parseCatalog({
        version: 1,
        channels: [{ id: CH_1, name: "CredLogo", aliases: [], group: "G", broadcaster: null, sports: [], logoUrl: "https://user:pass@cdn.example.test/logo.png" }],
        sources: [],
        events: [],
      }),
      (err: unknown) => err instanceof CatalogError && err.code === "invalid",
    );
  });

  it("valida fuentes hls (acestreamId vacío permitido) y rechaza hls inválidas o credenciales", () => {
    const catalog = parseCatalog({
      version: 1,
      channels: [
        { id: CH_1, name: "Canal HLS", aliases: [], group: "TDT", broadcaster: null, sports: [], section: "tdt" },
        { id: CH_2, name: "Canal Ace", aliases: [], group: "Deportes", broadcaster: null, sports: ["football"] },
      ],
      sources: [
        {
          id: SRC_1,
          channelId: CH_1,
          acestreamId: "",
          kind: "hls",
          hlsUrl: "https://stream.example.test/live/index.m3u8",
          origin: "tdt",
          quality: "FHD",
          label: "Directo",
          priority: 0,
          health: { checks: 0, ok: 0, lastOkAt: null },
        },
        {
          id: SRC_2,
          channelId: CH_2,
          acestreamId: SYNTHETIC_ACE,
          kind: "acestream",
          origin: "icas",
          quality: "HD",
          label: "P2P",
          priority: 0,
          health: { checks: 0, ok: 0, lastOkAt: null },
        },
      ],
      events: [],
    });
    assert.equal(catalog.sources[0]?.kind, "hls");
    assert.equal(catalog.sources[0]?.acestreamId, "");
    assert.equal(catalog.sources[0]?.origin, "tdt");
    assert.equal(catalog.sources[1]?.kind, "acestream");
    assert.equal(catalog.sources[1]?.origin, "icas");

    // Falta hlsUrl
    assert.throws(
      () => parseCatalog({
        version: 1,
        channels: [{ id: CH_1, name: "Sin URL", aliases: [], group: "G", broadcaster: null, sports: [] }],
        sources: [{ id: SRC_1, channelId: CH_1, acestreamId: "", kind: "hls", quality: null, label: null, priority: 0, health: { checks: 0, ok: 0, lastOkAt: null } }],
        events: [],
      }),
      CatalogError,
    );

    // Credenciales embebidas en hlsUrl
    assert.throws(
      () => parseCatalog({
        version: 1,
        channels: [{ id: CH_1, name: "Creds", aliases: [], group: "G", broadcaster: null, sports: [] }],
        sources: [{ id: SRC_1, channelId: CH_1, acestreamId: "", kind: "hls", hlsUrl: "https://u:p@stream.example.test/live.m3u8", quality: null, label: null, priority: 0, health: { checks: 0, ok: 0, lastOkAt: null } }],
        events: [],
      }),
      CatalogError,
    );

    // Esquema distinto de http/https
    assert.throws(
      () => parseCatalog({
        version: 1,
        channels: [{ id: CH_1, name: "Rtmp", aliases: [], group: "G", broadcaster: null, sports: [] }],
        sources: [{ id: SRC_1, channelId: CH_1, acestreamId: "", kind: "hls", hlsUrl: "rtmp://stream.example.test/live", quality: null, label: null, priority: 0, health: { checks: 0, ok: 0, lastOkAt: null } }],
        events: [],
      }),
      CatalogError,
    );

    // Fuente acestream sigue exigiendo acestreamId válido
    assert.throws(
      () => parseCatalog({
        version: 1,
        channels: [{ id: CH_1, name: "Ace vacío", aliases: [], group: "G", broadcaster: null, sports: [] }],
        sources: [{ id: SRC_1, channelId: CH_1, acestreamId: "", quality: null, label: null, priority: 0, health: { checks: 0, ok: 0, lastOkAt: null } }],
        events: [],
      }),
      CatalogError,
    );
  });
});

describe("urls y parseM3u con allowHls", () => {
  it("normaliza y filtra URLs correctamente", () => {
    assert.equal(normalizeHttpsUrl("https://cdn.example.test/a.png"), "https://cdn.example.test/a.png");
    assert.equal(normalizeHttpsUrl("http://cdn.example.test/a.png"), null);
    assert.equal(normalizeHttpsUrl("https://u:p@cdn.example.test/a.png"), null);
    assert.equal(normalizeHlsUrl("http://live.example.test/a.m3u8"), "http://live.example.test/a.m3u8");
    assert.equal(normalizeHlsUrl("ftp://live.example.test/a.m3u8"), null);
    assert.equal(normalizeHlsUrl("https://u:p@live.example.test/a.m3u8"), null);

    assert.equal(isVodUrl("https://vod.example.test/movie.mp4?token=1"), true);
    assert.equal(isVodUrl("https://vod.example.test/clip.MKV"), true);
    assert.equal(isVodUrl("https://vod.example.test/clip.avi"), true);
    assert.equal(isVodUrl("https://vod.example.test/clip.mov"), true);
    assert.equal(isVodUrl("https://vod.example.test/clip.webm"), true);
    assert.equal(isVodUrl("https://live.example.test/index.m3u8"), false);

    assert.equal(isHlsPlaylistUrl("https://live.example.test/index.m3u8?x=1"), true);
    assert.equal(isHlsPlaylistUrl("https://live.example.test/index.ts"), false);
  });

  it("parseM3u mantiene el comportamiento por defecto y soporta allowHls filtrando VOD y credenciales", () => {
    const m3u = `#EXTM3U
#EXTINF:-1 group-title="Deportes",Canal Ace
acestream://${SYNTHETIC_ACE}
#EXTINF:-1 group-title="TDT",Canal Live HTTPS FHD
https://live.example.test/canal/index.m3u8
#EXTINF:-1 group-title="TDT",Canal Live HTTP
http://live.example.test/otro/master.m3u8
#EXTINF:-1 group-title="Cine",Pelicula MP4
https://vod.example.test/pelicula.mp4
#EXTINF:-1 group-title="Cine",Serie MKV
https://vod.example.test/serie.mkv
#EXTINF:-1 group-title="Cine",Clip MOV
https://vod.example.test/clip.mov
#EXTINF:-1 group-title="Cine",Clip WEBM
https://vod.example.test/clip.webm
#EXTINF:-1 group-title="Cine",Clip AVI
https://vod.example.test/clip.avi
#EXTINF:-1 group-title="Privado",Con Credenciales
https://usuario:clave@live.example.test/privado.m3u8
#EXTINF:-1 group-title="Otro",Esquema RTMP
rtmp://live.example.test/stream.m3u8
#EXTINF:-1 group-title="Otro",No Playlist
https://live.example.test/stream.ts
`;

    // Sin allowHls: solo Acestream
    const defaultResult = parseM3u(m3u);
    assert.equal(defaultResult.entries.length, 1);
    assert.equal(defaultResult.entries[0]?.aceId, SYNTHETIC_ACE);
    assert.equal(defaultResult.skipped, 10);

    // Con allowHls: Acestream + 2 HLS directos válidos
    const hlsResult = parseM3u(m3u, { allowHls: true });
    assert.equal(hlsResult.entries.length, 3);
    assert.equal(hlsResult.skipped, 8);
    assert.equal(hlsResult.entries[0]?.aceId, SYNTHETIC_ACE);
    assert.equal(hlsResult.entries[1]?.kind, "hls");
    assert.equal(hlsResult.entries[1]?.aceId, "");
    assert.equal(hlsResult.entries[1]?.hlsUrl, "https://live.example.test/canal/index.m3u8");
    assert.equal(hlsResult.entries[1]?.quality, "FHD");
    assert.equal(hlsResult.entries[2]?.kind, "hls");
    assert.equal(hlsResult.entries[2]?.hlsUrl, "http://live.example.test/otro/master.m3u8");
  });
});
