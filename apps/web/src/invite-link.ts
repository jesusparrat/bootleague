export type HistoryLike = {
  state: unknown;
  replaceState(data: unknown, unused: string, url?: string | URL | null): void;
};

export const INVITE_HASH_KEY = "invite";

export type InviteLocationLike = {
  href: string;
  origin?: string;
  pathname?: string;
  search: string;
  hash: string;
};

export type PendingInvite = {
  token: string;
  shareUrl: string;
};

export function inviteShareUrl(origin: string, token: string): string {
  const base = origin.replace(/\/$/, "");
  return `${base}/#${INVITE_HASH_KEY}=${encodeURIComponent(token)}`;
}

/**
 * Extrae el token de invitación exclusivamente del fragmento `#invite=<token>`
 * (nunca de la query string) y limpia el fragmento con replaceState para evitar
 * fugas en el historial del navegador. Nunca canjea la invitación automáticamente.
 */
export function takeInviteTokenFromLocation(
  loc: InviteLocationLike,
  historyLike: HistoryLike,
): PendingInvite | null {
  const rawHash = loc.hash.startsWith("#") ? loc.hash.slice(1) : loc.hash;
  if (!rawHash) return null;
  const params = new URLSearchParams(rawHash);
  if (!params.has(INVITE_HASH_KEY)) return null;
  const token = (params.get(INVITE_HASH_KEY) ?? "").trim();

  const url = new URL(loc.href, "http://127.0.0.1");
  const cleanUrl = `${url.pathname}${url.search}`;
  historyLike.replaceState(historyLike.state, "", cleanUrl);

  if (!token) return null;
  return {
    token,
    shareUrl: inviteShareUrl(url.origin, token),
  };
}

export type InviteBrowserContext = {
  isIos: boolean;
  isInAppBrowser: boolean;
  isIosNonSafari: boolean;
  isStandalone: boolean;
  needsOpenInSafari: boolean;
};

const IN_APP_UA_RE = /WhatsApp|Instagram|FBAN|FBAV|FB_IAB|Line\/|TikTok|musical_ly|Twitter|Snapchat|LinkedInApp|MicroMessenger|Telegram|; wv\)/i;
const IOS_NON_SAFARI_RE = /CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/i;

export function detectInviteBrowserContext(input: {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  standalone?: boolean;
}): InviteBrowserContext {
  const ua = input.userAgent ?? "";
  const platform = input.platform ?? "";
  const maxTouchPoints = input.maxTouchPoints ?? 0;
  const isIos = /iPhone|iPad|iPod/i.test(ua) || (platform === "MacIntel" && maxTouchPoints > 1);
  const isStandalone = Boolean(input.standalone);
  const isIosWebView = isIos && /AppleWebKit/i.test(ua) && !/Safari/i.test(ua);
  const isInAppBrowser = IN_APP_UA_RE.test(ua) || isIosWebView;
  const isIosNonSafari = isIos && IOS_NON_SAFARI_RE.test(ua);
  const needsOpenInSafari = isIos && !isStandalone && (isInAppBrowser || isIosNonSafari);

  return {
    isIos,
    isInAppBrowser,
    isIosNonSafari,
    isStandalone,
    needsOpenInSafari,
  };
}

export const IOS_OPEN_IN_SAFARI_NOTE =
  "Abre este enlace en Safari. En iPhone y iPad debes activar el acceso en Safari y después pulsar Compartir > Añadir a pantalla de inicio. En iOS la cookie de sesión se copia una sola vez al instalar, y localStorage no se copia.";

export const IOS_SAFARI_BEFORE_ACTIVATION_NOTE =
  "Activa tu acceso aquí en Safari y, una vez dentro, pulsa Compartir > Añadir a pantalla de inicio. En iOS la cookie de sesión se copia una sola vez al instalar, y localStorage no se copia.";

export const IOS_SAFARI_AFTER_ACTIVATION_NOTE =
  "Acceso activado. Pulsa Compartir > Añadir a pantalla de inicio ahora para llevar tu sesión a la app (en iOS la cookie se copia una sola vez al instalar, y localStorage no se copia).";

export const ANDROID_IN_APP_NOTE =
  "Estás en un navegador integrado. Si quieres instalar la app en tu móvil, abre este enlace en Chrome antes de activar.";

export function inviteBrowserNotice(ctx: InviteBrowserContext): string | null {
  if (ctx.needsOpenInSafari) return IOS_OPEN_IN_SAFARI_NOTE;
  if (ctx.isIos && !ctx.isStandalone) return IOS_SAFARI_BEFORE_ACTIVATION_NOTE;
  if (!ctx.isIos && ctx.isInAppBrowser) return ANDROID_IN_APP_NOTE;
  return null;
}
