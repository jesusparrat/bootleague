import type { CapabilitiesResponse } from "@bootleague/domain";

export const DEFAULT_FAIL_CLOSED_CAPABILITIES: CapabilitiesResponse = {
  ingress: "public",
  inviteRedeem: true,
  deviceFlow: true,
  manualLogin: false,
  legacyPairing: false,
};

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

function parseSafePublicOrigin(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  if (hasControlChars(raw)) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || !/^https:\/\//i.test(trimmed) || /[?#\\@\s]/.test(trimmed)) {
    return undefined;
  }
  const withoutTrailingSlash = trimmed.endsWith("/") ? trimmed.slice(0, -1) : trimmed;
  if (withoutTrailingSlash.endsWith(":")) {
    return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== "https:"
      || parsed.username !== ""
      || parsed.password !== ""
      || !parsed.hostname
      || parsed.pathname !== "/"
      || parsed.search !== ""
      || parsed.hash !== ""
      || parsed.origin === "null"
    ) {
      return undefined;
    }
    if (parsed.port !== "") {
      const portNum = Number(parsed.port);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65_535) {
        return undefined;
      }
    }
    return parsed.origin;
  } catch {
    return undefined;
  }
}

export function parseCapabilities(raw: unknown): CapabilitiesResponse {
  if (!raw || typeof raw !== "object") return DEFAULT_FAIL_CLOSED_CAPABILITIES;
  const obj = raw as Record<string, unknown>;
  const ingress = obj.ingress === "admin" ? "admin" : "public";
  const caps: CapabilitiesResponse = {
    ingress,
    inviteRedeem: obj.inviteRedeem === true,
    deviceFlow: obj.deviceFlow === true,
    manualLogin: ingress === "admin" && obj.manualLogin === true,
    legacyPairing: false,
  };
  if (ingress === "admin") {
    const publicOrigin = parseSafePublicOrigin(obj.publicOrigin);
    if (publicOrigin) {
      caps.publicOrigin = publicOrigin;
    }
  }
  return caps;
}
