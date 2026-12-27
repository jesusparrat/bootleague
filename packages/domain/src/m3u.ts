import { suggestGroup } from "./group.ts";
import { normalizeAceId } from "./ids.ts";
import { detectQuality } from "./quality.ts";
import type { Quality, SourceKind } from "./types.ts";
import { isHlsPlaylistUrl, isVodUrl, normalizeHlsUrl } from "./urls.ts";

export type ParsedEntry = {
  name: string;
  group: string;
  /** Cadena vacía cuando kind === "hls". */
  aceId: string;
  kind?: SourceKind;
  hlsUrl?: string;
  quality: Quality | null;
  aliases: string[];
};

export type ParseM3uOptions = {
  /** Si es true, admite además canales HLS en directo (.m3u8 http/https sin credenciales). */
  allowHls?: boolean;
  /** Lista opcional de group-title permitidos (sin distinguir mayúsculas, tras trim). */
  groups?: readonly string[];
};

export type ParseResult = {
  entries: ParsedEntry[];
  skipped: number;
};

type Pending = {
  name: string;
  group: string;
  quality: Quality | null;
  tvgId: string;
};

const HEX_40_RE = /^[a-f0-9]{40}$/i;

export function parseM3u(text: string, options: ParseM3uOptions = {}): ParseResult {
  if (!text.includes("#EXTM3U")) {
    throw new Error("La lista no parece un m3u: falta #EXTM3U.");
  }

  const allowHls = options.allowHls === true;
  const allowedGroups = buildAllowedGroups(options.groups);
  const seenKeys = new Set<string>();
  const entries: ParsedEntry[] = [];
  let skipped = 0;
  let pending: Pending | null = null;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line === "#EXTM3U") continue;
    if (line.startsWith("#EXTINF:")) {
      pending = parseExtInf(line);
      continue;
    }
    if (line.startsWith("#")) continue;
    if (!pending) {
      skipped += 1;
      continue;
    }

    if (allowedGroups && !allowedGroups.has(pending.group.trim().toLowerCase())) {
      skipped += 1;
      pending = null;
      continue;
    }

    const aceId = normalizeAceId(line) ?? parseAceGetStreamId(line);
    if (aceId) {
      const dedupKey = `ace:${aceId}`;
      if (seenKeys.has(dedupKey)) {
        skipped += 1;
        pending = null;
        continue;
      }
      seenKeys.add(dedupKey);
      const aliases = [pending.name];
      if (pending.tvgId && pending.tvgId !== pending.name) aliases.push(pending.tvgId);
      entries.push({
        name: pending.name || `Canal ${aceId.slice(0, 6)}`,
        group: suggestGroup(pending.name, pending.group),
        aceId,
        quality: pending.quality,
        aliases,
      });
      pending = null;
      continue;
    }
    if (allowHls) {
      const hlsUrl = normalizeHlsUrl(line);
      if (hlsUrl && !isVodUrl(hlsUrl) && isHlsPlaylistUrl(hlsUrl)) {
        const dedupKey = `hls:${hlsUrl}`;
        if (seenKeys.has(dedupKey)) {
          skipped += 1;
          pending = null;
          continue;
        }
        seenKeys.add(dedupKey);
        const aliases = [pending.name];
        if (pending.tvgId && pending.tvgId !== pending.name) aliases.push(pending.tvgId);
        entries.push({
          name: pending.name || "Canal HLS",
          group: suggestGroup(pending.name, pending.group),
          aceId: "",
          kind: "hls",
          hlsUrl,
          quality: pending.quality,
          aliases,
        });
        pending = null;
        continue;
      }
    }
    skipped += 1;
    pending = null;
  }

  return { entries, skipped };
}

function buildAllowedGroups(groups?: readonly string[]): Set<string> | null {
  if (!groups || groups.length === 0) return null;
  const set = new Set<string>();
  for (const raw of groups) {
    const normalized = raw.trim().toLowerCase();
    if (normalized) set.add(normalized);
  }
  return set.size > 0 ? set : null;
}

/** Extrae el hash de 40 hex desde http(s)://.../ace/getstream?id=<40-hex>. */
function parseAceGetStreamId(line: string): string | null {
  let url: URL;
  try {
    url = new URL(line);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const pathname = url.pathname.toLowerCase().replace(/\/+$/, "");
  if (pathname !== "/ace/getstream" && !pathname.endsWith("/ace/getstream")) return null;
  const id = url.searchParams.get("id");
  if (!id || !HEX_40_RE.test(id)) return null;
  return id.toLowerCase();
}

function parseExtInf(line: string): Pending {
  const comma = line.lastIndexOf(",");
  const name = comma >= 0 ? line.slice(comma + 1).trim() : "";
  const attrs = comma >= 0 ? line.slice(0, comma) : line;
  const group = attr(attrs, "group-title");
  const tvgId = attr(attrs, "tvg-id");
  const quality = detectQuality(tvgId) ?? detectQuality(name);
  return { name, group, quality, tvgId };
}

function attr(source: string, key: string): string {
  const match = source.match(new RegExp(`${key}=["']([^"']*)["']`, "i"));
  return match?.[1]?.trim() ?? "";
}
