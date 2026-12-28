import {
  hasEncodedTraversalOrDoubleSlash,
  isPlaylistPath,
  isSafeMediaPath,
  stripQueryAndHash,
} from "./paths.ts";

export type RewrittenPlaylist = {
  body: string;
  playlists: string[];
  segments: string[];
};

const PLAYLIST_URI_TAGS = ["#EXT-X-MEDIA:", "#EXT-X-I-FRAME-STREAM-INF:"];

export function rewritePlaylist(
  body: string,
  sessionId: string,
  playlistPath: string,
  engineOrigin = "http://engine.internal",
): RewrittenPlaylist {
  const origin = normalizeOrigin(engineOrigin);
  const base = new URL(playlistPath, origin);
  const playlists: string[] = [];
  const segments: string[] = [];
  let expectVariantPlaylist = false;

  const lines = body.split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("#")) {
      const upper = trimmed.toUpperCase();
      if (upper.startsWith("#EXT-X-STREAM-INF:")) {
        expectVariantPlaylist = true;
        return line;
      }
      const isPlaylistTag = PLAYLIST_URI_TAGS.some((tag) => upper.startsWith(tag));
      return line.replace(/URI="([^"]*)"/g, (_match, uri: string) => {
        const resolved = resolveEnginePath(uri, base, origin);
        if (!resolved) return `URI=""`;
        if (isPlaylistTag || isPlaylistPath(resolved)) {
          playlists.push(resolved);
        } else {
          segments.push(resolved);
        }
        return `URI="${mediaUrl(sessionId, resolved)}"`;
      });
    }
    if (!trimmed) return line;
    const isVariant = expectVariantPlaylist;
    expectVariantPlaylist = false;
    const resolved = resolveEnginePath(trimmed, base, origin);
    if (!resolved) return "# ruta externa omitida";
    if (isVariant || isPlaylistPath(resolved)) {
      playlists.push(resolved);
    } else {
      segments.push(resolved);
    }
    return mediaUrl(sessionId, resolved);
  });

  return {
    body: lines.join("\n"),
    playlists,
    segments,
  };
}

export function resolveEnginePath(ref: string, base: URL, engineOrigin?: string): string | null {
  const trimmed = ref.trim();
  if (!trimmed || trimmed.includes("\0") || trimmed.includes("\\")) return null;
  if (trimmed.startsWith("//")) return null;

  let rawPathPart: string;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    const httpMatch = /^https?:\/\/[^/?#]+(\/[^?#]*)?/i.exec(trimmed);
    if (!httpMatch) return null;
    rawPathPart = httpMatch[1] ?? "/";
    if (rawPathPart.includes("..")) return null;
  } else {
    rawPathPart = stripQueryAndHash(trimmed);
    if (rawPathPart.startsWith("/") && rawPathPart.includes("..")) return null;
  }

  if (hasEncodedTraversalOrDoubleSlash(rawPathPart)) return null;

  let url: URL;
  try {
    url = new URL(trimmed, base);
  } catch {
    return null;
  }
  const allowedOrigin = engineOrigin ? normalizeOrigin(engineOrigin) : base.origin;
  if (url.origin !== base.origin && url.origin !== allowedOrigin) return null;
  const normalized = url.pathname + url.search;
  if (!isSafeMediaPath(normalized)) return null;
  return normalized;
}

function normalizeOrigin(value: string): string {
  try {
    return new URL(value).origin;
  } catch {
    return "http://engine.internal";
  }
}

function mediaUrl(sessionId: string, path: string): string {
  return `/v1/hls/${sessionId}/media?path=${encodeURIComponent(path)}`;
}
