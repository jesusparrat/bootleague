export const NATIVE_STALL_TIMEOUT_MS = 15_000;
export const NATIVE_WATCHDOG_TICK_MS = 3_000;

export type NativeWatchdogSnapshot = {
  lastTime: number;
  lastAdvanceAt: number;
  reloadUsed: boolean;
};

export function createNativeWatchdogSnapshot(currentTime: number, now: number): NativeWatchdogSnapshot {
  return { lastTime: currentTime, lastAdvanceAt: now, reloadUsed: false };
}

export type StallDecision = "ok" | "reload" | "fatal";

export function decideNativeStall(
  snapshot: NativeWatchdogSnapshot,
  currentTime: number,
  now: number,
  paused: boolean,
  ended: boolean,
): StallDecision {
  if (paused || ended) return "ok";
  if (currentTime > snapshot.lastTime + 0.05) {
    return "ok";
  }
  if (now - snapshot.lastAdvanceAt < NATIVE_STALL_TIMEOUT_MS) {
    return "ok";
  }
  if (!snapshot.reloadUsed) return "reload";
  return "fatal";
}

export function afterNativeReload(snapshot: NativeWatchdogSnapshot, now: number): NativeWatchdogSnapshot {
  return { ...snapshot, reloadUsed: true, lastAdvanceAt: now, lastTime: snapshot.lastTime };
}

export function afterNativeTimeAdvance(
  snapshot: NativeWatchdogSnapshot,
  currentTime: number,
  now: number,
): NativeWatchdogSnapshot {
  return { ...snapshot, lastTime: currentTime, lastAdvanceAt: now };
}