export type FullscreenVideoLike = {
  paused: boolean;
  ended: boolean;
  readyState?: number;
  webkitDisplayingFullscreen?: boolean;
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
  fullscreenElement?: Element | null;
  webkitFullscreenElement?: Element | null;
  exitFullscreen?: () => Promise<void> | void;
  webkitExitFullscreen?: () => Promise<void> | void;
  addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
  removeEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
};

export type FullscreenActionResult =
  | { ok: true; mode: "container" | "video" | "none" }
  | { ok: false; message: string };

export type FullscreenAdapterOptions = {
  container: FullscreenContainerLike;
  video: FullscreenVideoLike;
  doc?: FullscreenDocumentLike;
  onChange?: (active: boolean) => void;
  onResumeBlocked?: (message: string) => void;
};

export type FullscreenAdapter = {
  isActive(): boolean;
  toggle(): Promise<FullscreenActionResult>;
  enter(): Promise<FullscreenActionResult>;
  exit(): Promise<FullscreenActionResult>;
  markManualPause(): void;
  destroy(): void;
};

export function createFullscreenAdapter(opts: FullscreenAdapterOptions): FullscreenAdapter {
  const { container, video } = opts;
  const doc = opts.doc ?? (document as unknown as FullscreenDocumentLike);

  let activeMode: "container" | "video" | null = null;
  let wasPlayingBeforeFullscreen = false;
  let manualPauseInFullscreen = false;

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
    opts.onChange?.(isActive());
  }

  function onStandardChange(): void {
    if (isContainerFullscreen()) {
      activeMode = "container";
    } else if (activeMode === "container") {
      activeMode = null;
    }
    notifyChange();
  }

  function onWebkitBeginFullscreen(): void {
    activeMode = "video";
    notifyChange();
  }

  function onWebkitEndFullscreen(): void {
    const shouldResume = wasPlayingBeforeFullscreen && !manualPauseInFullscreen;
    activeMode = null;
    wasPlayingBeforeFullscreen = false;
    manualPauseInFullscreen = false;
    notifyChange();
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

  async function enter(): Promise<FullscreenActionResult> {
    wasPlayingBeforeFullscreen = !video.paused && !video.ended;
    manualPauseInFullscreen = false;

    const req = container.requestFullscreen ?? container.webkitRequestFullscreen;
    if (typeof req === "function") {
      try {
        await req.call(container);
        activeMode = "container";
        notifyChange();
        return { ok: true, mode: "container" };
      } catch {
        // Fallback automático a fullscreen nativo de vídeo (p. ej. iOS Safari).
      }
    }

    if (typeof video.webkitEnterFullscreen === "function") {
      try {
        video.webkitEnterFullscreen();
        activeMode = "video";
        notifyChange();
        return { ok: true, mode: "video" };
      } catch {
        wasPlayingBeforeFullscreen = false;
        const message = typeof video.readyState === "number" && video.readyState < 1
          ? "El vídeo aún no está listo para pantalla completa. Espera a que cargue la señal."
          : "No se ha podido abrir pantalla completa en este dispositivo.";
        return { ok: false, message };
      }
    }

    wasPlayingBeforeFullscreen = false;
    return {
      ok: false,
      message: "Este navegador no permite pantalla completa en este momento.",
    };
  }

  async function exit(): Promise<FullscreenActionResult> {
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
          activeMode = null;
          notifyChange();
          return { ok: true, mode: "none" };
        } catch {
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
  video.addEventListener("webkitbeginfullscreen", onWebkitBeginFullscreen);
  video.addEventListener("webkitendfullscreen", onWebkitEndFullscreen);

  return {
    isActive,
    toggle,
    enter,
    exit,
    markManualPause,
    destroy() {
      doc.removeEventListener("fullscreenchange", onStandardChange);
      doc.removeEventListener("webkitfullscreenchange", onStandardChange);
      video.removeEventListener("webkitbeginfullscreen", onWebkitBeginFullscreen);
      video.removeEventListener("webkitendfullscreen", onWebkitEndFullscreen);
    },
  };
}
