export const PAIR_QUERY = "pair";
export const PAIRING_CODE_RE = /^\d{6}$/;

export function pairingShareUrl(origin: string, code: string): string {
  const base = origin.replace(/\/$/, "");
  return `${base}/?pair=${encodeURIComponent(code)}`;
}

export function urlWithoutPairParam(href: string): string {
  const url = new URL(href, "http://127.0.0.1");
  url.searchParams.delete(PAIR_QUERY);
  return `${url.pathname}${url.search}${url.hash}`;
}

export type HistoryLike = {
  state: unknown;
  replaceState: (data: unknown, unused: string, url?: string | null) => void;
};

export type LocationLike = {
  href: string;
  search: string;
};

/** Lee `pair` y lo quita de la barra con replaceState, aunque el valor venga vacío. */
export function takePairCodeFromLocation(loc: LocationLike, historyLike: HistoryLike): string | null {
  const search = loc.search.startsWith("?") ? loc.search.slice(1) : loc.search;
  const params = new URLSearchParams(search);
  if (!params.has(PAIR_QUERY)) return null;
  const raw = params.get(PAIR_QUERY) ?? "";
  historyLike.replaceState(historyLike.state, "", urlWithoutPairParam(loc.href));
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export type PairLandingDecision =
  | { kind: "ignore" }
  | { kind: "redeem"; code: string }
  | { kind: "invalid"; message: string }
  | { kind: "keep-session"; message: string; code: string };

export function decidePairLanding(input: {
  code: string | null;
  authenticated: boolean;
  role: "admin" | "lector" | null;
}): PairLandingDecision {
  if (input.code === null) return { kind: "ignore" };
  if (input.authenticated) {
    const message = input.role === "admin"
      ? "Ya hay una sesión de administración en este dispositivo. El código de vinculación no se ha usado."
      : "Ya hay una sesión abierta en este dispositivo. El código de vinculación no se ha usado.";
    return { kind: "keep-session", message, code: input.code };
  }
  if (!PAIRING_CODE_RE.test(input.code)) {
    return { kind: "invalid", message: "El código debe tener 6 dígitos." };
  }
  return { kind: "redeem", code: input.code };
}

export function shareUrlContainsToken(url: string, token: string): boolean {
  if (!token) return false;
  return url.includes(token);
}

export type EnterOutcome = "ok" | "unauthorized" | "network-error";

export const IOS_STANDALONE_PAIR_NOTE =
  "Nota: en iOS, la app añadida a la pantalla de inicio mantiene su propia sesión independiente de Safari.";

export const IOS_STANDALONE_NOTICE_DISMISSED_KEY = "bootleague:ios-standalone-notice-dismissed:v1";

type NoticeStorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultNoticeStorage(): NoticeStorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function isIosStandaloneNoticeDismissed(storage: NoticeStorageLike | null = defaultNoticeStorage()): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(IOS_STANDALONE_NOTICE_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function dismissIosStandaloneNotice(storage: NoticeStorageLike | null = defaultNoticeStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(IOS_STANDALONE_NOTICE_DISMISSED_KEY, "1");
    return true;
  } catch {
    return false;
  }
}

export function isMobileSafari(userAgent: string): boolean {
  if (!userAgent) return false;
  const isIos = /iPhone|iPad|iPod/i.test(userAgent);
  const isSafari = /Safari/i.test(userAgent) && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(userAgent);
  return isIos && isSafari;
}

export type RedeemPairAndEnterResult =
  | { status: "ok"; token: string; note: string | null }
  | { status: "redeem-error"; message: string }
  | { status: "unauthorized"; token: string }
  | { status: "network-error"; token: string; message: string };

/**
 * Canjea un código de vinculación y guarda el token solo tras un 201 válido.
 * Si /v1/catalog falla después por red o 5xx, conserva el token nuevo y no expulsa al login.
 */
export async function redeemPairAndEnter(opts: {
  code: string;
  redeem: (code: string) => Promise<string>;
  saveToken: (token: string) => void;
  enter: (token: string) => Promise<EnterOutcome>;
  userAgent?: string;
}): Promise<RedeemPairAndEnterResult> {
  if (!PAIRING_CODE_RE.test(opts.code)) {
    return { status: "redeem-error", message: "El código debe tener 6 dígitos." };
  }
  let token: string;
  try {
    token = await opts.redeem(opts.code);
  } catch (error) {
    const message = error instanceof Error ? error.message : "No se ha podido canjear el código.";
    return { status: "redeem-error", message };
  }
  opts.saveToken(token);
  const entered = await opts.enter(token);
  if (entered === "unauthorized") {
    return { status: "unauthorized", token };
  }
  if (entered === "network-error") {
    return {
      status: "network-error",
      token,
      message: "Dispositivo vinculado, pero no se ha podido cargar el catálogo. Reintenta sin volver a vincular.",
    };
  }
  const note = isMobileSafari(opts.userAgent ?? "") ? IOS_STANDALONE_PAIR_NOTE : null;
  return { status: "ok", token, note };
}

export type PairLandingHooks = {
  authenticated: boolean;
  role: "admin" | "lector" | null;
  redeem: (code: string) => Promise<void>;
  onInvalid: (message: string) => void;
  onKeepSession: (message: string, code: string) => void;
  onRedeemStart: (code: string) => void;
  onRedeemError: (message: string) => void;
};

/** Quita `pair` de la URL y, si procede, canjea el código una sola vez. */
export async function runPairLanding(
  loc: LocationLike,
  historyLike: HistoryLike,
  hooks: PairLandingHooks,
): Promise<PairLandingDecision> {
  const code = takePairCodeFromLocation(loc, historyLike);
  const decision = decidePairLanding({
    code,
    authenticated: hooks.authenticated,
    role: hooks.role,
  });
  if (decision.kind === "ignore") return decision;
  if (decision.kind === "keep-session") {
    hooks.onKeepSession(decision.message, decision.code);
    return decision;
  }
  if (decision.kind === "invalid") {
    hooks.onInvalid(decision.message);
    return decision;
  }
  hooks.onRedeemStart(decision.code);
  try {
    await hooks.redeem(decision.code);
  } catch (error) {
    const message = error instanceof Error ? error.message : "No se ha podido canjear el código.";
    hooks.onRedeemError(message);
  }
  return decision;
}
