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