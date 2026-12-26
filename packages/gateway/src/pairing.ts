import { randomInt, timingSafeEqual } from "node:crypto";
import type { Clock } from "./clock.ts";
import { HttpError } from "./errors.ts";

export const DEFAULT_PAIRING_TTL_MS = 5 * 60_000;
export const DEFAULT_MAX_ACTIVE_PAIRING_CODES = 5;
export const DEFAULT_PAIRING_MAX_FAILURES = 10;
// En despliegue doméstico tailnet only se acepta un techo global de 30 fallos/min
// (ventana de 60 s) para impedir fuerza bruta sin introducir oráculo.
export const DEFAULT_PAIRING_MAX_GLOBAL_FAILURES = 30;
export const DEFAULT_PAIRING_RATE_WINDOW_MS = 60_000;

const CODE_RE = /^\d{6}$/;
/** Límite de fallos compartido; no depende de IP ni cabeceras reenviadas. */
export const PAIRING_GLOBAL_RATE_KEY = "\0global";

export type PairingIssueResult = {
  code: string;
  expiresAt: string;
};

export type PairingRedeemResult =
  | { ok: true }
  | { ok: false; status: 400; error: "invalid_code" }
  | { ok: false; status: 401; error: "pairing_invalid_or_expired" }
  | { ok: false; status: 429; error: "too_many_attempts" };

type ActiveCode = {
  code: string;
  expiresAt: number;
};

type AttemptWindow = {
  failures: number;
  resetAt: number;
};

export type PairingOptions = {
  clock: Clock;
  ttlMs?: number;
  maxActiveCodes?: number;
  maxFailures?: number;
  maxGlobalFailures?: number;
  rateWindowMs?: number;
};

export type PairingManager = {
  issue(): PairingIssueResult;
  redeem(rawCode: unknown, clientKey: string): PairingRedeemResult;
  activeCount(): number;
};

export function createPairingManager(opts: PairingOptions): PairingManager {
  const ttlMs = opts.ttlMs ?? DEFAULT_PAIRING_TTL_MS;
  const maxActiveCodes = opts.maxActiveCodes ?? DEFAULT_MAX_ACTIVE_PAIRING_CODES;
  const maxFailures = opts.maxFailures ?? DEFAULT_PAIRING_MAX_FAILURES;
  const maxGlobalFailures = opts.maxGlobalFailures
    ?? (opts.maxFailures !== undefined ? opts.maxFailures : DEFAULT_PAIRING_MAX_GLOBAL_FAILURES);
  const rateWindowMs = opts.rateWindowMs ?? DEFAULT_PAIRING_RATE_WINDOW_MS;

  const active = new Map<string, ActiveCode>();
  const attempts = new Map<string, AttemptWindow>();

  function prune(now: number) {
    for (const [code, entry] of active) {
      if (now >= entry.expiresAt) active.delete(code);
    }
    for (const [key, win] of attempts) {
      if (now >= win.resetAt) attempts.delete(key);
    }
  }

  function isRateLimited(clientKey: string, now: number, limit: number): boolean {
    const win = attempts.get(clientKey);
    if (!win) return false;
    if (now >= win.resetAt) {
      attempts.delete(clientKey);
      return false;
    }
    return win.failures >= limit;
  }

  function recordFailure(clientKey: string, now: number, limit: number): boolean {
    const current = attempts.get(clientKey);
    const win: AttemptWindow = current && now < current.resetAt
      ? current
      : { failures: 0, resetAt: now + rateWindowMs };
    win.failures += 1;
    attempts.set(clientKey, win);
    return win.failures > limit;
  }

  function generateUniqueCode(): string {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const candidate = randomInt(0, 1_000_000).toString().padStart(6, "0");
      if (!active.has(candidate)) return candidate;
    }
    throw new HttpError(500, "No se ha podido generar el código de emparejamiento.");
  }

  return {
    issue() {
      const now = opts.clock.now();
      prune(now);
      if (active.size >= maxActiveCodes) {
        throw new HttpError(429, "Demasiados códigos de emparejamiento activos.");
      }
      const code = generateUniqueCode();
      const expiresAt = now + ttlMs;
      active.set(code, { code, expiresAt });
      return {
        code,
        expiresAt: new Date(expiresAt).toISOString(),
      };
    },

    redeem(rawCode, clientKey) {
      const now = opts.clock.now();
      prune(now);
      const key = clientKey || "unknown";
      // Comprobar rate limit SIEMPRE antes de comparar contra active (cero oráculo).
      if (
        isRateLimited(PAIRING_GLOBAL_RATE_KEY, now, maxGlobalFailures)
        || isRateLimited(key, now, maxFailures)
      ) {
        return { ok: false, status: 429, error: "too_many_attempts" };
      }
      if (typeof rawCode !== "string" || !CODE_RE.test(rawCode)) {
        return { ok: false, status: 400, error: "invalid_code" };
      }

      const presented = Buffer.from(rawCode, "utf8");
      let matchedCode: string | null = null;
      for (const entry of active.values()) {
        const expected = Buffer.from(entry.code, "utf8");
        if (presented.length === expected.length && timingSafeEqual(presented, expected)) {
          matchedCode = entry.code;
        }
      }

      if (!matchedCode) {
        const exceededPerClient = recordFailure(key, now, maxFailures);
        const exceededGlobal = recordFailure(PAIRING_GLOBAL_RATE_KEY, now, maxGlobalFailures);
        if (exceededPerClient || exceededGlobal) {
          return { ok: false, status: 429, error: "too_many_attempts" };
        }
        return { ok: false, status: 401, error: "pairing_invalid_or_expired" };
      }

      active.delete(matchedCode);
      attempts.delete(key);
      // Nunca borrar el contador global en un canje válido.
      return { ok: true };
    },

    activeCount() {
      prune(opts.clock.now());
      return active.size;
    },
  };
}
