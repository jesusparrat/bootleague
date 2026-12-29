import { randomUUID } from "node:crypto";
import { normalizeAceId, type SessionResponse, type SessionStats } from "@bootleague/domain";
import type { Clock } from "./clock.ts";
import type { Engine, PlaybackHandle } from "./engine.ts";
import { HttpError } from "./errors.ts";
import { log } from "./log.ts";

export const MAX_ALLOWED_PLAYLISTS = 16;
export const MAX_ALLOWED_SEGMENTS = 256;

export const STOP_RETRY_BASE_MS = 100;
export const STOP_RETRY_MAX_DELAY_MS = 5_000;
export const STOP_RETRY_DELAYS_MS = [100, 200, 400, 800, 1_600, 3_200, 5_000] as const;

export const DISPOSE_STOP_ATTEMPTS = 3;
export const DISPOSE_STOP_BACKOFF_MS = [150, 300] as const;
export const DEFAULT_MAX_SESSIONS_PER_DEVICE = 2;
export const DEFAULT_MAX_SESSIONS_PER_ACCOUNT = 3;
export const ADMIN_DEVICE_ID = "admin";

export function stopRetryDelayMs(attempts: number): number {
  const shift = Math.min(Math.max(attempts - 1, 0), 16);
  return Math.min(STOP_RETRY_BASE_MS * 2 ** shift, STOP_RETRY_MAX_DELAY_MS);
}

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

export type SessionPrincipal = {
  deviceId: string;
  role: "admin" | "lector";
  accountId?: string | null;
};

export type LiveSession = {
  aceId: string;
  sessionId: string;
  state: SessionState;
  viewers: Set<string>;
  viewerOwners: Map<string, string>;
  viewerAccounts: Map<string, string | null>;
  handle: PlaybackHandle;
  expiresAt: number;
  order: number;
  timer: { cancel(): void } | null;
  startupTimer: { cancel(): void } | null;
  manifestDeliveredAt: number | null;
  manifestDelivering: number;
  startupExpired: boolean;
  controller: AbortController;
  allowedPlaylists: BoundedSet;
  allowedSegments: BoundedSet;
  allowPlaylists(paths: readonly string[]): void;
  allowSegments(paths: readonly string[]): void;
  isMediaAllowed(path: string): boolean;
};

export type SessionManager = {
  open(aceId: string, principal?: SessionPrincipal): Promise<PublicSession>;
  release(sessionId: string, playbackId: string): Promise<void>;
  releaseDevice(deviceId: string): Promise<void>;
  forceStop(sessionId: string): Promise<void>;
  get(sessionId: string): LiveSession | null;
  touch(sessionId: string): LiveSession | null;
  beginManifestDelivery(sessionId: string): boolean;
  endManifestDelivery(sessionId: string): void;
  markManifestDelivered(sessionId: string): void;
  hasActiveViewer(sessionId: string, deviceId: string): boolean;
  stats(): SessionStats;
  statsForDevice(deviceId: string): SessionStats;
  dispose(): Promise<void>;
};

export const DEFAULT_VIEWER_GRACE_MS = 45_000;
export const DEFAULT_STARTUP_TIMEOUT_MS = 25_000;

type Drain = {
  session: LiveSession;
  attempts: number;
  timer: { cancel(): void } | null;
  inflight: Promise<void> | null;
  claimFor: string | null;
};

const DEFAULT_PRINCIPAL: SessionPrincipal = { deviceId: ADMIN_DEVICE_ID, role: "admin" };

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function createSessions(opts: {
  engine: Engine;
  clock: Clock;
  maxSessions: number;
  maxViewers: number;
  ttlMs: number;
  viewerGraceMs?: number;
  startupTimeoutMs?: number;
  maxSessionsPerDevice?: number;
  maxSessionsPerAccount?: number;
  onOpenResult?: (aceId: string, ok: boolean) => void;
}): SessionManager {
  const viewerGraceMs = opts.viewerGraceMs ?? DEFAULT_VIEWER_GRACE_MS;
  const startupTimeoutMs = opts.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
  const maxSessionsPerDevice = opts.maxSessionsPerDevice ?? DEFAULT_MAX_SESSIONS_PER_DEVICE;
  const maxSessionsPerAccount = opts.maxSessionsPerAccount ?? DEFAULT_MAX_SESSIONS_PER_ACCOUNT;
  const byAce = new Map<string, LiveSession>();
  const bySession = new Map<string, LiveSession>();
  const aceLocks = new Map<string, Promise<void>>();
  const deviceLocks = new Map<string, Promise<void>>();
  const accountLocks = new Map<string, Promise<void>>();
  const opening = new Set<string>();
  const inflight = new Map<string, Promise<void>>();
  const evicting = new Set<string>();
  const draining = new Map<string, Drain>();
  const evictionWaiters: Array<() => void> = [];
  const reconcileInflight = new Set<Promise<void>>();
  const recheckTimers = new Set<ReturnType<typeof setImmediate>>();
  let capacityTail: Promise<void> = Promise.resolve();
  let nextOrder = 1;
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

  function withDeviceLock<T>(deviceId: string, fn: () => Promise<T>): Promise<T> {
    const previous = deviceLocks.get(deviceId);
    const run = previous ? previous.then(fn, fn) : Promise.resolve().then(fn);
    const settled = run.then(() => undefined, () => undefined);
    deviceLocks.set(deviceId, settled);
    void settled.then(() => {
      if (deviceLocks.get(deviceId) === settled) deviceLocks.delete(deviceId);
    });
    return run;
  }

  function withAccountLock<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
    const previous = accountLocks.get(accountId);
    const run = previous ? previous.then(fn, fn) : Promise.resolve().then(fn);
    const settled = run.then(() => undefined, () => undefined);
    accountLocks.set(accountId, settled);
    void settled.then(() => {
      if (accountLocks.get(accountId) === settled) accountLocks.delete(accountId);
    });
    return run;
  }

  function accountHoldsAce(accountId: string, aceId: string): boolean {
    const session = byAce.get(aceId);
    if (!session || session.state !== "active") return false;
    for (const ownerAccount of session.viewerAccounts.values()) {
      if (ownerAccount === accountId) return true;
    }
    return false;
  }

  function sessionsHeldByAccount(accountId: string): number {
    let held = 0;
    for (const session of byAce.values()) {
      if (session.state !== "active") continue;
      for (const ownerAccount of session.viewerAccounts.values()) {
        if (ownerAccount === accountId) {
          held += 1;
          break;
        }
      }
    }
    return held;
  }

  function assertAccountQuota(principal: SessionPrincipal, aceId: string) {
    if (principal.role !== "lector" || !principal.accountId) return;
    if (accountHoldsAce(principal.accountId, aceId)) return;
    if (sessionsHeldByAccount(principal.accountId) >= maxSessionsPerAccount) {
      throw new HttpError(
        429,
        "Esta cuenta ha alcanzado el límite de canales simultáneos.",
        "account_session_quota",
      );
    }
  }

  function deviceHoldsAce(deviceId: string, aceId: string): boolean {
    const session = byAce.get(aceId);
    if (!session || session.state !== "active") return false;
    for (const owner of session.viewerOwners.values()) {
      if (owner === deviceId) return true;
    }
    return false;
  }

  function sessionsHeldBy(deviceId: string): number {
    let held = 0;
    for (const session of byAce.values()) {
      if (session.state !== "active") continue;
      for (const owner of session.viewerOwners.values()) {
        if (owner === deviceId) {
          held += 1;
          break;
        }
      }
    }
    return held;
  }

  function assertDeviceQuota(principal: SessionPrincipal, aceId: string) {
    if (principal.role !== "lector") return;
    if (deviceHoldsAce(principal.deviceId, aceId)) return;
    if (sessionsHeldBy(principal.deviceId) >= maxSessionsPerDevice) {
      throw new HttpError(
        429,
        "Has alcanzado el límite de canales simultáneos de este dispositivo.",
        "device_session_quota",
      );
    }
  }

  function withCapacityLock<T>(fn: () => T): Promise<T> {
    const run = capacityTail.then(fn, fn);
    capacityTail = run.then(() => undefined, () => undefined);
    return run;
  }

  function occupied(): number {
    return byAce.size + opening.size + draining.size;
  }

  function notifyEvictionWaiters() {
    const waiters = evictionWaiters.splice(0, evictionWaiters.length);
    for (const waiter of waiters) waiter();
  }

  function waitForEviction(): Promise<void> {
    return new Promise((resolve) => {
      evictionWaiters.push(resolve);
    });
  }

  function recheckAfterBusyEviction(): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      evictionWaiters.push(done);
      const handle = setImmediate(() => {
        recheckTimers.delete(handle);
        const index = evictionWaiters.indexOf(done);
        if (index >= 0) evictionWaiters.splice(index, 1);
        done();
      });
      recheckTimers.add(handle);
    });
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

  function armStartupTimeout(session: LiveSession) {
    if (startupTimeoutMs <= 0) return;
    if (session.state === "stopping") return;
    if (session.manifestDeliveredAt !== null) return;
    session.startupTimer?.cancel();
    session.startupTimer = opts.clock.schedule(
      () => startupExpire(session.sessionId, session.aceId),
      startupTimeoutMs,
    );
  }

  function cancelDrainTimer(drain: Drain) {
    drain.timer?.cancel();
    drain.timer = null;
  }

  function releaseDrain(aceId: string) {
    const drain = draining.get(aceId);
    if (!drain) return;
    cancelDrainTimer(drain);
    draining.delete(aceId);
  }

  async function stopEngine(session: LiveSession): Promise<boolean> {
    try {
      await opts.engine.stop(session.handle);
      log("info", "sesión parada", { ace: session.aceId.slice(0, 6) });
      return true;
    } catch (error) {
      log("warn", "no se pudo parar sesión en el motor", {
        ace: session.aceId.slice(0, 6),
        message: error instanceof Error ? error.message : "error",
      });
      return false;
    }
  }

  function handoffSlot(id: string) {
    if (disposed) return;
    if (opening.has(id)) return;
    const existing = byAce.get(id);
    if (existing && existing.state === "active") return;
    if (draining.has(id)) return;
    opening.add(id);
  }

  function finishDrain(aceId: string) {
    const drain = draining.get(aceId);
    if (!drain) return;
    const claimFor = drain.claimFor;
    releaseDrain(aceId);
    if (claimFor) handoffSlot(claimFor);
    notifyEvictionWaiters();
  }

  function scheduleReconcile(aceId: string) {
    const drain = draining.get(aceId);
    if (!drain || disposed) return;
    cancelDrainTimer(drain);
    drain.timer = opts.clock.schedule(() => reconcile(aceId), stopRetryDelayMs(drain.attempts));
  }

  async function reconcile(aceId: string): Promise<void> {
    const drain = draining.get(aceId);
    if (!drain || disposed) return;
    drain.timer = null;
    const run = (async () => {
      drain.attempts += 1;
      const stopped = await stopEngine(drain.session);
      if (disposed) return;
      if (!draining.has(aceId)) return;
      if (stopped) {
        finishDrain(aceId);
        log("info", "parada reconciliada", { ace: aceId.slice(0, 6) });
        return;
      }
      scheduleReconcile(aceId);
    })();
    drain.inflight = run;
    reconcileInflight.add(run);
    try {
      await run;
    } finally {
      if (drain.inflight === run) drain.inflight = null;
      reconcileInflight.delete(run);
    }
  }

  async function halt(session: LiveSession, claimFor: string | null = null): Promise<boolean> {
    if (session.state === "stopping") return !draining.has(session.aceId);
    session.state = "stopping";
    session.timer?.cancel();
    session.timer = null;
    session.startupTimer?.cancel();
    session.startupTimer = null;
    session.controller.abort();
    byAce.delete(session.aceId);
    bySession.delete(session.sessionId);
    const drain: Drain = {
      session,
      attempts: 1,
      timer: null,
      inflight: null,
      claimFor,
    };
    draining.set(session.aceId, drain);
    const stopped = await stopEngine(session);
    if (stopped) {
      finishDrain(session.aceId);
      return true;
    }
    drain.claimFor = null;
    if (!disposed) scheduleReconcile(session.aceId);
    return false;
  }

  async function expire(sessionId: string, aceId: string): Promise<void> {
    await withAceLock(aceId, async () => {
      const session = bySession.get(sessionId);
      if (!session || session.state === "stopping") return;
      if (session.viewers.size === 0) return;
      if (opts.clock.now() < session.expiresAt) return;
      await halt(session);
      notifyEvictionWaiters();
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
      notifyEvictionWaiters();
      log("info", "gracia de fan-out cumplida", { ace: aceId.slice(0, 6) });
    });
  }

  async function startupExpire(sessionId: string, aceId: string): Promise<void> {
    await withAceLock(aceId, async () => {
      const session = bySession.get(sessionId);
      if (!session || session.state === "stopping") return;
      session.startupTimer = null;
      if (session.manifestDeliveredAt !== null) return;
      if (session.manifestDelivering > 0) {
        session.startupExpired = true;
        return;
      }
      session.viewers.clear();
      session.viewerOwners.clear();
      session.viewerAccounts.clear();
      await halt(session);
      notifyEvictionWaiters();
      log("info", "timeout de inicialización sin manifiesto", { ace: aceId.slice(0, 6) });
    });
  }

  function attachViewer(id: string, deviceId: string, accountId: string | null): PublicSession | null {
    if (disposed) throw new HttpError(503, "El gateway se está cerrando.");
    const existing = byAce.get(id);
    if (!existing || existing.state !== "active") return null;
    if (existing.viewers.size >= opts.maxViewers) {
      throw new HttpError(429, "Demasiados espectadores en este canal.", "viewers_capacity");
    }
    const playbackId = randomUUID();
    existing.viewers.add(playbackId);
    existing.viewerOwners.set(playbackId, deviceId);
    existing.viewerAccounts.set(playbackId, accountId);
    arm(existing);
    log("info", "fan-out", { ace: id.slice(0, 6), viewers: existing.viewers.size });
    return view(existing, playbackId);
  }

  function oldestGrace(exceptAceId: string): LiveSession | null {
    let best: LiveSession | null = null;
    for (const session of byAce.values()) {
      if (session.aceId === exceptAceId) continue;
      if (session.state === "stopping") continue;
      if (session.viewers.size > 0) continue;
      if (evicting.has(session.sessionId)) continue;
      if (!bySession.has(session.sessionId)) continue;
      if (
        !best ||
        session.expiresAt < best.expiresAt ||
        (session.expiresAt === best.expiresAt && session.order < best.order)
      ) {
        best = session;
      }
    }
    return best;
  }

  async function evictGrace(victim: LiveSession, claimFor: string): Promise<boolean> {
    let freed = false;
    await withAceLock(victim.aceId, async () => {
      const current = bySession.get(victim.sessionId);
      if (!current || current.sessionId !== victim.sessionId) {
        freed = opening.has(claimFor) || (!draining.has(victim.aceId) && !byAce.has(victim.aceId));
        return;
      }
      if (!byAce.has(current.aceId)) {
        freed = opening.has(claimFor) || !draining.has(current.aceId);
        return;
      }
      if (current.state === "stopping") {
        freed = opening.has(claimFor) || !draining.has(current.aceId);
        return;
      }
      if (current.viewers.size > 0) return;
      freed = await halt(current, claimFor);
      if (freed) {
        log("info", "sesión en gracia desalojada", { ace: current.aceId.slice(0, 6) });
      }
    });
    return freed;
  }

  function tryReserve(id: string): boolean {
    if (disposed) throw new HttpError(503, "El gateway se está cerrando.");
    const existing = byAce.get(id);
    if (existing && existing.state === "active") return false;
    if (opening.has(id)) return true;
    if (draining.has(id)) return false;
    if (occupied() < opts.maxSessions) {
      opening.add(id);
      return true;
    }
    return false;
  }

  async function reserveSlot(id: string): Promise<boolean> {
    const maxAttempts = opts.maxSessions * 4 + 8;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (disposed) throw new HttpError(503, "El gateway se está cerrando.");
      type Decision =
        | { kind: "reserved" }
        | { kind: "retry" }
        | { kind: "wait"; pending: Promise<void> }
        | { kind: "evict"; victim: LiveSession }
        | { kind: "full" };

      const decision = await withCapacityLock((): Decision => {
        if (disposed) throw new HttpError(503, "El gateway se está cerrando.");
        const existing = byAce.get(id);
        if (existing && existing.state === "active") return { kind: "retry" };
        if (opening.has(id)) return { kind: "retry" };
        if (draining.has(id)) return { kind: "wait", pending: waitForEviction() };
        if (occupied() < opts.maxSessions) {
          opening.add(id);
          return { kind: "reserved" };
        }
        const victim = oldestGrace(id);
        if (victim) {
          evicting.add(victim.sessionId);
          return { kind: "evict", victim };
        }
        if (evicting.size > 0) return { kind: "wait", pending: waitForEviction() };
        return { kind: "full" };
      });

      if (decision.kind === "reserved") return true;
      if (decision.kind === "retry") return false;
      if (decision.kind === "full") {
        throw new HttpError(503, "Demasiados canales a la vez.", "p2p_capacity");
      }
      if (decision.kind === "wait") {
        await decision.pending;
        continue;
      }

      let reserved = false;
      let busy = false;
      try {
        const freed = await evictGrace(decision.victim, id);
        if (freed) {
          reserved = await withCapacityLock(() => tryReserve(id));
        } else {
          const live = byAce.get(decision.victim.aceId);
          busy = Boolean(live && live.state === "active");
        }
      } finally {
        evicting.delete(decision.victim.sessionId);
        notifyEvictionWaiters();
      }
      if (busy) await recheckAfterBusyEviction();
      if (reserved) return true;
      const existing = byAce.get(id);
      if (existing && existing.state === "active") return false;
    }
    throw new HttpError(503, "Demasiados canales a la vez.", "p2p_capacity");
  }

  async function startReservedSession(
    id: string,
    deviceId: string,
    accountId: string | null,
  ): Promise<PublicSession> {
    return withAceLock(id, async () => {
      if (disposed) {
        opening.delete(id);
        throw new HttpError(503, "El gateway se está cerrando.");
      }
      try {
        const attached = attachViewer(id, deviceId, accountId);
        if (attached) {
          opening.delete(id);
          return attached;
        }
      } catch (error) {
        opening.delete(id);
        throw error;
      }

      let handle: PlaybackHandle;
      try {
        handle = await opts.engine.open(id);
      } catch (error) {
        opening.delete(id);
        opts.onOpenResult?.(id, false);
        throw error;
      }
      if (disposed) {
        opening.delete(id);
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
        viewerOwners: new Map([[playbackId, deviceId]]),
        viewerAccounts: new Map([[playbackId, accountId]]),
        handle,
        expiresAt: 0,
        order: nextOrder,
        timer: null,
        startupTimer: null,
        manifestDeliveredAt: null,
        manifestDelivering: 0,
        startupExpired: false,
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
      nextOrder += 1;
      byAce.set(id, session);
      bySession.set(session.sessionId, session);
      opening.delete(id);
      arm(session);
      armStartupTimeout(session);
      log("info", "sesión abierta", { ace: id.slice(0, 6), viewers: 1 });
      return view(session, playbackId);
    });
  }

  async function openSession(id: string, principal: SessionPrincipal): Promise<PublicSession> {
    const accountId = principal.accountId ?? null;
    const maxAttempts = opts.maxSessions * 4 + 8;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (disposed) throw new HttpError(503, "El gateway se está cerrando.");
      assertAccountQuota(principal, id);
      assertDeviceQuota(principal, id);

      type Gate =
        | { kind: "reused"; session: PublicSession }
        | { kind: "wait"; pending: Promise<void> }
        | { kind: "claimed"; finish: () => void };

      const gate = await withAceLock(id, async (): Promise<Gate> => {
        const reused = attachViewer(id, principal.deviceId, accountId);
        if (reused) return { kind: "reused", session: reused };
        const pending = inflight.get(id);
        if (pending) return { kind: "wait", pending };
        let finish!: () => void;
        const flight = new Promise<void>((resolve) => {
          finish = resolve;
        });
        inflight.set(id, flight);
        return { kind: "claimed", finish };
      });

      if (gate.kind === "reused") return gate.session;
      if (gate.kind === "wait") {
        await gate.pending;
        continue;
      }

      try {
        const reserved = await reserveSlot(id);
        if (!reserved) continue;
        return await startReservedSession(id, principal.deviceId, accountId);
      } finally {
        inflight.delete(id);
        gate.finish();
      }
    }
    throw new HttpError(503, "Demasiados canales a la vez.", "p2p_capacity");
  }

  function statsSessions(deviceId?: string) {
    const live = [...byAce.values()]
      .filter((session) => {
        if (!deviceId) return true;
        for (const owner of session.viewerOwners.values()) {
          if (owner === deviceId) return true;
        }
        return false;
      })
      .map((session) => ({
        aceId: session.aceId.slice(0, 6),
        sessionId: session.sessionId,
        viewers: session.viewers.size,
        expiresIn: Math.max(0, Math.round((session.expiresAt - opts.clock.now()) / 1000)),
      }));
    const held = deviceId
      ? []
      : [...draining.values()].map((drain) => ({
        aceId: drain.session.aceId.slice(0, 6),
        sessionId: drain.session.sessionId,
        viewers: 0,
        expiresIn: 0,
      }));
    return [...live, ...held];
  }

  function snapshotStats(deviceId?: string): SessionStats {
    return {
      activeSessions: byAce.size + draining.size,
      maxP2PSessions: opts.maxSessions,
      maxViewersPerSession: opts.maxViewers,
      sessions: statsSessions(deviceId),
    };
  }

  return {
    open(aceId, principal = DEFAULT_PRINCIPAL) {
      const id = normalizeAceId(aceId);
      if (!id) throw new HttpError(400, "El identificador tiene que ser 40 caracteres hexadecimales.");
      if (disposed) throw new HttpError(503, "El gateway se está cerrando.");
      if (principal.role === "lector") {
        const runForDevice = () => withDeviceLock(principal.deviceId, () => openSession(id, principal));
        if (principal.accountId) {
          return withAccountLock(principal.accountId, runForDevice);
        }
        return runForDevice();
      }
      return openSession(id, principal);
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
        session.viewerOwners.delete(playbackId);
        session.viewerAccounts.delete(playbackId);
        if (session.viewers.size === 0) {
          if (viewerGraceMs <= 0) {
            await halt(session);
            notifyEvictionWaiters();
          } else {
            armViewerGrace(session);
            notifyEvictionWaiters();
          }
          return;
        }
        arm(session);
      });
    },

    async releaseDevice(deviceId) {
      const pending: Array<{ sessionId: string; playbackId: string }> = [];
      for (const session of bySession.values()) {
        if (session.state === "stopping") continue;
        for (const [playbackId, owner] of session.viewerOwners) {
          if (owner === deviceId) pending.push({ sessionId: session.sessionId, playbackId });
        }
      }
      for (const item of pending) {
        try {
          await this.release(item.sessionId, item.playbackId);
        } catch (error) {
          if (!(error instanceof HttpError && error.status === 404)) throw error;
        }
      }
    },

    forceStop(sessionId) {
      const initial = bySession.get(sessionId);
      if (!initial) return Promise.resolve();
      return withAceLock(initial.aceId, async () => {
        const session = bySession.get(sessionId);
        if (!session || session.state === "stopping") return;
        await halt(session);
        notifyEvictionWaiters();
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

    beginManifestDelivery(sessionId) {
      const session = bySession.get(sessionId);
      if (!session || session.state === "stopping") return false;
      session.manifestDelivering += 1;
      return true;
    },

    endManifestDelivery(sessionId) {
      const session = bySession.get(sessionId);
      if (!session) return;
      session.manifestDelivering = Math.max(0, session.manifestDelivering - 1);
      if (
        session.manifestDelivering === 0 &&
        session.startupExpired &&
        session.manifestDeliveredAt === null &&
        session.state === "active"
      ) {
        void startupExpire(session.sessionId, session.aceId);
      }
    },

    markManifestDelivered(sessionId) {
      const session = bySession.get(sessionId);
      if (!session || session.state === "stopping") return;
      if (session.manifestDeliveredAt === null) {
        session.manifestDeliveredAt = opts.clock.now();
        session.startupExpired = false;
        session.startupTimer?.cancel();
        session.startupTimer = null;
      }
      arm(session);
    },

    hasActiveViewer(sessionId, deviceId) {
      const session = bySession.get(sessionId);
      if (!session || session.state === "stopping") return false;
      for (const owner of session.viewerOwners.values()) {
        if (owner === deviceId) return true;
      }
      return false;
    },

    stats() {
      return snapshotStats();
    },

    statsForDevice(deviceId) {
      return snapshotStats(deviceId);
    },

    async dispose() {
      disposed = true;
      notifyEvictionWaiters();
      for (const handle of recheckTimers) clearImmediate(handle);
      recheckTimers.clear();
      for (const drain of draining.values()) cancelDrainTimer(drain);
      const pending = [...aceLocks.values()];
      if (pending.length > 0) {
        await Promise.allSettled(pending);
      }
      if (reconcileInflight.size > 0) {
        await Promise.allSettled([...reconcileInflight]);
      }
      const active = [...byAce.values()];
      const held = [...draining.values()].map((drain) => drain.session);
      byAce.clear();
      bySession.clear();
      for (const drain of draining.values()) cancelDrainTimer(drain);
      draining.clear();
      for (const session of [...active, ...held]) {
        session.state = "stopping";
        session.timer?.cancel();
        session.timer = null;
        session.startupTimer?.cancel();
        session.startupTimer = null;
        session.controller.abort();
      }
      await Promise.allSettled(
        [...active, ...held].map(async (session) => {
          let lastMessage = "error";
          for (let attempt = 1; attempt <= DISPOSE_STOP_ATTEMPTS; attempt += 1) {
            try {
              await opts.engine.stop(session.handle);
              log("info", "sesión parada al cerrar", { ace: session.aceId.slice(0, 6) });
              return;
            } catch (error) {
              lastMessage = error instanceof Error ? error.message : "error";
              if (attempt < DISPOSE_STOP_ATTEMPTS) {
                const waitMs = DISPOSE_STOP_BACKOFF_MS[attempt - 1] ?? 300;
                await delay(waitMs);
              }
            }
          }
          log("warn", "no se pudo parar sesión al cerrar tras reintentos", {
            ace: session.aceId.slice(0, 6),
            attempts: DISPOSE_STOP_ATTEMPTS,
            message: lastMessage,
          });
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
