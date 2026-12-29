import type { IncomingMessage } from "node:http";
import { BlockList, isIP } from "node:net";

export type TrustedProxyMatcher = {
  readonly isEmpty: boolean;
  readonly entries: readonly string[];
  isTrusted(remoteAddress: string | null | undefined): boolean;
};

const MIN_IPV4_PREFIX = 8;
const MIN_IPV6_PREFIX = 32;
const MIN_IPV4_MAPPED_PREFIX = 96 + MIN_IPV4_PREFIX;

const IPV4_MAPPED_DOTTED = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i;
const IPV4_MAPPED_HEX = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i;

function ipv4FromHextets(hi: number, lo: number): string | null {
  if (!Number.isInteger(hi) || !Number.isInteger(lo) || hi < 0 || hi > 0xffff || lo < 0 || lo > 0xffff) {
    return null;
  }
  const a = (hi >> 8) & 0xff;
  const b = hi & 0xff;
  const c = (lo >> 8) & 0xff;
  const d = lo & 0xff;
  const candidate = `${a}.${b}.${c}.${d}`;
  return isIP(candidate) === 4 ? candidate : null;
}

function parseIpv4MappedHex(hiHex: string, loHex: string): string | null {
  return ipv4FromHextets(Number.parseInt(hiHex, 16), Number.parseInt(loHex, 16));
}

function extractIpv4MappedFromIpv6(ip: string): string | null {
  const hextets = expandIpv6Hextets(ip);
  if (!hextets) return null;
  if (
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0xffff
  ) {
    return ipv4FromHextets(hextets[6]!, hextets[7]!);
  }
  return null;
}

/**
 * Normaliza una IP IPv4 o IPv6 (incluyendo ::ffff:a.b.c.d, ::ffff:xxxx:yyyy y formas expandidas
 * equivalentes como 0:0:0:0:0:ffff:xxxx:yyyy) y devuelve null si no es una dirección IP válida.
 */
export function normalizeIpAddress(
  raw: string | null | undefined,
  opts: { allowZone?: boolean } = {},
): string | null {
  if (!raw) return null;
  let trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  const zoneIndex = trimmed.indexOf("%");
  if (zoneIndex !== -1) {
    if (!opts.allowZone) return null;
    trimmed = trimmed.slice(0, zoneIndex);
  }
  if (!trimmed) return null;

  const dotted = IPV4_MAPPED_DOTTED.exec(trimmed);
  if (dotted?.[1] && isIP(dotted[1]) === 4) {
    return dotted[1];
  }
  const hexMapped = IPV4_MAPPED_HEX.exec(trimmed);
  if (hexMapped?.[1] && hexMapped[2]) {
    const mapped = parseIpv4MappedHex(hexMapped[1], hexMapped[2]);
    if (mapped) return mapped;
  }

  const family = isIP(trimmed);
  if (family === 4) return trimmed;
  if (family === 6) {
    const mapped = extractIpv4MappedFromIpv6(trimmed);
    if (mapped) return mapped;
    return trimmed.toLowerCase();
  }
  return null;
}

function expandIpv6Hextets(ip: string): number[] | null {
  const lower = ip.toLowerCase();
  const doubleColonParts = lower.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const rawParts = side.split(":");
    const out: number[] = [];
    for (let i = 0; i < rawParts.length; i += 1) {
      const part = rawParts[i] ?? "";
      if (!part) return null;
      if (part.includes(".")) {
        if (i !== rawParts.length - 1 || isIP(part) !== 4) return null;
        const octets = part.split(".").map((n) => Number.parseInt(n, 10));
        if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
          return null;
        }
        out.push(((octets[0]! << 8) | octets[1]!), ((octets[2]! << 8) | octets[3]!));
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
        out.push(Number.parseInt(part, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSide(doubleColonParts[0] ?? "");
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSide(doubleColonParts[0] ?? "");
  const right = parseSide(doubleColonParts[1] ?? "");
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/**
 * Clave de rate limit por IP: dirección exacta en IPv4 y prefijo /64 normalizado en IPv6.
 */
export function normalizeRateLimitIpKey(rawIp: string): string {
  const normalized = normalizeIpAddress(rawIp, { allowZone: true });
  if (!normalized) return "unknown";
  if (isIP(normalized) === 4) return normalized;
  const hextets = expandIpv6Hextets(normalized);
  if (!hextets) return normalized;
  const prefix = hextets.slice(0, 4).map((h) => h.toString(16)).join(":");
  return `${prefix}::/64`;
}

export function parseTrustedProxyIps(raw: string | undefined): TrustedProxyMatcher {
  const entries = (raw ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

  if (entries.length === 0) {
    return {
      isEmpty: true,
      entries: [],
      isTrusted: () => false,
    };
  }

  const blockList = new BlockList();
  for (const entry of entries) {
    if (entry === "*") {
      throw new Error("TRUSTED_PROXY_IPS no admite *.");
    }
    const slashCount = entry.split("/").length - 1;
    if (slashCount > 1) {
      throw new Error(`TRUSTED_PROXY_IPS no válido: ${entry}`);
    }
    if (slashCount === 1) {
      const [rawAddr, rawPrefix] = entry.split("/");
      if (!rawAddr || !rawPrefix || !/^\d+$/.test(rawPrefix)) {
        throw new Error(`TRUSTED_PROXY_IPS no válido: ${entry}`);
      }
      const prefix = Number.parseInt(rawPrefix, 10);
      const rawFamily = isIP(rawAddr.trim());
      if (rawFamily === 0) {
        throw new Error(`TRUSTED_PROXY_IPS no válido: ${entry}`);
      }
      const normalized = normalizeIpAddress(rawAddr);
      if (!normalized) {
        throw new Error(`TRUSTED_PROXY_IPS no válido: ${entry}`);
      }
      const normalizedFamily = isIP(normalized);
      if (rawFamily === 4) {
        if (prefix < MIN_IPV4_PREFIX || prefix > 32) {
          throw new Error(
            `TRUSTED_PROXY_IPS no válido (prefijo IPv4 mínimo /${MIN_IPV4_PREFIX}): ${entry}`,
          );
        }
        blockList.addSubnet(normalized, prefix, "ipv4");
      } else if (normalizedFamily === 4) {
        // IPv4-mapped IPv6 subnet: exigir rango efectivo equivalente a IPv4 >= /8 (104..128)
        if (prefix < MIN_IPV4_MAPPED_PREFIX || prefix > 128) {
          throw new Error(
            `TRUSTED_PROXY_IPS no válido (prefijo IPv4-mapped mínimo /${MIN_IPV4_MAPPED_PREFIX}): ${entry}`,
          );
        }
        blockList.addSubnet(normalized, prefix - 96, "ipv4");
      } else {
        if (prefix < MIN_IPV6_PREFIX || prefix > 128) {
          throw new Error(
            `TRUSTED_PROXY_IPS no válido (prefijo IPv6 mínimo /${MIN_IPV6_PREFIX}): ${entry}`,
          );
        }
        // Rechazar cualquier subred IPv6 que cubra el espacio IPv4-mapped (::ffff:0:0/96)
        // con un prefijo más amplio que /104 (equivalente a IPv4 < /8), p.ej. ::/32 o ::/80.
        if (prefix < MIN_IPV4_MAPPED_PREFIX) {
          const probe = new BlockList();
          probe.addSubnet(normalized, prefix, "ipv6");
          if (
            probe.check("0:0:0:0:0:ffff:0:0", "ipv6") ||
            probe.check("0:0:0:0:0:ffff:ffff:ffff", "ipv6")
          ) {
            throw new Error(
              `TRUSTED_PROXY_IPS no válido (cubre espacio IPv4-mapped con prefijo menor que /${MIN_IPV4_MAPPED_PREFIX}): ${entry}`,
            );
          }
        }
        blockList.addSubnet(normalized, prefix, "ipv6");
      }
      continue;
    }

    const normalized = normalizeIpAddress(entry);
    if (!normalized) {
      throw new Error(`TRUSTED_PROXY_IPS no válido: ${entry}`);
    }
    const family = isIP(normalized);
    if (family === 4) {
      blockList.addAddress(normalized, "ipv4");
    } else if (family === 6) {
      blockList.addAddress(normalized, "ipv6");
    } else {
      throw new Error(`TRUSTED_PROXY_IPS no válido: ${entry}`);
    }
  }

  return {
    isEmpty: false,
    entries: Object.freeze([...entries]),
    isTrusted(remoteAddress) {
      const normalized = normalizeIpAddress(remoteAddress, { allowZone: true });
      if (!normalized) return false;
      const family = isIP(normalized);
      if (family === 4) return blockList.check(normalized, "ipv4");
      if (family === 6) return blockList.check(normalized, "ipv6");
      return false;
    },
  };
}

/**
 * Resuelve la IP real del cliente:
 * - Si el peer no pertenece a TRUSTED_PROXY_IPS, ignora X-Forwarded-For.
 * - Si el peer pertenece a TRUSTED_PROXY_IPS, recorre X-Forwarded-For de derecha
 *   a izquierda saltando proxies confiables y toma la primera IP sintácticamente válida.
 *   Si encuentra una entrada malformada, cae al remoteAddress normalizado.
 */
export function resolveClientIp(
  req: IncomingMessage,
  trustedProxies: TrustedProxyMatcher,
): string {
  const remote = normalizeIpAddress(req.socket.remoteAddress, { allowZone: true });
  if (!remote) return "unknown";
  if (!trustedProxies.isTrusted(remote)) return remote;

  const rawHeader = req.headers["x-forwarded-for"];
  const headerText = Array.isArray(rawHeader) ? rawHeader.join(",") : (rawHeader ?? "");
  if (!headerText.trim()) return remote;

  const hops = headerText.split(",");
  for (let i = hops.length - 1; i >= 0; i -= 1) {
    const candidate = normalizeIpAddress(hops[i], { allowZone: false });
    if (!candidate) return remote;
    if (!trustedProxies.isTrusted(candidate)) {
      return candidate;
    }
  }
  return remote;
}
