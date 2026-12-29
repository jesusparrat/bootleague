import { randomBytes } from "node:crypto";

/**
 * Alfabeto Base32 de exactamente 32 símbolos sin caracteres ambiguos (sin 0/O ni 1/I).
 * 8 caracteres = 40 bits exactos de entropía, muestreo uniforme con `byte & 0x1f`.
 */
export const DEVICE_FLOW_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const DEVICE_FLOW_CODE_LENGTH = 8;
export const DEVICE_FLOW_TTL_MS = 10 * 60 * 1_000;
export const DEVICE_FLOW_POLL_INTERVAL_SEC = 5;
export const DEVICE_FLOW_MIN_POLL_INTERVAL_MS = 3_000;

const VALID_CHARS = new Set(DEVICE_FLOW_ALPHABET);

export function generateDeviceUserCode(): { normalized: string; formatted: string } {
  const bytes = randomBytes(DEVICE_FLOW_CODE_LENGTH);
  let normalized = "";
  for (let i = 0; i < DEVICE_FLOW_CODE_LENGTH; i += 1) {
    normalized += DEVICE_FLOW_ALPHABET[bytes[i]! & 0x1f];
  }
  return {
    normalized,
    formatted: formatDeviceUserCode(normalized),
  };
}

export function formatDeviceUserCode(normalized: string): string {
  return `${normalized.slice(0, 4)}-${normalized.slice(4, 8)}`;
}

/**
 * Normaliza un código introducido por el usuario: mayúsculas, sin espacios ni guiones,
 * y exige exactamente 8 caracteres válidos de DEVICE_FLOW_ALPHABET.
 */
export function normalizeDeviceUserCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().toUpperCase().replace(/[\s-]+/g, "");
  if (cleaned.length !== DEVICE_FLOW_CODE_LENGTH) return null;
  for (const ch of cleaned) {
    if (!VALID_CHARS.has(ch)) return null;
  }
  return cleaned;
}
