const ENCODED_TRAVERSAL = /%(?:2e|2f|5c)/i;
const DOUBLE_ENCODED = /%25/i;
const BLOCKED_MEDIA_PREFIXES = [
  "/ace/manifest.m3u8",
  "/ace/cmd",
  "/ace/stat",
  "/webui",
];

export function stripQueryAndHash(raw: string): string {
  return raw.split("?")[0]?.split("#")[0] ?? "";
}

export function hasEncodedTraversalOrDoubleSlash(pathPart: string): boolean {
  if (!pathPart || pathPart.includes("\0") || pathPart.includes("\\")) return true;
  if (pathPart.includes("//")) return true;
  if (ENCODED_TRAVERSAL.test(pathPart) || DOUBLE_ENCODED.test(pathPart)) return true;
  return false;
}

export function isSafeEnginePath(path: string): boolean {
  if (!path || path.includes("\0") || path.includes("\\")) return false;
  const pathPart = stripQueryAndHash(path);
  if (!pathPart.startsWith("/ace/") && !pathPart.startsWith("/content/")) return false;
  if (pathPart.includes("..")) return false;
  if (hasEncodedTraversalOrDoubleSlash(pathPart)) return false;
  return true;
}

export function isSafeCommandPath(rawPath: string): boolean {
  if (!rawPath || rawPath.includes("\0") || rawPath.includes("\\")) return false;
  const pathPart = stripQueryAndHash(rawPath);
  if (!pathPart.startsWith("/ace/cmd/")) return false;
  if (pathPart.includes("..") || hasEncodedTraversalOrDoubleSlash(pathPart)) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawPath, "http://engine.internal");
  } catch {
    return false;
  }
  if (parsed.origin !== "http://engine.internal") return false;
  const normalized = parsed.pathname;
  if (!normalized.startsWith("/ace/cmd/") || normalized.length <= "/ace/cmd/".length) return false;
  if (normalized.includes("..") || hasEncodedTraversalOrDoubleSlash(normalized)) return false;
  return true;
}

export function isSafeMediaPath(rawPath: string): boolean {
  if (!rawPath || rawPath.includes("\0") || rawPath.includes("\\")) return false;
  const pathPart = stripQueryAndHash(rawPath);
  if (!isSafeEnginePath(pathPart)) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawPath, "http://engine.internal");
  } catch {
    return false;
  }
  if (parsed.origin !== "http://engine.internal") return false;
  const normalized = parsed.pathname;
  if (!isSafeEnginePath(normalized)) return false;
  const lower = normalized.toLowerCase();
  for (const prefix of BLOCKED_MEDIA_PREFIXES) {
    if (lower === prefix || lower.startsWith(`${prefix}/`)) return false;
  }
  return true;
}

export function isPlaylistPath(mediaPath: string): boolean {
  const pathPart = (mediaPath.split("?")[0] ?? "").toLowerCase();
  return pathPart.endsWith(".m3u8") || pathPart.endsWith(".m3u");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID.test(value);
}
