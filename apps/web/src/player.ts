import { ApiError, type Api, type SessionTelemetry } from "./api.ts";
import {
  createHlsRecoveryCounters,
  decideHlsFatalError,
  markHlsPlaying,
  type HlsRecoveryCounters,
} from "./hls-recovery.ts";
import {
  afterNativeReload,
  afterNativeTimeAdvance,
  createNativeWatchdogSnapshot,
  decideNativeStall,
  decideNativeStartup,
  NATIVE_WATCHDOG_TICK_MS,
  recordNativeTimeout,
  resetNativeWatchdog,
  type NativeWatchdogSnapshot,
} from "./native-watchdog.ts";
import { waitForPlayableManifest, type ManifestWaitFailureReason } from "./manifest-wait.ts";
import { statPollIntervalMs, readStatError } from "./stat-poll.ts";
import { createPeersTracker, readUpstreamReason, recordIncident } from "./diagnostics.ts";
import {
  detectFullscreenSupport,
  ensureInlineVideoAttributes,
  type FullscreenContainerLike,
  type FullscreenDocumentLike,
} from "./fullscreen.ts";
import type HlsJs from "hls.js";

export type PlayerPhase =
  | "idle"
  | "connecting"
  | "ready"
  | "playing"
  | "paused"
  | "buffering"
  | "ended"
  | "error";

export const REBUFFER_STALL_MS = 4500;
export const REBUFFER_ANNOUNCE_MS = 1500;
export const HLS_STARTUP_TIMEOUT_MS = 28_000;
const HLS_STARTUP_TICK_MS = 1_000;
const HLS_STARTUP_503_RETRY_MS = 1_000;

const STARTUP_TIMEOUT_HLS_DETAILS = new Set([
  "manifestLoadTimeOut",
  "levelLoadTimeOut",
]);

const STARTUP_FATAL_HLS_DETAILS = new Set([
  "manifestLoadError",
  "manifestLoadTimeOut",
  "manifestParsingError",
  "levelLoadError",
  "levelLoadTimeOut",
  "levelEmptyError",
]);

export type PlayerState = {
  phase: PlayerPhase;
  message: string;
  telemetry: SessionTelemetry | null;
  hasPlayedCurrentGeneration: boolean;
  rebufferStalled: boolean;
  rebufferAnnounced: boolean;
};

export type PlayerFailureKind =
  | "auth"
  | "forbidden"
  | "rate_limit"
  | "network"
  | "timeout"
  | "stream"
  | "unsupported"
  | "unknown";

export type PlayerFailure = {
  message: string;
  telemetry: SessionTelemetry | null;
  kind: PlayerFailureKind;
  status?: number;
};

export type PlayerCallbacks = {
  onFatal?: (failure: PlayerFailure) => void;
  onManualPause?: () => void;
  onSourceSwitch?: () => void;
  loadHls?: () => Promise<{ default: typeof HlsJs }>;
  startupTimeoutMs?: number;
};

export type PlayerCapabilities = {
  volumeControl: boolean;
  nativeControlsFallback: boolean;
  fullscreen: boolean;
};

export type PlayerSnapshot = {
  phase: PlayerPhase;
  message: string;
  telemetry: SessionTelemetry | null;
  live: boolean;
  sourceTitle: string | null;
  aceId: string | null;
  muted: boolean;
  volume: number;
  nativeMode: boolean;
  capabilities: PlayerCapabilities;
};

export type Player = {
  play(aceId: string, title: string): Promise<void>;
  resume(): Promise<void>;
  pause(): void;
  stop(): Promise<void>;
  syncFromVideo(pausedMessage?: string): void;
  destroy(): Promise<void>;
  currentAce(): string | null;
  getSnapshot(): PlayerSnapshot;
  subscribe(listener: (snapshot: PlayerSnapshot) => void): () => void;
  toggleMute(): void;
  setVolume(volume: number): void;
};

export type NavigatorLike = {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
};

export type FullscreenCapableVideo = Partial<HTMLVideoElement> & {
  webkitEnterFullscreen?: () => void;
  webkitSupportsFullscreen?: boolean;
  webkitRequestFullscreen?: () => Promise<void> | void;
};

export function detectPlayerCapabilities(
  video: FullscreenCapableVideo,
  nav: NavigatorLike = typeof navigator !== "undefined" ? navigator : {},
  doc?: Pick<FullscreenDocumentLike, "fullscreenEnabled" | "webkitFullscreenEnabled"> | null,
  container?: FullscreenContainerLike | null,
): PlayerCapabilities {
  const ua = nav.userAgent ?? "";
  const platform = nav.platform ?? "";
  const maxTouchPoints = nav.maxTouchPoints ?? 0;
  const isIos = /iPhone|iPad|iPod/i.test(ua) || (platform === "MacIntel" && maxTouchPoints > 1);
  return {
    volumeControl: !isIos,
    nativeControlsFallback: isIos,
    fullscreen: detectFullscreenSupport({ video, doc, container }),
  };
}

let mediaSessionOwner: symbol | null = null;

export function createPlayer(
  video: HTMLVideoElement,
  api: Api,
  token: string | null,
  onState: (state: PlayerState) => void,
  callbacks: PlayerCallbacks = {},
): Player {
  const loadHls = callbacks.loadHls ?? (() => import("hls.js"));
  const startupTimeoutMs = callbacks.startupTimeoutMs ?? HLS_STARTUP_TIMEOUT_MS;
  const instanceOwner = Symbol("bootleague-player");
  let hls: HlsJs | null = null;
  let current: { aceId: string; playbackId: string; sessionId: string; manifestUrl: string } | null = null;
  let currentTitle: string | null = null;
  const snapshotListeners = new Set<(snapshot: PlayerSnapshot) => void>();
  const capabilities = detectPlayerCapabilities(
    video,
    typeof navigator !== "undefined" ? navigator : {},
    undefined,
    video.parentElement,
  );
  let generation = 0;
  let activeVideoGeneration: number | null = null;
  let hasPlayedCurrentGeneration = false;
  let switchingSource = false;
  let statTimer: number | null = null;
  let networkRetryTimer: number | null = null;
  let preheatAbort: AbortController | null = null;
  let nativeMode = false;
  let phase: PlayerPhase = "idle";
  let message = "";
  let telemetry: SessionTelemetry | null = null;
  let stableStatPolls = 0;
  let pollingPaused = false;
  let hlsRecovery: HlsRecoveryCounters = createHlsRecoveryCounters();
  let nativeWatchdogTimer: number | null = null;
  let nativeWatchdog: NativeWatchdogSnapshot | null = null;
  let nativeWatchdogGeneration: number | null = null;
  let nativeReloadPending = false;
  let nativeReloadUsed = false;
  let nativeStartupTimer: number | null = null;
  let nativeStartupAt = 0;
  let hlsStartupTimer: number | null = null;
  let hlsStartupAt = 0;
  let rebufferEpisode = 0;
  let rebufferEpisodeActive = false;
  let rebufferStallTimer: number | null = null;
  let rebufferAnnounceTimer: number | null = null;
  let rebufferStalled = false;
  let rebufferAnnounced = false;
  const peersTracker = createPeersTracker();
  let lastStatError: string | undefined;

  function bufferAheadSec(): number {
    const { buffered, currentTime } = video;
    try {
      for (let i = 0; i < buffered.length; i += 1) {
        if (currentTime >= buffered.start(i) - 0.1 && currentTime <= buffered.end(i)) {
          return Math.max(0, buffered.end(i) - currentTime);
        }
      }
    } catch {
      return 0;
    }
    return 0;
  }

  function buildSnapshot(): PlayerSnapshot {
    const rawVol = typeof video.volume === "number" && Number.isFinite(video.volume) ? video.volume : 1;
    const volume = Math.min(1, Math.max(0, rawVol));
    return {
      phase,
      message,
      telemetry,
      live: Boolean(current) && (phase === "playing" || phase === "buffering" || phase === "paused" || phase === "ready"),
      sourceTitle: current ? currentTitle : null,
      aceId: current?.aceId ?? null,
      muted: Boolean(video.muted),
      volume,
      nativeMode,
      capabilities,
    };
  }

  function notifySnapshots() {
    if (snapshotListeners.size === 0) return;
    const snap = buildSnapshot();
    for (const listener of snapshotListeners) {
      listener(snap);
    }
  }

  function clearRebufferTimers() {
    if (rebufferStallTimer !== null) {
      window.clearTimeout(rebufferStallTimer);
      rebufferStallTimer = null;
    }
    if (rebufferAnnounceTimer !== null) {
      window.clearTimeout(rebufferAnnounceTimer);
      rebufferAnnounceTimer = null;
    }
    rebufferEpisodeActive = false;
    rebufferStalled = false;
    rebufferAnnounced = false;
  }

  function syncRebufferEpisode(nextPhase: PlayerPhase) {
    const isMidStreamRebuffer = nextPhase === "buffering" && hasPlayedCurrentGeneration;
    if (!isMidStreamRebuffer) {
      clearRebufferTimers();
      return;
    }
    if (rebufferEpisodeActive) return;
    rebufferEpisodeActive = true;
    const episode = ++rebufferEpisode;
    rebufferStalled = false;
    rebufferAnnounced = false;
    rebufferAnnounceTimer = window.setTimeout(() => {
      rebufferAnnounceTimer = null;
      if (episode !== rebufferEpisode || !rebufferEpisodeActive || phase !== "buffering" || !hasPlayedCurrentGeneration) {
        return;
      }
      if (!rebufferAnnounced) {
        rebufferAnnounced = true;
        emit({});
      }
    }, REBUFFER_ANNOUNCE_MS);
    rebufferStallTimer = window.setTimeout(() => {
      rebufferStallTimer = null;
      if (episode !== rebufferEpisode || !rebufferEpisodeActive || phase !== "buffering" || !hasPlayedCurrentGeneration) {
        return;
      }
      if (!rebufferStalled) {
        rebufferStalled = true;
        emit({});
      }
    }, REBUFFER_STALL_MS);
  }

  function emit(next: Partial<PlayerState>) {
    if (next.phase !== undefined) phase = next.phase;
    if (next.message !== undefined) message = next.message;
    if (next.telemetry !== undefined) telemetry = next.telemetry;
    if (next.hasPlayedCurrentGeneration !== undefined) {
      hasPlayedCurrentGeneration = next.hasPlayedCurrentGeneration;
    }
    syncRebufferEpisode(phase);
    onState({
      phase,
      message,
      telemetry,
      hasPlayedCurrentGeneration,
      rebufferStalled,
      rebufferAnnounced,
    });
    notifySnapshots();
  }

  function stopStatPolling() {
    if (statTimer !== null) {
      window.clearTimeout(statTimer);
      statTimer = null;
    }
  }

  function stopNetworkRetry() {
    if (networkRetryTimer !== null) {
      window.clearTimeout(networkRetryTimer);
      networkRetryTimer = null;
    }
  }

  function stopNativeWatchdog() {
    if (nativeWatchdogTimer !== null) {
      window.clearInterval(nativeWatchdogTimer);
      nativeWatchdogTimer = null;
    }
    nativeWatchdog = null;
    nativeWatchdogGeneration = null;
    nativeReloadPending = false;
    nativeReloadUsed = false;
    stopNativeStartup();
  }

  function stopNativeStartup() {
    if (nativeStartupTimer !== null) {
      window.clearInterval(nativeStartupTimer);
      nativeStartupTimer = null;
    }
  }

  function stopHlsStartupTimer() {
    if (hlsStartupTimer !== null) {
      window.clearInterval(hlsStartupTimer);
      hlsStartupTimer = null;
    }
  }

  function startHlsStartupTimer(mine: number) {
    stopHlsStartupTimer();
    if (startupTimeoutMs <= 0) return;
    hlsStartupAt = Date.now();
    const tickMs = Math.min(HLS_STARTUP_TICK_MS, Math.max(25, Math.floor(startupTimeoutMs / 2)));
    hlsStartupTimer = window.setInterval(() => {
      if (mine !== generation || !current || hasPlayedCurrentGeneration || phase === "ready") {
        stopHlsStartupTimer();
        return;
      }
      if (document.hidden) {
        hlsStartupAt = Date.now();
        return;
      }
      if (Date.now() - hlsStartupAt < startupTimeoutMs) return;
      stopHlsStartupTimer();
      recordIncident({
        source: "hls",
        detail: "Tiempo de arranque agotado sin primer fotograma.",
      });
      void invokeFatal(
        mine,
        "La fuente no ha respondido a tiempo.",
        "timeout",
      );
    }, tickMs);
  }

  /** Gracia de arranque P2P: solo hasta el primer `playing`. Pausada con la app oculta. */
  function startNativeStartupGrace(mine: number) {
    stopNativeStartup();
    nativeStartupAt = Date.now();
    nativeStartupTimer = window.setInterval(() => {
      if (mine !== generation || !nativeMode || !current) return;
      if (document.hidden) return;
      if (decideNativeStartup(nativeStartupAt, Date.now()) === "wait") return;
      stopNativeStartup();
      recordNativeTimeout("startup");
      void invokeFatal(
        mine,
        "El directo no ha arrancado a tiempo. Prueba otra fuente o vuelve a intentarlo.",
        "timeout",
      );
    }, NATIVE_WATCHDOG_TICK_MS);
  }

  function scheduleStatPoll(sessionId: string, mine: number) {
    stopStatPolling();
    if (pollingPaused || mine !== generation) return;

    const poll = () => {
      void api.sessionStat(sessionId).then((result) => {
        if (mine !== generation) return;
        const nextTelemetry = result.available ? result.stat : null;
        emit({ telemetry: nextTelemetry });
        const statError = readStatError(result.statError);
        if (statError && statError !== lastStatError) {
          recordIncident({ source: "stat", statError, detail: "El motor no ha dado estadísticas." });
        }
        lastStatError = statError;
        if (peersTracker.observe(nextTelemetry, Date.now())) {
          recordIncident({
            source: "stat",
            cause: "no_peers",
            detail: "Sin pares en varias lecturas seguidas.",
          });
        }
        if (phase === "playing") {
          stableStatPolls += 1;
          if (!video.paused) {
            markHlsPlaying(hlsRecovery, Date.now());
          }
        }
      }).catch((error: unknown) => {
        if (error instanceof ApiError && mine === generation) {
          recordIncident({
            source: "stat",
            status: error.status,
            code: error.code,
            upstreamReason: error.upstreamReason,
            detail: "Falla la consulta de estadísticas.",
          });
        }
        // Si la consulta puntual falla, mantenemos el último estado conocido.
      }).finally(() => {
        if (mine !== generation || pollingPaused) return;
        const interval = statPollIntervalMs(phase, stableStatPolls);
        statTimer = window.setTimeout(poll, interval);
      });
    };
    poll();
  }

  async function invokeFatal(
    mine: number,
    fallbackMessage: string,
    kind: PlayerFailureKind = "stream",
    status?: number,
  ) {
    const snapshot = telemetry;
    await releaseCurrent(true);
    if (mine !== generation) return;
    if (callbacks.onFatal) {
      callbacks.onFatal({
        message: fallbackMessage,
        telemetry: snapshot,
        kind,
        ...(status !== undefined ? { status } : {}),
      });
      return;
    }
    emit({
      phase: "error",
      message: fallbackMessage,
      telemetry: snapshot,
    });
  }

  function startNativeWatchdog(mine: number) {
    if (nativeWatchdogTimer !== null) {
      window.clearInterval(nativeWatchdogTimer);
      nativeWatchdogTimer = null;
    }
    stopNativeStartup();
    const now = Date.now();
    nativeWatchdog = {
      ...createNativeWatchdogSnapshot(video.currentTime, now),
      reloadUsed: nativeReloadUsed,
    };
    nativeWatchdogGeneration = mine;
    nativeWatchdogTimer = window.setInterval(() => {
      if (mine !== generation || !nativeMode || !current || !nativeWatchdog) return;
      if (document.hidden) return;
      const tickNow = Date.now();
      if (video.currentTime > nativeWatchdog.lastTime + 0.05) {
        nativeWatchdog = afterNativeTimeAdvance(nativeWatchdog, video.currentTime, tickNow);
        return;
      }
      const decision = decideNativeStall(
        nativeWatchdog,
        video.currentTime,
        tickNow,
        video.paused,
        video.ended,
      );
      if (decision === "ok") return;
      if (decision === "reload" && current) {
        nativeWatchdog = afterNativeReload(nativeWatchdog, tickNow);
        nativeReloadPending = true;
        nativeReloadUsed = true;
        const url = current.manifestUrl;
        video.pause();
        video.removeAttribute("src");
        video.load();
        video.src = url;
        void video.play().catch(() => {
          if (mine === generation && current) {
            emit({ phase: "ready", message: "Pulsa para reanudar." });
          }
        }).finally(() => {
          if (mine === generation) {
            nativeReloadPending = false;
          }
        });
        return;
      }
      recordNativeTimeout("stall");
      void invokeFatal(
        mine,
        "El directo se ha quedado parado. Prueba otra fuente o vuelve a intentarlo.",
      );
    }, NATIVE_WATCHDOG_TICK_MS);
  }

  const onVisibility = () => {
    if (document.hidden) {
      pollingPaused = true;
      stopStatPolling();
      return;
    }
    pollingPaused = false;
    stableStatPolls = 0;
    // Al volver a primer plano los contadores arrancan de cero: nada de fallos falsos.
    if (nativeWatchdog) {
      nativeWatchdog = resetNativeWatchdog(nativeWatchdog, video.currentTime, Date.now());
    }
    nativeStartupAt = Date.now();
    hlsStartupAt = Date.now();
    const sessionId = current?.sessionId;
    if (sessionId) {
      scheduleStatPoll(sessionId, generation);
    }
  };

  const onPageHide = (event: PageTransitionEvent) => {
    if (event.persisted) return;
    const leaving = current;
    generation += 1;
    activeVideoGeneration = null;
    hasPlayedCurrentGeneration = false;
    stopStatPolling();
    stopNetworkRetry();
    stopNativeWatchdog();
    stopHlsStartupTimer();
    clearRebufferTimers();
    rebufferEpisode += 1;
    preheatAbort?.abort();
    preheatAbort = null;
    nativeMode = false;
    hls?.destroy();
    hls = null;
    current = null;
    currentTitle = null;
    video.pause();
    video.removeAttribute("src");
    video.load();
    if (!leaving) return;
    const headers = new Headers();
    if (token) headers.set("authorization", `Bearer ${token}`);
    void fetch(`/v1/sessions/${leaving.sessionId}/viewers/${leaving.playbackId}`, {
      method: "DELETE",
      headers,
      credentials: "same-origin",
      keepalive: true,
    });
  };

  function isVideoEventActive(): boolean {
    return !switchingSource && Boolean(current) && activeVideoGeneration === generation;
  }

  function hasFirstVideoFrame(): boolean {
    return typeof video.readyState !== "number" || video.readyState >= 2;
  }

  function confirmFirstFramePlayback(): void {
    if (!isVideoEventActive() || video.paused || video.ended) return;
    if (!hasFirstVideoFrame()) return;
    const wasFirstPlay = !hasPlayedCurrentGeneration;
    hasPlayedCurrentGeneration = true;
    stopHlsStartupTimer();
    markHlsPlaying(hlsRecovery, Date.now());
    if (phase !== "playing" || wasFirstPlay) {
      emit({ phase: "playing", message: "Señal en marcha." });
    }
    if (nativeMode && current && nativeWatchdogGeneration !== generation) {
      startNativeWatchdog(generation);
    }
  }

  const onPlaying = () => {
    if (!isVideoEventActive()) return;
    if (!hasFirstVideoFrame()) return;
    const wasFirstPlay = !hasPlayedCurrentGeneration;
    hasPlayedCurrentGeneration = true;
    stopHlsStartupTimer();
    markHlsPlaying(hlsRecovery, Date.now());
    if (phase !== "playing" || wasFirstPlay) {
      emit({ phase: "playing", message: "Señal en marcha." });
    }
    if (nativeMode && current && nativeWatchdogGeneration !== generation) {
      startNativeWatchdog(generation);
    }
  };

  const onLoadedData = () => {
    confirmFirstFramePlayback();
  };

  const onTimeUpdate = () => {
    if (!hasPlayedCurrentGeneration) {
      confirmFirstFramePlayback();
    }
  };

  const onPause = () => {
    if (!isVideoEventActive() || nativeReloadPending || !video.paused || !hasPlayedCurrentGeneration) {
      return;
    }
    if (video.ended) {
      emit({ phase: "ended", message: "La emisión ha terminado." });
      return;
    }
    if (phase === "playing" || phase === "buffering" || phase === "ready") {
      emit({ phase: "paused", message: "En pausa." });
    }
  };

  const onWaiting = () => {
    if (!isVideoEventActive() || video.paused || video.ended) return;
    if (phase !== "buffering") {
      emit({ phase: "buffering", message: "Esperando buffer." });
    }
  };

  const onStalled = () => {
    if (!isVideoEventActive() || video.paused || video.ended) return;
    if (phase !== "buffering") {
      emit({ phase: "buffering", message: "Señal detenida, esperando buffer." });
    }
  };

  const onCanPlay = () => {
    if (!isVideoEventActive() || video.ended) return;
    if (!video.paused && phase === "buffering") {
      emit({ phase: "playing", message: "Señal en marcha." });
      return;
    }
    if (video.paused && phase === "connecting") {
      emit({ phase: "ready", message: "Señal lista. Pulsa para reproducir." });
    }
  };

  const onEnded = () => {
    if (!isVideoEventActive()) return;
    emit({ phase: "ended", message: "La emisión ha terminado." });
  };

  const onVideoError = () => {
    if (!isVideoEventActive() || !nativeMode || nativeReloadPending) return;
    const mine = generation;
    const manifestUrl = current!.manifestUrl;
    if (!nativeReloadUsed) {
      nativeReloadPending = true;
      nativeReloadUsed = true;
      if (nativeWatchdog) nativeWatchdog = afterNativeReload(nativeWatchdog, Date.now());
      nativeStartupAt = Date.now();
      video.pause();
      video.removeAttribute("src");
      video.load();
      video.src = manifestUrl;
      void video.play().catch(() => {
        if (mine === generation && current) {
          emit({ phase: "ready", message: "Pulsa para reanudar." });
        }
      }).finally(() => {
        if (mine === generation) {
          nativeReloadPending = false;
        }
      });
      return;
    }
    recordNativeTimeout("video_error");
    void invokeFatal(
      mine,
      "El reproductor no ha podido abrir el directo. Prueba otra fuente o vuelve a intentarlo.",
      "stream",
    );
  };

  const onVolumeChange = () => {
    notifySnapshots();
  };

  const onWebkitEndFullscreen = () => {
    ensureInlineVideoAttributes(video);
    if (nativeWatchdog) {
      nativeWatchdog = resetNativeWatchdog(nativeWatchdog, video.currentTime, Date.now());
    }
    nativeStartupAt = Date.now();
    hlsStartupAt = Date.now();
  };

  ensureInlineVideoAttributes(video);
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pagehide", onPageHide);
  video.addEventListener("playing", onPlaying);
  video.addEventListener("loadeddata", onLoadedData);
  video.addEventListener("timeupdate", onTimeUpdate);
  video.addEventListener("pause", onPause);
  video.addEventListener("waiting", onWaiting);
  video.addEventListener("stalled", onStalled);
  video.addEventListener("canplay", onCanPlay);
  video.addEventListener("ended", onEnded);
  video.addEventListener("error", onVideoError);
  video.addEventListener("volumechange", onVolumeChange);
  video.addEventListener("webkitendfullscreen", onWebkitEndFullscreen);

  async function releaseCurrent(silent = false) {
    switchingSource = true;
    activeVideoGeneration = null;
    hasPlayedCurrentGeneration = false;
    clearRebufferTimers();
    rebufferEpisode += 1;
    stopStatPolling();
    stopNetworkRetry();
    stopNativeWatchdog();
    stopHlsStartupTimer();
    preheatAbort?.abort();
    preheatAbort = null;
    nativeMode = false;
    hls?.destroy();
    hls = null;
    video.pause();
    video.removeAttribute("src");
    video.load();
    const previous = current;
    current = null;
    currentTitle = null;
    switchingSource = false;
    if (!previous) return;
    try {
      await api.release(previous.sessionId, previous.playbackId);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return;
      if (!silent) emit({ message: "No se ha podido avisar al motor para que pare." });
    }
  }

  const playerApi: Player = {
    currentAce: () => current?.aceId ?? null,

    getSnapshot: () => buildSnapshot(),

    subscribe(listener) {
      snapshotListeners.add(listener);
      listener(buildSnapshot());
      return () => {
        snapshotListeners.delete(listener);
      };
    },

    toggleMute() {
      video.muted = !video.muted;
      notifySnapshots();
    },

    setVolume(volume: number) {
      if (!capabilities.volumeControl) return;
      const clamped = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
      try {
        video.volume = clamped;
      } catch {
        // Algunos navegadores móviles mantienen el volumen en solo lectura.
      }
      if (clamped > 0 && video.muted) {
        video.muted = false;
      }
      notifySnapshots();
    },

    async resume() {
      if (!current) return;
      try {
        await video.play();
        emit({ phase: "playing", message: "Señal en marcha." });
      } catch {
        emit({ phase: "ready", message: "Pulsa el vídeo para empezar." });
      }
    },

    pause() {
      callbacks.onManualPause?.();
      video.pause();
      if (current && !video.ended) {
        emit({ phase: "paused", message: "En pausa." });
      }
    },

    syncFromVideo(pausedMessage?: string) {
      if (!isVideoEventActive() || nativeReloadPending) return;
      if (video.ended) {
        emit({ phase: "ended", message: "La emisión ha terminado." });
        return;
      }
      if (video.paused) {
        emit({ phase: "paused", message: pausedMessage ?? "En pausa." });
        return;
      }
      emit({ phase: "playing", message: "Señal en marcha." });
    },

    async stop() {
      const mine = ++generation;
      stableStatPolls = 0;
      hlsRecovery = createHlsRecoveryCounters();
      callbacks.onManualPause?.();
      await releaseCurrent();
      if (mine !== generation) return;
      emit({ phase: "idle", message: "", telemetry: null });
    },

    async destroy() {
      generation += 1;
      activeVideoGeneration = null;
      callbacks.onSourceSwitch?.();
      clearMediaSessionHandlers(instanceOwner);
      snapshotListeners.clear();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("loadeddata", onLoadedData);
      video.removeEventListener("timeupdate", onTimeUpdate);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("waiting", onWaiting);
      video.removeEventListener("stalled", onStalled);
      video.removeEventListener("canplay", onCanPlay);
      video.removeEventListener("ended", onEnded);
      video.removeEventListener("error", onVideoError);
      video.removeEventListener("volumechange", onVolumeChange);
      video.removeEventListener("webkitendfullscreen", onWebkitEndFullscreen);
      await releaseCurrent(true);
    },

    async play(aceId, title) {
      const mine = ++generation;
      stableStatPolls = 0;
      hlsRecovery = createHlsRecoveryCounters();
      peersTracker.reset();
      lastStatError = undefined;
      callbacks.onSourceSwitch?.();
      await releaseCurrent(true);
      if (mine !== generation) return;
      currentTitle = title;
      emit({ phase: "connecting", message: "Conectando señal...", telemetry: null });

      let session;
      try {
        session = await api.open(aceId);
      } catch (error) {
        if (mine !== generation) return;
        const status = error instanceof ApiError ? error.status : undefined;
        const kind = classifyOpenError(error);
        const message = formatOpenErrorMessage(error, kind);
        recordIncident({
          source: "api",
          status,
          code: error instanceof ApiError ? error.code : undefined,
          upstreamReason: error instanceof ApiError ? error.upstreamReason : undefined,
          detail: "No se ha podido abrir la sesión.",
        });
        if (callbacks.onFatal) {
          callbacks.onFatal({
            message,
            telemetry: null,
            kind,
            ...(status !== undefined ? { status } : {}),
          });
          return;
        }
        emit({
          phase: "error",
          message,
          telemetry: null,
        });
        return;
      }
      if (mine !== generation) {
        await api.release(session.sessionId, session.playbackId).catch(() => undefined);
        return;
      }
      if (!session.manifestUrl.startsWith("/v1/hls/")) {
        await api.release(session.sessionId, session.playbackId).catch(() => undefined);
        const message = "El servidor ha devuelto una ruta que no es suya.";
        if (callbacks.onFatal) {
          callbacks.onFatal({ message, telemetry: null, kind: "stream" });
          return;
        }
        emit({ phase: "error", message, telemetry: null });
        return;
      }

      const mediaHandlers = {
        onPlay: () => {
          void playerApi.resume();
        },
        onPause: () => {
          playerApi.pause();
        },
        onStop: () => {
          void playerApi.stop();
        },
      };

      try {
        const nativeSupported = supportsNativeHls(video);
        const preferNative = nativeSupported && !hasStandardMse();

        if (!preferNative) {
          const { default: Hls } = await loadHls();
          if (mine !== generation) {
            await api.release(session.sessionId, session.playbackId).catch(() => undefined);
            return;
          }
          if (Hls.isSupported()) {
            current = {
              aceId,
              playbackId: session.playbackId,
              sessionId: session.sessionId,
              manifestUrl: session.manifestUrl,
            };
            if (!pollingPaused) scheduleStatPoll(session.sessionId, mine);

            const player = new Hls({
              enableWorker: true,
              manifestLoadingTimeOut: 12_000,
              manifestLoadingMaxRetry: 6,
              manifestLoadingRetryDelay: 1_000,
              manifestLoadingMaxRetryTimeout: 2_000,
              levelLoadingTimeOut: 12_000,
              levelLoadingMaxRetry: 4,
              fragLoadingMaxRetry: 4,
              xhrSetup(xhr) {
                xhr.withCredentials = true;
                if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
              },
              fetchSetup(context, initParams: RequestInit) {
                const headers = new Headers(initParams.headers ?? undefined);
                if (token) headers.set("Authorization", `Bearer ${token}`);
                return new Request(context.url, { ...initParams, headers, credentials: "same-origin" });
              },
            });
            hls = player;

            player.on(Hls.Events.MANIFEST_PARSED, () => {
              if (mine !== generation) return;
              video.play().then(() => {
                if (mine !== generation) return;
                markHlsPlaying(hlsRecovery, Date.now());
                if (hasFirstVideoFrame() && hasPlayedCurrentGeneration) {
                  emit({ phase: "playing", message: "Señal en marcha." });
                }
              }).catch(() => {
                if (mine !== generation) return;
                stopHlsStartupTimer();
                emit({ phase: "ready", message: "Señal lista. Pulsa para reproducir." });
              });
            });

            player.on(Hls.Events.FRAG_BUFFERED, () => {
              if (mine !== generation) return;
              if (phase === "playing" && !video.paused) {
                markHlsPlaying(hlsRecovery, Date.now());
              }
            });

            player.on(Hls.Events.ERROR, (_event, data) => {
              if (mine !== generation || !data.fatal) return;
              const details = data as {
                type: string;
                details?: string;
                fatal: boolean;
                response?: { code?: number };
                networkDetails?: unknown;
              };
              const status = details.response?.code;
              recordIncident({
                source: "hls",
                hlsType: details.type,
                hlsDetails: details.details,
                fatal: details.fatal,
                status: status || undefined,
                upstreamReason: readUpstreamReason(details.networkDetails),
                detail: "Error de hls.js.",
              });
              if (status === 401) {
                void invokeFatal(
                  mine,
                  "Tu sesión ha caducado o no es válida. Vuelve a entrar.",
                  "auth",
                  status,
                );
                return;
              }
              if (status === 403) {
                void invokeFatal(
                  mine,
                  "No tienes permiso para reproducir este canal.",
                  "forbidden",
                  status,
                );
                return;
              }
              if (status === 429) {
                void invokeFatal(
                  mine,
                  "Demasiadas peticiones o límite de sesiones alcanzado. Espera un momento.",
                  "rate_limit",
                  status,
                );
                return;
              }
              if (!hasPlayedCurrentGeneration && status === 503) {
                const elapsed = Date.now() - hlsStartupAt;
                const remaining = startupTimeoutMs > 0 ? startupTimeoutMs - elapsed : 0;
                if (startupTimeoutMs > 0 && (document.hidden || remaining > 0)) {
                  const baseRetryMs = Math.min(
                    HLS_STARTUP_503_RETRY_MS,
                    Math.max(25, Math.floor(startupTimeoutMs / 4)),
                  );
                  const delayMs = document.hidden
                    ? HLS_STARTUP_503_RETRY_MS
                    : Math.min(baseRetryMs, remaining);
                  const isManifestError =
                    details.details === "manifestLoadError"
                    || details.details === "manifestLoadTimeOut";
                  stopNetworkRetry();
                  networkRetryTimer = window.setTimeout(() => {
                    networkRetryTimer = null;
                    if (mine !== generation || !current || hasPlayedCurrentGeneration) return;
                    if (isManifestError) {
                      player.loadSource(current.manifestUrl);
                    } else {
                      player.startLoad();
                    }
                  }, delayMs);
                  return;
                }
                void invokeFatal(
                  mine,
                  "La fuente no ha respondido a tiempo.",
                  "timeout",
                  status,
                );
                return;
              }
              const isStartupUpstreamFailure =
                !hasPlayedCurrentGeneration
                && (
                  (typeof status === "number" && status >= 500)
                  || (details.details !== undefined && STARTUP_FATAL_HLS_DETAILS.has(details.details))
                );
              if (isStartupUpstreamFailure) {
                const isStartupTimeout =
                  (status === undefined || status === 0)
                  && details.details !== undefined
                  && STARTUP_TIMEOUT_HLS_DETAILS.has(details.details);
                void invokeFatal(
                  mine,
                  isStartupTimeout
                    ? "La fuente no ha respondido a tiempo."
                    : "La fuente no ha entregado vídeo a tiempo.",
                  isStartupTimeout ? "timeout" : "stream",
                  status,
                );
                return;
              }
              const decision = decideHlsFatalError(data, hlsRecovery, Date.now(), bufferAheadSec());
              if (decision.action === "micro-cut") {
                stopNetworkRetry();
                networkRetryTimer = window.setTimeout(() => {
                  networkRetryTimer = null;
                  if (mine !== generation) return;
                  player.startLoad();
                }, decision.delayMs);
                return;
              }
              if (decision.action === "retry-network") {
                stopNetworkRetry();
                networkRetryTimer = window.setTimeout(() => {
                  networkRetryTimer = null;
                  if (mine !== generation) return;
                  player.startLoad();
                }, decision.delayMs);
                return;
              }
              if (decision.action === "retry-media") {
                player.recoverMediaError();
                return;
              }
              void invokeFatal(
                mine,
                "El motor no ha entregado vídeo. Prueba otra fuente o vuelve a intentarlo.",
                "stream",
              );
            });

            activeVideoGeneration = mine;
            startHlsStartupTimer(mine);
            player.loadSource(session.manifestUrl);
            player.attachMedia(video);
            setMediaMetadata(title, mediaHandlers, instanceOwner);
            return;
          }
        }

        if (!nativeSupported) {
          await api.release(session.sessionId, session.playbackId).catch(() => undefined);
          const message = "Este navegador no soporta vídeo HLS.";
          if (callbacks.onFatal) {
            callbacks.onFatal({ message, telemetry: null, kind: "unsupported" });
            return;
          }
          emit({ phase: "error", message, telemetry: null });
          return;
        }

        current = {
          aceId,
          playbackId: session.playbackId,
          sessionId: session.sessionId,
          manifestUrl: session.manifestUrl,
        };
        if (!pollingPaused) scheduleStatPoll(session.sessionId, mine);
        const abort = new AbortController();
        preheatAbort = abort;

        let ready = false;
        const manifestFailure: { reason: ManifestWaitFailureReason } = { reason: "timeout" };
        try {
          ready = await waitForPlayableManifest(session.manifestUrl, token, abort.signal, {
            onFailureReason: (reason) => {
              manifestFailure.reason = reason;
            },
          });
        } catch (error) {
          if (mine !== generation) return;
          preheatAbort = null;
          const status = error && typeof error === "object" && "status" in error
            ? Number((error as { status?: unknown }).status)
            : undefined;
          if (status === 401) {
            await invokeFatal(
              mine,
              "Tu sesión ha caducado o no es válida. Vuelve a entrar.",
              "auth",
              status,
            );
            return;
          }
          if (status === 403) {
            await invokeFatal(
              mine,
              "No tienes permiso para reproducir este canal.",
              "forbidden",
              status,
            );
            return;
          }
          throw error;
        }
        if (mine !== generation) return;
        preheatAbort = null;

        if (!ready) {
          await invokeFatal(
            mine,
            "El motor no ha entregado vídeo a tiempo. Prueba otra fuente o vuelve a intentarlo.",
            manifestFailure.reason === "error" ? "stream" : "timeout",
          );
          return;
        }

        nativeMode = true;
        activeVideoGeneration = mine;
        startNativeStartupGrace(mine);
        video.src = session.manifestUrl;
        setMediaMetadata(title, mediaHandlers, instanceOwner);
        try {
          await video.play();
          if (mine !== generation) return;
          if (hasFirstVideoFrame() && hasPlayedCurrentGeneration) {
            emit({ phase: "playing", message: "Señal en marcha." });
          }
        } catch {
          if (mine !== generation) return;
          stopNativeStartup();
          emit({ phase: "ready", message: "Señal lista. Pulsa para reproducir." });
        }
      } catch (error) {
        if (current?.sessionId === session.sessionId && current.playbackId === session.playbackId) {
          await releaseCurrent(true);
        } else {
          await api.release(session.sessionId, session.playbackId).catch(() => undefined);
        }
        if (mine !== generation) return;
        const message = error instanceof Error && error.message
          ? `No se ha podido iniciar el reproductor: ${error.message}`
          : "No se ha podido iniciar el reproductor.";
        recordIncident({
          source: "hls",
          detail: "Fallo inesperado al inicializar el reproductor HLS.",
        });
        if (callbacks.onFatal) {
          callbacks.onFatal({ message, telemetry, kind: "stream" });
          return;
        }
        emit({ phase: "error", message, telemetry });
      }
    },
  };

  return playerApi;
}

export function classifyOpenError(error: unknown): PlayerFailureKind {
  if (error instanceof ApiError) {
    if (error.status === 401) return "auth";
    if (error.status === 403) return "forbidden";
    if (error.status === 429) return "rate_limit";
    if (error.code === "timeout" || error.status === 408) return "timeout";
    if (error.status === 0) return "network";
    return "stream";
  }
  if (error instanceof TypeError) return "network";
  return "stream";
}

function formatOpenErrorMessage(error: unknown, kind: PlayerFailureKind): string {
  if (kind === "auth") return "Tu sesión ha caducado o no es válida. Vuelve a entrar.";
  if (kind === "rate_limit") {
    return error instanceof Error && error.message
      ? error.message
      : "Demasiadas peticiones o límite de sesiones alcanzado. Espera un momento.";
  }
  if (kind === "timeout") {
    return "La fuente no ha respondido a tiempo.";
  }
  if (kind === "network") {
    return "Sin conexión con el servidor. Comprueba la red y vuelve a intentarlo.";
  }
  return error instanceof Error && error.message ? error.message : "No se ha abierto el canal.";
}

export function supportsNativeHls(video: HTMLVideoElement): boolean {
  return video.canPlayType("application/vnd.apple.mpegurl") !== "";
}

function hasStandardMse(): boolean {
  return typeof window !== "undefined" && typeof window.MediaSource !== "undefined";
}

type MediaActionHandlers = {
  onPlay: () => void;
  onPause: () => void;
  onStop: () => void;
};

function setMediaMetadata(title: string, handlers: MediaActionHandlers | undefined, owner: symbol) {
  if (!("mediaSession" in navigator)) return;
  try {
    if (typeof MediaMetadata !== "undefined") {
      navigator.mediaSession.metadata = new MediaMetadata({ title });
    }
  } catch {
    // Algunos entornos no soportan MediaMetadata.
  }
  if (!handlers || typeof navigator.mediaSession.setActionHandler !== "function") return;
  mediaSessionOwner = owner;
  const bind = (action: MediaSessionAction, fn: () => void) => {
    try {
      navigator.mediaSession.setActionHandler(action, fn);
    } catch {
      // Acción no soportada por este navegador.
    }
  };
  bind("play", handlers.onPlay);
  bind("pause", handlers.onPause);
  bind("stop", handlers.onStop);
}

function clearMediaSessionHandlers(owner: symbol) {
  if (mediaSessionOwner !== owner) return;
  mediaSessionOwner = null;
  if (!("mediaSession" in navigator) || typeof navigator.mediaSession.setActionHandler !== "function") return;
  for (const action of ["play", "pause", "stop"] as const) {
    try {
      navigator.mediaSession.setActionHandler(action, null);
    } catch {
      // Acción no soportada por este navegador.
    }
  }
}
