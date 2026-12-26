export type PairingCodeResult = { code: string; expiresAt: string };

export function applyPairingCodeToDialog(
  dialogOpen: boolean,
  result: PairingCodeResult,
  hooks: {
    setCode: (code: string) => void;
    enableCopy: () => void;
    startCountdown: (expiresAt: string) => void;
  },
): void {
  if (!dialogOpen) return;
  hooks.setCode(result.code);
  hooks.enableCopy();
  hooks.startCountdown(result.expiresAt);
}

const MAX_SUGGESTED_NAME_LEN = 80;

/**
 * Sugiere un nombre descriptivo inicial para el dispositivo al emparejarlo
 * (mero metadato visual editable por el usuario).
 */
export function suggestDeviceName(userAgent?: string): string {
  const ua = (userAgent ?? (typeof navigator === "object" ? navigator.userAgent : "")).trim();
  if (!ua) return "Dispositivo";

  let os = "";
  if (/iPhone/i.test(ua)) os = "iPhone";
  else if (/iPad/i.test(ua)) os = "iPad";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/Windows/i.test(ua)) os = "Windows";
  else if (/Macintosh|Mac OS X/i.test(ua)) os = "macOS";
  else if (/CrOS/i.test(ua)) os = "ChromeOS";
  else if (/Linux/i.test(ua)) os = "Linux";

  let browser = "";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/i.test(ua)) browser = "Opera";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";
  else if (/CriOS\//i.test(ua) || /Chrome\//i.test(ua)) browser = "Chrome";
  else if (/Safari\//i.test(ua)) browser = "Safari";

  const label = os && browser
    ? `${os} · ${browser}`
    : os || browser || "Dispositivo";

  return label.slice(0, MAX_SUGGESTED_NAME_LEN);
}