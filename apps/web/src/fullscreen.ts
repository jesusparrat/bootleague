export type FullscreenVideoLike = {
  paused: boolean;
  ended: boolean;
  readyState?: number;
  webkitDisplayingFullscreen?: boolean;
  webkitSupportsFullscreen?: boolean;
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

export type FullscreenAdapterOptions = {
  container: FullscreenContainerLike;
  video: FullscreenVideoLike;
  doc?: FullscreenDocumentLike;
  nav?: FullscreenNavigatorLike;
  onChange?: (active: boolean) => void;
  onResumeBlocked?: (message: string) => void;
};

export type FullscreenAdapter = {
  isSupported(): boolean;
  isActive(): boolean;
  toggle(): Promise<FullscreenActionResult>;
  enter(): Promise<FullscreenActionResult>;
  exit(): Promise<FullscreenActionResult>;
  markManualPause(): void;
  destroy(): void;
};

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

  let activeMode: "container" | "video" | null = null;
  let wasPlayingBeforeFullscreen = false;
  let manualPauseInFullscreen = false;
  let operationId = 0;
  let destroyed = false;

  function isSupported(): boolean {
    return detectFullscreenSupport({ container, video, doc });
  }

  function isContainerFullscreen(): boolean {
    return Boolean(doc.fullscreenElement ?? doc.webkitFullscreenElement);
  }

  function isVideoFullscreen(): boolean {
    return Boolean(video.webkitDisplayingFullscreen);
  }

  function isActive(): boolean {
    return isContainerFullscreen() || isVideoFullscreen() || activeMode === "video";
  }

  function notifyChange(): void {
    if (destroyed) return;
    opts.onChange?.(isActive());
  }

  function onStandardChange(): void {
    if (destroyed) return;
    if (isContainerFullscreen()) {
      activeMode = "container";
    } else if (activeMode === "container") {
      activeMode = null;
    }
    notifyChange();
  }

  function onVideoPause(): void {
    if (destroyed) return;
    if (video.webkitDisplayingFullscreen === true) {
      manualPauseInFullscreen = true;
    }
  }

  function onWebkitBeginFullscreen(): void {
    if (destroyed) return;
    activeMode = "video";
    notifyChange();
  }

  function onWebkitEndFullscreen(): void {
    if (destroyed) return;
    const hadManualPause = manualPauseInFullscreen;
    const shouldResume = wasPlayingBeforeFullscreen && !hadManualPause;
    activeMode = null;
    wasPlayingBeforeFullscreen = false;
    manualPauseInFullscreen = false;
    notifyChange();
    if (hadManualPause && video.paused) {
      opts.onResumeBlocked?.("La reproducción se ha pausado. Pulsa para reanudar.");
      return;
    }
    if (shouldResume && video.paused) {
      try {
        const maybePromise = video.play();
        if (maybePromise && typeof (maybePromise as Promise<void>).catch === "function") {
          void (maybePromise as Promise<void>).catch(() => {
            opts.onResumeBlocked?.("La reproducción se ha pausado al salir de pantalla completa. Pulsa para reanudar.");
          });
        }
      } catch {
        opts.onResumeBlocked?.("La reproducción se ha pausado al salir de pantalla completa. Pulsa para reanudar.");
      }
    }
  }

  function enterVideoFullscreen(): FullscreenActionResult {
    try {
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
    const mine = ++operationId;
    wasPlayingBeforeFullscreen = !video.paused && !video.ended;
    manualPauseInFullscreen = false;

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
    const mine = ++operationId;
    const mode = isVideoFullscreen() || activeMode === "video"
      ? "video"
      : isContainerFullscreen() || activeMode === "container"
        ? "container"
        : null;

    if (mode === "video") {
      if (typeof video.webkitExitFullscreen === "function") {
        try {
          video.webkitExitFullscreen();
          activeMode = null;
          notifyChange();
          return { ok: true, mode: "none" };
        } catch {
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
    manualPauseInFullscreen = true;
  }

  doc.addEventListener("fullscreenchange", onStandardChange);
  doc.addEventListener("webkitfullscreenchange", onStandardChange);
  video.addEventListener("pause", onVideoPause);
  video.addEventListener("webkitbeginfullscreen", onWebkitBeginFullscreen);
  video.addEventListener("webkitendfullscreen", onWebkitEndFullscreen);

  return {
    isSupported,
    isActive,
    toggle,
    enter,
    exit,
    markManualPause,
    destroy() {
      destroyed = true;
      operationId += 1;
      doc.removeEventListener("fullscreenchange", onStandardChange);
      doc.removeEventListener("webkitfullscreenchange", onStandardChange);
      video.removeEventListener("pause", onVideoPause);
      video.removeEventListener("webkitbeginfullscreen", onWebkitBeginFullscreen);
      video.removeEventListener("webkitendfullscreen", onWebkitEndFullscreen);
    },
  };
}
