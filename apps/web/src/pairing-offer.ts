import { pairingShareUrl, shareUrlContainsToken } from "./pairing-link.ts";
import { qrSvg } from "./qr-svg.ts";

export type PairingOfferTargets = {
  codeEl: HTMLElement;
  qrEl: HTMLElement;
  linkEl: HTMLElement;
};

export function paintPairingOffer(
  targets: PairingOfferTargets,
  origin: string,
  code: string,
  tokenGuard = "",
): string {
  const url = pairingShareUrl(origin, code);
  if (shareUrlContainsToken(url, tokenGuard) || /[?&](token|access_token|api_key|apikey)=/i.test(url)) {
    throw new Error("El enlace de vinculación no puede llevar la clave.");
  }
  targets.codeEl.textContent = code;
  targets.qrEl.hidden = false;
  targets.qrEl.innerHTML = qrSvg(url, { label: "Código QR para vincular este dispositivo" });
  targets.linkEl.textContent = url;
  return url;
}

export function clearPairingOffer(targets: PairingOfferTargets): void {
  targets.codeEl.textContent = "";
  targets.qrEl.innerHTML = "";
  targets.qrEl.hidden = true;
  targets.linkEl.textContent = "";
}
