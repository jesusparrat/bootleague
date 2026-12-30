export type FullscreenVideoLike = {
  paused: boolean;
  ended: boolean;
  readyState?: number;
  playsInline?: boolean;
  webkitDisplayingFullscreen?: boolean;
  webkitPresentationMode?: "inline" | "fullscreen" | "picture-in-picture" | string;
  webkitSupportsFullscreen?: boolean;
  setAttribute?: (name: string, value: string) => void;
  requestFullscreen?: () => Promise<void> | void;
  webkitRequestFullscreen?: () => Promise<void> | void;
  webkitEnterFullscreen?: () => void;
  webkitExitFullscreen?: () => void;
  play: () => Promise<void> | void;
  addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
  removeEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
};

export type FullscreenContainerLike = {
  requestFullscreen?: () => Promise<void> | void;
  webkitRequestFullscreen?: () => Promise<void> | void;
};

export type FullscreenDocumentLike = {
  fullscreenEnabled?: boolean;
  webkitFullscreenEnabled?: boolean;
  fullscreenElement?: Element | null;
  webkitFullscreenElement?: Element | null;
  exitFullscreen?: () => Promise<void> | void;
  webkitExitFullscreen?: () => Promise<void> | void;
  addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
  removeEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
};

export type FullscreenCapabilityInput = {
  container?: FullscreenContainerLike | null;
  video?: Pick<
    FullscreenVideoLike,
    "requestFullscreen" | "webkitRequestFullscreen" | "webkitEnterFullscreen" | "webkitSupportsFullscreen"
  > | null;
  doc?: Pick<FullscreenDocumentLike, "fullscreenEnabled" | "webkitFullscreenEnabled"> | null;
};

export function ensureInlineVideoAttributes(video: Pick<FullscreenVideoLike, "playsInline" | "setAttribute">): void {
  try {
    video.playsInline = true;
  } catch {
    // Algunos entornos de pruebas exponen playsInline como solo lectura.
  }
  video.setAttribute?.("playsinline", "");
  video.setAttribute?.("webkit-playsinline", "");
}

export type RestoreFullscreenExitTargets = {
  stage?: { scrollIntoView?: (options?: ScrollIntoViewOptions) => void } | null;
  frame?: { getBoundingClientRect?: () => { top: number; bottom: number; height: number } } | null;
  video?: unknown;
  focusTarget?: {
    hidden?: boolean;
    disabled?: boolean;
    focus?: (options?: FocusOptions) => void;
  } | null;
  activeElement?: unknown;
  docBody?: unknown;
  docElement?: unknown;
  viewportHeight?: number;
  dialogOpen?: boolean;
};

/**
 * Tras salir de pantalla completa (especialmente en iOS al volver de apaisado a vertical),
 * devuelve el reproductor al área visible si quedó desplazado y restaura el foco solo si
 * el foco se perdió o seguía dentro del reproductor (sin robarlo a otro control activo).
 */
export function restoreAfterFullscreenExit(targets: RestoreFullscreenExitTargets): void {
  const { stage, frame, video, focusTarget, dialogOpen = false } = targets;
  const viewportHeight = targets.viewportHeight
    ?? (typeof window !== "undefined" ? window.innerHeight : 0);

  if (stage?.scrollIntoView && frame?.getBoundingClientRect && viewportHeight > 0) {
    const rect = frame.getBoundingClientRect();
    const outOfView = rect.height > 0 && (rect.top < 0 || rect.bottom > viewportHeight);
    if (outOfView) {
      stage.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }

  if (dialogOpen || !focusTarget || focusTarget.hidden || focusTarget.disabled) {
    return;
  }

  const hasDoc = typeof document !== "undefined";
  const active = targets.activeElement !== undefined
    ? targets.activeElement
    : (hasDoc ? document.activeElement : null);
  const body = targets.docBody !== undefined ? targets.docBody : (hasDoc ? document.body : null);
  const docEl = targets.docElement !== undefined
    ? targets.docElement
    : (hasDoc ? document.documentElement : null);

  const shouldRestoreFocus =
    active == null
    || active === body
    || active === docEl
    || active === video
    || active === frame
    || active === stage
    || active === focusTarget;

  if (shouldRestoreFocus) {
    focusTarget.focus?.({ preventScroll: true });
  }
}

export function detectFullscreenSupport(input: FullscreenCapabilityInput = {}): boolean {
  const doc = input.doc !== undefined
    ? input.doc
    : (typeof document !== "undefined"
      ? document as Document & { webkitFullscreenEnabled?: boolean }
      : null);
  const container = input.container ?? null;
  const video = input.video ?? null;

  const docEnabled = Boolean(doc && (doc.fullscreenEnabled || doc.webkitFullscreenEnabled));
  const hasContainerApi = Boolean(
    container && (
      typeof container.requestFullscreen === "function"
      || typeof container.webkitRequestFullscreen === "function"
    ),
  );
  const hasStandardVideoApi = Boolean(
    video && (
      typeof video.requestFullscreen === "function"
      || typeof video.webkitRequestFullscreen === "function"
    ),
  );
  const standardSupported = container
    ? docEnabled && (hasContainerApi || hasStandardVideoApi)
    : docEnabled;

  const iosVideoSupported = Boolean(
    video
    && typeof video.webkitEnterFullscreen === "function"
    && video.webkitSupportsFullscreen !== false,
  );

  return standardSupported || iosVideoSupported;
}

export type FullscreenActionResult =
  | { ok: true; mode: "container" | "video" | "none" }
  | { ok: false; message: string };

export type FullscreenNavigatorLike = {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
};

export type FullscreenExitReason = "video" | "container";

export type FullscreenAdapterOptions = {
  container: FullscreenContainerLike;
  video: FullscreenVideoLike;
  doc?: FullscreenDocumentLike;
  nav?: FullscreenNavigatorLike;
  now?: () => number;
  scheduleTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  cancelTimer?: (handle: ReturnType<typeof setTimeout>) => void;
  postExitResumeDelayMs?: number;
  exitPauseGraceMs?: number;
  onChange?: (active: boolean) => void;
  onExit?: (reason: FullscreenExitReason) => void;
  onPlaybackSync?: () => void;
  onResumeBlocked?: (message: string) => void;
};

export type FullscreenAdapter = {
  isSupported(): boolean;
  isActive(): boolean;
  toggle(): Promise<FullscreenActionResult>;
  enter(): Promise<FullscreenActionResult>;
  exit(): Promise<FullscreenActionResult>;
  markManualPause(): void;
  cancelPendingResume(): void;
  destroy(): void;
};

const DEFAULT_POST_EXIT_RESUME_DELAY_MS = 160;
const DEFAULT_EXIT_PAUSE_GRACE_MS = 1000;

function isIosFullscreenDevice(nav: FullscreenNavigatorLike): boolean {
  const ua = nav.userAgent ?? "";
  const platform = nav.platform ?? "";
  const maxTouchPoints = nav.maxTouchPoints ?? 0;
  return /iPhone|iPad|iPod/i.test(ua) || (platform === "MacIntel" && maxTouchPoints > 1);
}

export function createFullscreenAdapter(opts: FullscreenAdapterOptions): FullscreenAdapter {
  const { container, video } = opts;
  const doc = opts.doc ?? (document as unknown as FullscreenDocumentLike);
  const nav = opts.nav ?? (typeof navigator !== "undefined" ? navigator : {});
  const getNow = opts.now ?? (() => Date.now());
  const scheduleTimer = opts.scheduleTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const cancelTimer = opts.cancelTimer ?? ((handle: ReturnType<typeof setTimeout>) => clearTimeout(handle));
  const postExitResumeDelayMs = opts.postExitResumeDelayMs ?? DEFAULT_POST_EXIT_RESUME_DELAY_MS;
  const exitPauseGraceMs = opts.exitPauseGraceMs ?? DEFAULT_EXIT_PAUSE_GRACE_MS;

  let activeMode: "container" | "video" | null = null;
  let webkitFullscreenEnded = false;
  let exitingVideoFullscreen = false;
  let wasPlayingBeforeFullscreen = false;
  let explicitManualPause = false;
  let pausedInFullscreen = false;
  let pausedInFullscreenAt: number | null = null;
  let postExitTimer: ReturnType<typeof setTimeout> | null = null;
  let postExitFollowupTimer: ReturnType<typeof setTimeout> | null = null;
  let operationId = 0;
  let destroyed = false;

  ensureInlineVideoAttributes(video);

  function clearPostExitTimer(): void {
    if (postExitTimer !== null) {
      cancelTimer(postExitTimer);
      postExitTimer = null;
    }
    if (postExitFollowupTimer !== null) {
      cancelTimer(postExitFollowupTimer);
      postExitFollowupTimer = null;
    }
  }

  function schedulePostExitResumeGuard(blockedMessage: string): void {
    if (postExitResumeDelayMs <= 0) return;
    const exitOp = operationId;
    const checkAndResume = () => {
      if (destroyed || exitOp !== operationId || isActive() || explicitManualPause || video.ended) {
        return;
      }
      if (video.paused) {
        attemptInlineResume(blockedMessage);
      } else {
        opts.onPlaybackSync?.();
      }
    };
    postExitTimer = scheduleTimer(() => {
      postExitTimer = null;
      checkAndResume();
    }, postExitResumeDelayMs);
    // En iOS Safari, AVFullScreenViewController puede disparar un segundo pause ~250-400 ms
    // despues de webkitendfullscreen al desmontar la capa nativa de pantalla completa.
    postExitFollowupTimer = scheduleTimer(() => {
      postExitFollowupTimer = null;
      checkAndResume();
    }, Math.round(postExitResumeDelayMs * 2.5));
  }

  function isSupported(): boolean {
    return detectFullscreenSupport({ container, video, doc });
  }

  function isContainerFullscreen(): boolean {
    return Boolean(doc.fullscreenElement ?? doc.webkitFullscreenElement);
  }

  /**
   * Precedencia explícita entre señales WebKit: cualquier señal de salida
   * (`webkitFullscreenEnded`, `webkitPresentationMode === "inline"` o
   * `webkitDisplayingFullscreen === false`) prevalece sobre un valor rezagado
   * de la otra propiedad (`"fullscreen"` o `true`).
   */
  function isVideoFullscreen(): boolean {
    if (
      webkitFullscreenEnded
      || video.webkitPresentationMode === "inline"
      || video.webkitDisplayingFullscreen === false
    ) {
      return false;
    }
    return video.webkitDisplayingFullscreen === true || video.webkitPresentationMode === "fullscreen";
  }

  function isActive(): boolean {
    return isContainerFullscreen() || isVideoFullscreen() || activeMode === "video";
  }

  function notifyChange(): void {
    if (destroyed) return;
    opts.onChange?.(isActive());
  }

  function attemptInlineResume(blockedMessage: string): void {
    try {
      const maybePromise = video.play();
      if (maybePromise && typeof (maybePromise as Promise<void>).then === "function") {
        void (maybePromise as Promise<void>).then(
          () => {
            if (!destroyed) opts.onPlaybackSync?.();
          },
          () => {
            if (!destroyed) opts.onResumeBlocked?.(blockedMessage);
          },
        );
      } else if (!destroyed) {
        opts.onPlaybackSync?.();
      }
    } catch {
      if (!destroyed) opts.onResumeBlocked?.(blockedMessage);
    }
  }

  function onStandardChange(): void {
    if (destroyed) return;
    const wasContainer = activeMode === "container";
    if (isContainerFullscreen()) {
      clearPostExitTimer();
      activeMode = "container";
      if (!wasContainer && !video.paused && !video.ended) {
        wasPlayingBeforeFullscreen = true;
        explicitManualPause = false;
        pausedInFullscreen = false;
        pausedInFullscreenAt = null;
      }
      notifyChange();
      return;
    }
    if (wasContainer) {
      const shouldResume = wasPlayingBeforeFullscreen && !explicitManualPause && !video.ended;
      activeMode = null;
      wasPlayingBeforeFullscreen = false;
      explicitManualPause = false;
      pausedInFullscreen = false;
      pausedInFullscreenAt = null;
      notifyChange();
      opts.onExit?.("container");
      if (shouldResume && video.paused) {
        attemptInlineResume("La reproducción se ha pausado al salir de pantalla completa. Pulsa para reanudar.");
        schedulePostExitResumeGuard("La reproducción se ha pausado al salir de pantalla completa. Pulsa para reanudar.");
      } else if (shouldResume && !video.paused) {
        schedulePostExitResumeGuard("La reproducción se ha pausado al salir de pantalla completa. Pulsa para reanudar.");
      }
      return;
    }
    notifyChange();
  }

  /**
   * En Safari (iOS y macOS), al pulsar la X de salir de pantalla completa, WebKit dispara
   * frecuentemente `pause` unos milisegundos ANTES de cambiar `webkitDisplayingFullscreen`
   * o emitir `webkitendfullscreen`. Guardamos el instante de la pausa: si la salida llega
   * dentro de `exitPauseGraceMs` y no hubo `markManualPause()`, la tratamos como pausa de
   * transición de Safari y reanudamos inline automáticamente. Una pausa prolongada en
   * pantalla completa o una pausa explícita se respetan siempre.
   */
  function onVideoPause(): void {
    if (destroyed) return;
    if (isVideoFullscreen() && !exitingVideoFullscreen) {
      pausedInFullscreen = true;
      pausedInFullscreenAt = getNow();
    }
  }

  function onVideoPlay(): void {
    if (destroyed) return;
    if (isVideoFullscreen() || activeMode === "video" || activeMode === "container") {
      explicitManualPause = false;
      pausedInFullscreen = false;
      pausedInFullscreenAt = null;
      wasPlayingBeforeFullscreen = true;
    }
  }

  function onWebkitPresentationModeChanged(): void {
    if (destroyed) return;
    if (video.webkitPresentationMode === "fullscreen") {
      onWebkitBeginFullscreen();
    } else if (video.webkitPresentationMode === "inline" && (activeMode === "video" || !webkitFullscreenEnded)) {
      exitingVideoFullscreen = true;
    }
  }

  function onWebkitBeginFullscreen(): void {
    if (destroyed) return;
    clearPostExitTimer();
    const alreadyActive = activeMode === "video" && !webkitFullscreenEnded;
    webkitFullscreenEnded = false;
    exitingVideoFullscreen = false;
    activeMode = "video";
    if (!alreadyActive && !video.paused && !video.ended) {
      wasPlayingBeforeFullscreen = true;
      explicitManualPause = false;
      pausedInFullscreen = false;
      pausedInFullscreenAt = null;
    }
    if (!alreadyActive) {
      notifyChange();
    }
  }

  function onWebkitEndFullscreen(): void {
    if (destroyed) return;
    clearPostExitTimer();
    ensureInlineVideoAttributes(video);
    const elapsedSincePause = pausedInFullscreenAt === null ? Number.POSITIVE_INFINITY : getNow() - pausedInFullscreenAt;
    const isTransientSafariExitPause =
      pausedInFullscreen
      && !explicitManualPause
      && elapsedSincePause >= 0
      && elapsedSincePause < exitPauseGraceMs;
    const hadDeliberatePauseInFullscreen =
      explicitManualPause || (pausedInFullscreen && !isTransientSafariExitPause);
    const shouldResume = wasPlayingBeforeFullscreen && !hadDeliberatePauseInFullscreen && !video.ended;

    activeMode = null;
    webkitFullscreenEnded = true;
    exitingVideoFullscreen = false;
    wasPlayingBeforeFullscreen = false;
    explicitManualPause = false;
    pausedInFullscreen = false;
    pausedInFullscreenAt = null;
    notifyChange();
    opts.onExit?.("video");

    if (hadDeliberatePauseInFullscreen && video.paused) {
      opts.onResumeBlocked?.("La reproducción se ha pausado. Pulsa para reanudar.");
      return;
    }

    if (shouldResume && video.paused) {
      attemptInlineResume("La reproducción se ha pausado al salir de pantalla completa. Pulsa para reanudar.");
      schedulePostExitResumeGuard("La reproducción se ha pausado al salir de pantalla completa. Pulsa para reanudar.");
      return;
    }

    opts.onPlaybackSync?.();

    // En iOS Safari a veces el elemento inline se pausa uno o varios frames después de webkitendfullscreen.
    if (shouldResume && !video.paused) {
      schedulePostExitResumeGuard("La reproducción se ha pausado al salir de pantalla completa. Pulsa para reanudar.");
    }
  }

  function enterVideoFullscreen(): FullscreenActionResult {
    try {
      webkitFullscreenEnded = false;
      exitingVideoFullscreen = false;
      video.webkitEnterFullscreen!();
      if (isVideoFullscreen()) {
        notifyChange();
      }
      return { ok: true, mode: "video" };
    } catch {
      wasPlayingBeforeFullscreen = false;
      const message = typeof video.readyState === "number" && video.readyState < 1
        ? "El vídeo aún no está listo para pantalla completa. Espera a que cargue la señal."
        : "No se ha podido abrir pantalla completa en este dispositivo.";
      return { ok: false, message };
    }
  }

  async function enter(): Promise<FullscreenActionResult> {
    if (destroyed) return { ok: true, mode: "none" };
    clearPostExitTimer();
    const mine = ++operationId;
    webkitFullscreenEnded = false;
    exitingVideoFullscreen = false;
    wasPlayingBeforeFullscreen = !video.paused && !video.ended;
    explicitManualPause = false;
    pausedInFullscreen = false;
    pausedInFullscreenAt = null;

    const canVideoFullscreen =
      typeof video.webkitEnterFullscreen === "function" && video.webkitSupportsFullscreen !== false;
    const preferDirectVideoFullscreen =
      canVideoFullscreen
      && (isIosFullscreenDevice(nav) || (doc.fullscreenEnabled === false && !doc.webkitFullscreenEnabled));

    // En iOS llamamos directamente a webkitEnterFullscreen() dentro del gesto de usuario sin await previo.
    if (preferDirectVideoFullscreen) {
      return enterVideoFullscreen();
    }

    const req = container.requestFullscreen ?? container.webkitRequestFullscreen;
    if (typeof req === "function") {
      try {
        await req.call(container);
        if (destroyed || mine !== operationId) return { ok: true, mode: activeMode ?? "none" };
        activeMode = "container";
        notifyChange();
        return { ok: true, mode: "container" };
      } catch {
        if (destroyed || mine !== operationId) return { ok: true, mode: activeMode ?? "none" };
        // Fallback automático a fullscreen nativo de vídeo (p. ej. iOS Safari).
      }
    }

    if (destroyed || mine !== operationId) return { ok: true, mode: activeMode ?? "none" };

    if (canVideoFullscreen) {
      return enterVideoFullscreen();
    }

    wasPlayingBeforeFullscreen = false;
    return {
      ok: false,
      message: "Este navegador no permite pantalla completa en este momento.",
    };
  }

  async function exit(): Promise<FullscreenActionResult> {
    if (destroyed) return { ok: true, mode: "none" };
    clearPostExitTimer();
    const mine = ++operationId;
    const mode = isVideoFullscreen() || activeMode === "video"
      ? "video"
      : isContainerFullscreen() || activeMode === "container"
        ? "container"
        : null;

    if (mode === "video") {
      if (typeof video.webkitExitFullscreen === "function") {
        try {
          exitingVideoFullscreen = true;
          video.webkitExitFullscreen();
          activeMode = null;
          notifyChange();
          return { ok: true, mode: "none" };
        } catch {
          exitingVideoFullscreen = false;
          return { ok: false, message: "No se ha podido salir de pantalla completa." };
        }
      }
      return { ok: false, message: "No se ha podido salir de pantalla completa." };
    }

    if (mode === "container") {
      const exitFn = doc.exitFullscreen ?? doc.webkitExitFullscreen;
      if (typeof exitFn === "function") {
        try {
          await exitFn.call(doc);
          if (destroyed || mine !== operationId) return { ok: true, mode: activeMode ?? "none" };
          activeMode = null;
          notifyChange();
          return { ok: true, mode: "none" };
        } catch {
          if (destroyed || mine !== operationId) return { ok: true, mode: activeMode ?? "none" };
          return { ok: false, message: "No se ha podido salir de pantalla completa." };
        }
      }
    }

    activeMode = null;
    notifyChange();
    return { ok: true, mode: "none" };
  }

  async function toggle(): Promise<FullscreenActionResult> {
    if (isActive()) return exit();
    return enter();
  }

  function markManualPause(): void {
    clearPostExitTimer();
    explicitManualPause = true;
  }

  function cancelPendingResume(): void {
    clearPostExitTimer();
    operationId += 1;
  }

  doc.addEventListener("fullscreenchange", onStandardChange);
  doc.addEventListener("webkitfullscreenchange", onStandardChange);
  video.addEventListener("pause", onVideoPause);
  video.addEventListener("play", onVideoPlay);
  video.addEventListener("playing", onVideoPlay);
  video.addEventListener("webkitpresentationmodechanged", onWebkitPresentationModeChanged);
  video.addEventListener("webkitbeginfullscreen", onWebkitBeginFullscreen);
  video.addEventListener("webkitendfullscreen", onWebkitEndFullscreen);

  return {
    isSupported,
    isActive,
    toggle,
    enter,
    exit,
    markManualPause,
    cancelPendingResume,
    destroy() {
      destroyed = true;
      operationId += 1;
      clearPostExitTimer();
      doc.removeEventListener("fullscreenchange", onStandardChange);
      doc.removeEventListener("webkitfullscreenchange", onStandardChange);
      video.removeEventListener("pause", onVideoPause);
      video.removeEventListener("play", onVideoPlay);
      video.removeEventListener("playing", onVideoPlay);
      video.removeEventListener("webkitpresentationmodechanged", onWebkitPresentationModeChanged);
      video.removeEventListener("webkitbeginfullscreen", onWebkitBeginFullscreen);
      video.removeEventListener("webkitendfullscreen", onWebkitEndFullscreen);
    },
  };
}
