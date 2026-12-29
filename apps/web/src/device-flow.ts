export const TV_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const TV_CODE_LENGTH = 8;

const VALID_CHAR_SET = new Set(TV_CODE_ALPHABET);

/**
 * Limpia el código tecleado o pegado por el usuario (mayúsculas, sin espacios/guiones,
 * solo caracteres válidos del alfabeto Base32 sin 0/O ni 1/I, máximo 8).
 */
export function sanitizeTvCodeInput(raw: string): string {
  const upper = raw.toUpperCase();
  let out = "";
  for (const ch of upper) {
    if (VALID_CHAR_SET.has(ch)) {
      out += ch;
      if (out.length >= TV_CODE_LENGTH) break;
    }
  }
  return out;
}

/** Formatea 8 caracteres como XXXX-XXXX para lectura cómoda. */
export function formatTvCodeDisplay(clean: string): string {
  if (clean.length <= 4) return clean;
  return `${clean.slice(0, 4)}-${clean.slice(4, TV_CODE_LENGTH)}`;
}

export function isCompleteTvCode(raw: string): boolean {
  return sanitizeTvCodeInput(raw).length === TV_CODE_LENGTH;
}

export function tvApproveErrorMessage(status: number, code?: string, fallback?: string): string {
  if (code === "account_required") {
    return "Selecciona una cuenta familiar activa para vincular la TV.";
  }
  if (code === "account_mismatch") {
    return "Solo puedes vincular televisiones a tu propia cuenta.";
  }
  if (status === 400 || code === "invalid_code") {
    return "Escribe el código de 8 caracteres exactamente como aparece en la tele (sin 0, O, 1 ni I).";
  }
  if (status === 401 || code === "device_flow_invalid_or_expired") {
    return "El código no es válido o ha caducado. Genera uno nuevo en la tele.";
  }
  if (status === 403 || code === "csrf_rejected") {
    return "No se ha podido verificar la sesión. Recarga la página e inténtalo de nuevo.";
  }
  if (status === 409 || code === "account_device_quota") {
    return "Tu cuenta ya ha alcanzado el límite de dispositivos.";
  }
  if (status === 429 || code === "too_many_attempts") {
    return "Demasiados intentos. Espera unos minutos antes de volver a probar.";
  }
  return fallback || "No se ha podido vincular la TV.";
}
