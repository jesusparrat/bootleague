import type { CapabilitiesResponse } from "@bootleague/domain";

export const DEFAULT_FAIL_CLOSED_CAPABILITIES: CapabilitiesResponse = {
  ingress: "public",
  inviteRedeem: true,
  deviceFlow: true,
  manualLogin: false,
  legacyPairing: false,
};

export function parseCapabilities(raw: unknown): CapabilitiesResponse {
  if (!raw || typeof raw !== "object") return DEFAULT_FAIL_CLOSED_CAPABILITIES;
  const obj = raw as Record<string, unknown>;
  const ingress = obj.ingress === "admin" ? "admin" : "public";
  return {
    ingress,
    inviteRedeem: obj.inviteRedeem === true,
    deviceFlow: obj.deviceFlow === true,
    manualLogin: ingress === "admin" && obj.manualLogin === true,
    legacyPairing: false,
  };
}
