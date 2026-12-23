const VOD_EXT = /\.(mp4|mkv|avi|mov|webm)$/i;
const HLS_EXT = /\.m3u8$/i;

function parseAbsoluteUrl(input: string): URL | null {
  try {
    return new URL(input.trim());
  } catch {
    return null;
  }
}

function hasCredentials(url: URL): boolean {
  return url.username !== "" || url.password !== "";
}

/** Valida una URL https:// absoluta sin credenciales embebidas. */
export function normalizeHttpsUrl(input: string): string | null {
  const url = parseAbsoluteUrl(input);
  if (!url || url.protocol !== "https:" || hasCredentials(url)) return null;
  return url.toString();
}

/** Valida una URL http:// o https:// absoluta sin credenciales embebidas. */
export function normalizeHlsUrl(input: string): string | null {
  const url = parseAbsoluteUrl(input);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:") || hasCredentials(url)) {
    return null;
  }
  return url.toString();
}

/** Detecta extensiones VOD evidentes en la ruta de una URL. */
export function isVodUrl(input: string): boolean {
  const url = parseAbsoluteUrl(input);
  const path = url ? url.pathname : input.split(/[?#]/)[0] ?? "";
  return VOD_EXT.test(path);
}

/** Comprueba que la ruta de una URL termina en .m3u8. */
export function isHlsPlaylistUrl(input: string): boolean {
  const url = parseAbsoluteUrl(input);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:") || hasCredentials(url)) {
    return false;
  }
  return HLS_EXT.test(url.pathname);
}
