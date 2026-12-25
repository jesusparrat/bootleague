import { randomUUID } from "node:crypto";
import { normalizeAceId, type SessionResponse, type SessionStats } from "@bootleague/domain";
import type { Clock } from "./clock.ts";
import type { Engine, PlaybackHandle } from "./engine.ts";
import { HttpError } from "./errors.ts";
import { log } from "./log.ts";

export const MAX_ALLOWED_PLAYLISTS = 16;
export const MAX_ALLOWED_SEGMENTS = 256;

export type PublicSession = SessionResponse;
export type { SessionStats };

export type SessionState = "active" | "stopping";

export type BoundedSet = {
  add(value: string): void;
  has(value: string): boolean;
  readonly size: number;
};

export function createBoundedSet(limit: number): BoundedSet {
  const items = new Set<string>();
  return {
    add(value: string) {
      if (items.has(value)) items.delete(value);
      items.add(value);
      while (items.size > limit) {
        const oldest = items.values().next().value;
        if (oldest === undefined) break;
        items.delete(oldest);
      }
    },
    has(value: string) {
      return items.has(value);
    },
    get size() {
      return items.size;
    },
  };
}

export type LiveSession = {
  aceId: string;
  sessionId: string;
  state: SessionState;
  viewers: Set<string>;
  handle: PlaybackHandle;
  expiresAt: number;
  timer: { cancel(): void } | null;
  controller: AbortController;
  allowedPlaylists: BoundedSet;
  allowedSegments: BoundedSet;
  allowPlaylists(paths: readonly string[]): void;
  allowSegments(paths: readonly string[]): void;
  isMediaAllowed(path: string): boolean;
};

export type SessionManager = {
  open(aceId: string): Promise<PublicSession>;
  release(sessionId: string, playbackId: string): Promise<void>;
  forceStop(sessionId: string): Promise<void>;
  get(sessionId: string): LiveSession | null;
  touch(sessionId: string): LiveSession | null;
  stats(): SessionStats;
  dispose(): Promise<void>;
};

export const DEFAULT_VIEWER_GRACE_MS = 45_000;

export function createSessions(opts: {
  engine: Engine;
  clock: Clock;
  maxSessions: number;
  maxViewers: number;
  ttlMs: number;
  viewerGraceMs?: number;
  onOpenResult?: (aceId: string, ok: boolean) => void;
}): SessionManager {
  const viewerGraceMs = opts.viewerGraceMs ?? DEFAULT_VIEWER_GRACE_MS;
  const byAce = new Map<string, LiveSession>();
  const bySession = new Map<string, LiveSession>();
  const aceLocks = new Map<string, Promise<void>>();
  const opening = new Set<string>();
  let disposed = false;

  function withAceLock<T>(aceId: string, fn: () => Promise<T>): Promise<T> {
    const previous = aceLocks.get(aceId);
    const run = previous ? previous.then(fn, fn) : Promise.resolve().then(fn);
    const settled = run.then(() => undefined, () => undefined);
    aceLocks.set(aceId, settled);
    void settled.then(() => {
      if (aceLocks.get(aceId) === settled) aceLocks.delete(aceId);
    });
    return run;
  }

  function arm(session: LiveSession) {
    if (session.state === "stopping") return;
    if (session.viewers.size === 0) return;
    session.timer?.cancel();
    session.expiresAt = opts.clock.now() + opts.ttlMs;
    session.timer = opts.clock.schedule(() => expire(session.sessionId, session.aceId), opts.ttlMs);
  }

  function armViewerGrace(session: LiveSession) {
    if (session.state === "stopping") return;
    session.timer?.cancel();
    session.expiresAt = opts.clock.now() + viewerGraceMs;
    session.timer = opts.clock.schedule(
      () => graceExpire(session.sessionId, session.aceId),
      viewerGraceMs,
    );
  }

  async function halt(session: LiveSession): Promise<void> {
    if (session.state === "stopping") return;
    session.state = "stopping";
    session.timer?.cancel();
    session.timer = null;
    session.controller.abort();
    byAce.delete(session.aceId);
    bySession.delete(session.sessionId);
    try {
      await opts.engine.stop(session.handle);
      log("info", "sesión parada", { ace: session.aceId.slice(0, 6) });
    } catch (error) {
      log("warn", "no se pudo parar sesión en el motor", {
        ace: session.aceId.slice(0, 6),
        message: error instanceof Error ? error.message : "error",
      });
    }
  }

  async function expire(sessionId: string, aceId: string): Promise<void> {
    await withAceLock(aceId, async () => {
      const session = bySession.get(sessionId);
      if (!session || session.state === "stopping") return;
      if (session.viewers.size === 0) return;
      if (opts.clock.now() < session.expiresAt) return;
      await halt(session);
      log("info", "ttl cumplido", { ace: aceId.slice(0, 6) });
    });
  }

  async function graceExpire(sessionId: string, aceId: string): Promise<void> {
    await withAceLock(aceId, async () => {
      const session = bySession.get(sessionId);
      if (!session || session.state === "stopping") return;
      if (session.viewers.size > 0) return;
      if (opts.clock.now() < session.expiresAt) return;
      await halt(session);
      log("info", "gracia de fan-out cumplida", { ace: aceId.slice(0, 6) });
    });
  }

  return {
    open(aceId) {
      const id = normalizeAceId(aceId);
      if (!id) throw new HttpError(400, "El identificador tiene que ser 40 caracteres hexadecimales.");
      if (disposed) throw new HttpError(503, "El gateway se está cerrando.");
      return withAceLock(id, async () => {
        if (disposed) throw new HttpError(503, "El gateway se está cerrando.");
        const existing = byAce.get(id);
        if (existing && existing.state === "active") {
          if (existing.viewers.size >= opts.maxViewers) {
            throw new HttpError(429, "Demasiados espectadores en este canal.", "viewers_capacity");
          }
          const playbackId = randomUUID();
          existing.viewers.add(playbackId);
          arm(existing);
          log("info", "fan-out", { ace: id.slice(0, 6), viewers: existing.viewers.size });
          return view(existing, playbackId);
        }
        if (byAce.size + opening.size >= opts.maxSessions) {
          throw new HttpError(503, "Demasiados canales a la vez.", "p2p_capacity");
        }
        opening.add(id);
        let handle: PlaybackHandle;
        try {
          handle = await opts.engine.open(id);
        } catch (error) {
          opts.onOpenResult?.(id, false);
          throw error;
        } finally {
          opening.delete(id);
        }
        if (disposed) {
          await opts.engine.stop(handle).catch(() => undefined);
          throw new HttpError(503, "El gateway se está cerrando.");
        }
        const playbackId = randomUUID();
        const allowedPlaylists = createBoundedSet(MAX_ALLOWED_PLAYLISTS);
        const allowedSegments = createBoundedSet(MAX_ALLOWED_SEGMENTS);
        const session: LiveSession = {
          aceId: id,
          sessionId: randomUUID(),
          state: "active",
          viewers: new Set([playbackId]),
          handle,
          expiresAt: 0,
          timer: null,
          controller: new AbortController(),
          allowedPlaylists,
          allowedSegments,
          allowPlaylists(paths) {
            for (const item of paths) allowedPlaylists.add(item);
          },
          allowSegments(paths) {
            for (const item of paths) allowedSegments.add(item);
          },
          isMediaAllowed(mediaPath) {
            return allowedPlaylists.has(mediaPath) || allowedSegments.has(mediaPath);
          },
        };
        byAce.set(id, session);
        bySession.set(session.sessionId, session);
        arm(session);
        log("info", "sesión abierta", { ace: id.slice(0, 6), viewers: 1 });
        return view(session, playbackId);
      });
    },

    release(sessionId, playbackId) {
      const initial = bySession.get(sessionId);
      if (!initial) {
        return Promise.reject(new HttpError(404, "No está ese espectador."));
      }
      return withAceLock(initial.aceId, async () => {
        const session = bySession.get(sessionId);
        if (!session || session.state === "stopping" || !session.viewers.has(playbackId)) {
          throw new HttpError(404, "No está ese espectador.");
        }
        session.viewers.delete(playbackId);
        if (session.viewers.size === 0) {
          if (viewerGraceMs <= 0) {
            await halt(session);
          } else {
            armViewerGrace(session);
          }
          return;
        }
        arm(session);
      });
    },

    forceStop(sessionId) {
      const initial = bySession.get(sessionId);
      if (!initial) return Promise.resolve();
      return withAceLock(initial.aceId, async () => {
        const session = bySession.get(sessionId);
        if (!session || session.state === "stopping") return;
        await halt(session);
      });
    },

    get(sessionId) {
      const session = bySession.get(sessionId);
      if (!session || session.state === "stopping") return null;
      return session;
    },

    touch(sessionId) {
      const session = bySession.get(sessionId);
      if (!session || session.state === "stopping") return null;
      arm(session);
      return session;
    },

    stats() {
      return {
        activeSessions: byAce.size,
        maxP2PSessions: opts.maxSessions,
        maxViewersPerSession: opts.maxViewers,
        sessions: [...byAce.values()].map((session) => ({
          aceId: session.aceId.slice(0, 6),
          sessionId: session.sessionId,
          viewers: session.viewers.size,
          expiresIn: Math.max(0, Math.round((session.expiresAt - opts.clock.now()) / 1000)),
        })),
      };
    },

    async dispose() {
      disposed = true;
      const pending = [...aceLocks.values()];
      if (pending.length > 0) {
        await Promise.allSettled(pending);
      }
      const active = [...byAce.values()];
      byAce.clear();
      bySession.clear();
      for (const session of active) {
        session.state = "stopping";
        session.timer?.cancel();
        session.timer = null;
        session.controller.abort();
      }
      await Promise.allSettled(
        active.map(async (session) => {
          try {
            await opts.engine.stop(session.handle);
            log("info", "sesión parada al cerrar", { ace: session.aceId.slice(0, 6) });
          } catch (error) {
            log("warn", "no se pudo parar sesión al cerrar", {
              ace: session.aceId.slice(0, 6),
              message: error instanceof Error ? error.message : "error",
            });
          }
        }),
      );
    },
  };
}

function view(session: LiveSession, playbackId: string): PublicSession {
  return {
    sessionId: session.sessionId,
    playbackId,
    manifestUrl: `/v1/hls/${session.sessionId}/index.m3u8`,
  };
}
