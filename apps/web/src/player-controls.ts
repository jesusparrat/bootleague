import type { PlayerPhase, PlayerSnapshot } from "./player.ts";

export type PlayerControlsElements = {
  frame: HTMLElement;
  video: HTMLVideoElement;
  bar: HTMLElement;
  playPauseButton: HTMLButtonElement;
  muteButton: HTMLButtonElement;
  volumeInput: HTMLInputElement;
  volumeGroup?: HTMLElement | null;
  volumeHud?: HTMLElement | null;
  liveIndicator: HTMLElement;
  fullscreenButton: HTMLButtonElement;
};

export type PlayerControlsActions = {
  onPlay(): void;
  onPause(): void;
  onToggleMute(): void;
  onSetVolume(volume: number): void;
  onToggleFullscreen(): void;
};

export type PlayerControlsOptions = {
  isBlocked?: () => boolean;
  isFullscreen?: () => boolean;
  isFullscreenSupported?: () => boolean;
  autoHideMs?: number;
  customControlsSupported?: boolean;
};

export type PlayerControlsController = {
  update(snapshot: PlayerSnapshot): void;
  syncFullscreen(active: boolean): void;
  reveal(): void;
  isNativeControlsActive(): boolean;
  isVisible(): boolean;
  destroy(): void;
};

export function shouldUseNativeControls(input: {
  nativeFullscreen: boolean;
  nativeControlsFallback: boolean;
  customControlsSupported: boolean;
}): boolean {
  if (input.nativeFullscreen) return true;
  if (!input.customControlsSupported) return true;
  return input.nativeControlsFallback && !input.customControlsSupported;
}

export function shouldKeepControlsVisible(input: {
  phase: PlayerPhase;
  hasFocusInBar: boolean;
  nativeFullscreen: boolean;
}): boolean {
  if (input.nativeFullscreen) return false;
  if (input.hasFocusInBar) return true;
  return input.phase !== "playing";
}

export function isEditableOrInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.closest("[contenteditable=''], [contenteditable='true'], [contenteditable='plaintext-only']")) {
    return true;
  }
  const tag = target.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  if (tag === "button" || tag === "a" || tag === "summary") return true;
  if (target.closest("button, a[href], summary, [role='button'], [role='tab']")) return true;
  return false;
}

const DEFAULT_AUTO_HIDE_MS = 4_000;
const VOLUME_WHEEL_STEP = 0.05;
const VOLUME_HUD_HIDE_MS = 900;

export function createPlayerControls(
  elements: PlayerControlsElements,
  actions: PlayerControlsActions,
  options: PlayerControlsOptions = {},
): PlayerControlsController {
  const autoHideMs = options.autoHideMs ?? DEFAULT_AUTO_HIDE_MS;
  const customSupported = options.customControlsSupported ?? true;
  let lastSnapshot: PlayerSnapshot = {
    phase: "idle",
    message: "",
    telemetry: null,
    live: false,
    sourceTitle: null,
    aceId: null,
    muted: Boolean(elements.video.muted),
    volume: typeof elements.video.volume === "number" ? elements.video.volume : 1,
    nativeMode: false,
    capabilities: {
      volumeControl: true,
      nativeControlsFallback: false,
      fullscreen: true,
    },
  };
  let fullscreenActive = false;
  let nativeFullscreen = Boolean(
    (elements.video as HTMLVideoElement & { webkitDisplayingFullscreen?: boolean }).webkitDisplayingFullscreen,
  );
  let visible = true;
  let hideTimer: number | null = null;
  let volumeHudTimer: number | null = null;
  let suppressNextClick = false;
  let destroyed = false;

  function clearVolumeHudTimer(): void {
    if (volumeHudTimer !== null) {
      window.clearTimeout(volumeHudTimer);
      volumeHudTimer = null;
    }
  }

  function showVolumeHud(volume: number, muted: boolean): void {
    const hud = elements.volumeHud;
    if (!hud) return;
    clearVolumeHudTimer();
    const pct = muted || volume <= 0 ? 0 : Math.round(volume * 100);
    hud.textContent = pct === 0 ? "Silenciado" : `Volumen ${pct}%`;
    hud.hidden = false;
    hud.dataset.visible = "true";
    volumeHudTimer = window.setTimeout(() => {
      volumeHudTimer = null;
      if (destroyed) return;
      hud.dataset.visible = "false";
      hud.hidden = true;
    }, VOLUME_HUD_HIDE_MS);
  }

  function hasFocusInBar(): boolean {
    const active = document.activeElement;
    return active instanceof Node ? elements.bar.contains(active) : false;
  }

  function clearHideTimer(): void {
    if (hideTimer !== null) {
      window.clearTimeout(hideTimer);
      hideTimer = null;
    }
  }

  function isNativeControlsActive(): boolean {
    return shouldUseNativeControls({
      nativeFullscreen,
      nativeControlsFallback: lastSnapshot.capabilities.nativeControlsFallback,
      customControlsSupported: customSupported,
    });
  }

  function applyVisibility(): void {
    const useNative = isNativeControlsActive();
    elements.video.controls = useNative;
    const hideBar = useNative
      || lastSnapshot.phase === "idle"
      || lastSnapshot.phase === "connecting"
      || lastSnapshot.phase === "error"
      || !visible;
    elements.bar.hidden = useNative
      || lastSnapshot.phase === "idle"
      || lastSnapshot.phase === "connecting";
    elements.bar.dataset.visible = hideBar ? "false" : "true";
    elements.frame.dataset.controlsVisible = hideBar ? "false" : "true";
  }

  function scheduleHide(): void {
    clearHideTimer();
    if (destroyed) return;
    if (isNativeControlsActive()) return;
    if (shouldKeepControlsVisible({
      phase: lastSnapshot.phase,
      hasFocusInBar: hasFocusInBar(),
      nativeFullscreen,
    })) {
      visible = true;
      applyVisibility();
      return;
    }
    hideTimer = window.setTimeout(() => {
      hideTimer = null;
      if (destroyed) return;
      if (shouldKeepControlsVisible({
        phase: lastSnapshot.phase,
        hasFocusInBar: hasFocusInBar(),
        nativeFullscreen,
      })) {
        visible = true;
        applyVisibility();
        return;
      }
      visible = false;
      applyVisibility();
    }, autoHideMs);
  }

  function reveal(): void {
    if (destroyed) return;
    visible = true;
    applyVisibility();
    scheduleHide();
  }

  function isFullscreenSupported(): boolean {
    if (options.isFullscreenSupported) {
      return options.isFullscreenSupported();
    }
    return lastSnapshot.capabilities.fullscreen;
  }

  function syncFullscreenButton(): void {
    const supported = isFullscreenSupported();
    const active = supported && fullscreenActive;
    elements.fullscreenButton.hidden = !supported;
    elements.fullscreenButton.disabled = !supported;
    elements.fullscreenButton.dataset.fullscreen = active ? "true" : "false";
    elements.fullscreenButton.setAttribute("aria-pressed", active ? "true" : "false");
    elements.fullscreenButton.setAttribute(
      "aria-label",
      active ? "Salir de pantalla completa" : "Pantalla completa",
    );
    elements.fullscreenButton.title = active ? "Salir de pantalla completa (f)" : "Pantalla completa (f)";
    const label = elements.fullscreenButton.querySelector<HTMLElement>(".pc-btn-label");
    if (label) {
      label.textContent = active ? "Salir" : "Pantalla completa";
    }
  }

  function renderSnapshot(snapshot: PlayerSnapshot): void {
    lastSnapshot = snapshot;
    const isPlayingOrBuffering = snapshot.phase === "playing" || snapshot.phase === "buffering";
    const canTogglePlayback = snapshot.phase === "playing"
      || snapshot.phase === "paused"
      || snapshot.phase === "ready"
      || snapshot.phase === "buffering";

    elements.playPauseButton.disabled = !canTogglePlayback;
    const playText = isPlayingOrBuffering ? "Pausar" : "Reproducir";
    elements.playPauseButton.setAttribute("aria-label", playText);
    elements.playPauseButton.title = `${playText} (Espacio)`;
    elements.playPauseButton.dataset.state = isPlayingOrBuffering ? "playing" : "paused";
    const playLabel = elements.playPauseButton.querySelector<HTMLElement>(".pc-btn-label");
    if (playLabel) {
      playLabel.textContent = isPlayingOrBuffering ? "Pausa" : "Reproducir";
    }

    elements.liveIndicator.hidden = !snapshot.live;

    const muted = snapshot.muted || snapshot.volume === 0;
    const muteText = muted ? "Activar sonido" : "Silenciar";
    elements.muteButton.setAttribute("aria-pressed", muted ? "true" : "false");
    elements.muteButton.setAttribute("aria-label", muteText);
    elements.muteButton.title = `${muteText} (m)`;
    elements.muteButton.dataset.muted = muted ? "true" : "false";
    const muteLabel = elements.muteButton.querySelector<HTMLElement>(".pc-btn-label");
    if (muteLabel) {
      muteLabel.textContent = muted ? "Sin sonido" : "Sonido";
    }

    const showVolume = snapshot.capabilities.volumeControl;
    elements.volumeInput.hidden = !showVolume;
    elements.volumeInput.disabled = !showVolume;
    if (showVolume) {
      elements.volumeInput.value = String(muted ? 0 : snapshot.volume);
    }

    syncFullscreenButton();

    if (shouldKeepControlsVisible({
      phase: snapshot.phase,
      hasFocusInBar: hasFocusInBar(),
      nativeFullscreen,
    })) {
      visible = true;
      clearHideTimer();
    } else if (!visible && snapshot.phase !== "playing") {
      visible = true;
    }

    applyVisibility();
    if (snapshot.phase === "playing") {
      scheduleHide();
    }
  }

  function onPlayPauseClick(): void {
    reveal();
    if (lastSnapshot.phase === "playing" || lastSnapshot.phase === "buffering") {
      actions.onPause();
    } else {
      actions.onPlay();
    }
  }

  function onMuteClick(): void {
    reveal();
    actions.onToggleMute();
  }

  function onVolumeInput(): void {
    reveal();
    const next = Number(elements.volumeInput.value);
    if (Number.isFinite(next)) {
      const clamped = Math.min(1, Math.max(0, next));
      actions.onSetVolume(clamped);
      showVolumeHud(clamped, clamped === 0);
    }
  }

  function onVolumeWheel(event: WheelEvent): void {
    if (destroyed) return;
    if (options.isBlocked?.()) return;
    if (isNativeControlsActive()) return;
    if (!lastSnapshot.capabilities.volumeControl) return;
    if (lastSnapshot.phase === "idle") return;
    if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return;

    event.preventDefault();
    reveal();
    const base = lastSnapshot.muted ? 0 : lastSnapshot.volume;
    const direction = event.deltaY < 0 ? 1 : -1;
    const next = Math.round(Math.min(1, Math.max(0, base + direction * VOLUME_WHEEL_STEP)) * 100) / 100;
    elements.volumeInput.value = String(next);
    actions.onSetVolume(next);
    showVolumeHud(next, next === 0);
  }

  function onFullscreenClick(): void {
    if (!isFullscreenSupported()) return;
    reveal();
    actions.onToggleFullscreen();
  }

  function onFramePointerMove(event: PointerEvent): void {
    if (event.pointerType === "touch") return;
    reveal();
  }

  function onFramePointerDown(event: PointerEvent): void {
    if (isNativeControlsActive()) return;
    if (lastSnapshot.phase === "playing" && !visible && event.pointerType === "touch") {
      suppressNextClick = true;
      reveal();
      return;
    }
    if (event.target === elements.video && lastSnapshot.phase === "playing" && visible) {
      return;
    }
    reveal();
  }

  function onVideoClick(event: MouseEvent): void {
    if (isNativeControlsActive()) return;
    if (suppressNextClick) {
      suppressNextClick = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (lastSnapshot.phase === "playing") {
      if (visible) {
        clearHideTimer();
        visible = false;
        applyVisibility();
      } else {
        reveal();
      }
      return;
    }
    reveal();
  }

  function onFocusIn(): void {
    visible = true;
    clearHideTimer();
    applyVisibility();
  }

  function onFocusOut(): void {
    window.setTimeout(() => {
      if (destroyed) return;
      if (!hasFocusInBar() && lastSnapshot.phase === "playing") {
        scheduleHide();
      }
    }, 0);
  }

  function onWebkitBeginFullscreen(): void {
    nativeFullscreen = true;
    fullscreenActive = true;
    clearHideTimer();
    applyVisibility();
    syncFullscreenButton();
  }

  function onWebkitEndFullscreen(): void {
    nativeFullscreen = false;
    fullscreenActive = Boolean(
      document.fullscreenElement
      ?? (document as Document & { webkitFullscreenElement?: Element | null }).webkitFullscreenElement,
    );
    visible = true;
    applyVisibility();
    syncFullscreenButton();
    scheduleHide();
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.repeat) return;
    if (options.isBlocked?.()) return;
    if (isEditableOrInteractiveTarget(event.target)) return;

    const isSpace = event.key === " " || event.code === "Space";
    if (isSpace) {
      if (lastSnapshot.phase === "idle" || lastSnapshot.phase === "error" || lastSnapshot.phase === "connecting") {
        return;
      }
      event.preventDefault();
      reveal();
      if (lastSnapshot.phase === "playing" || lastSnapshot.phase === "buffering") {
        actions.onPause();
      } else {
        actions.onPlay();
      }
      return;
    }

    if (event.key === "f" || event.key === "F") {
      if (lastSnapshot.phase === "idle" || !isFullscreenSupported()) return;
      event.preventDefault();
      reveal();
      actions.onToggleFullscreen();
      return;
    }

    if (event.key === "m" || event.key === "M") {
      if (lastSnapshot.phase === "idle") return;
      event.preventDefault();
      reveal();
      actions.onToggleMute();
    }
  }

  const wheelTargets: HTMLElement[] = elements.volumeGroup
    ? [elements.volumeGroup]
    : [elements.muteButton, elements.volumeInput];

  elements.playPauseButton.addEventListener("click", onPlayPauseClick);
  elements.muteButton.addEventListener("click", onMuteClick);
  elements.volumeInput.addEventListener("input", onVolumeInput);
  for (const target of wheelTargets) {
    target.addEventListener("wheel", onVolumeWheel, { passive: false });
  }
  elements.fullscreenButton.addEventListener("click", onFullscreenClick);
  elements.frame.addEventListener("pointermove", onFramePointerMove);
  elements.frame.addEventListener("pointerdown", onFramePointerDown);
  elements.video.addEventListener("click", onVideoClick);
  elements.bar.addEventListener("focusin", onFocusIn);
  elements.bar.addEventListener("focusout", onFocusOut);
  elements.video.addEventListener("webkitbeginfullscreen", onWebkitBeginFullscreen);
  elements.video.addEventListener("webkitendfullscreen", onWebkitEndFullscreen);
  document.addEventListener("keydown", onKeyDown);

  renderSnapshot(lastSnapshot);

  return {
    update: renderSnapshot,
    syncFullscreen(active: boolean) {
      fullscreenActive = active;
      if (!active) {
        nativeFullscreen = false;
      }
      syncFullscreenButton();
      if (active) {
        reveal();
      } else {
        visible = true;
        applyVisibility();
        scheduleHide();
      }
    },
    reveal,
    isNativeControlsActive,
    isVisible: () => visible && !elements.bar.hidden,
    destroy() {
      destroyed = true;
      clearHideTimer();
      clearVolumeHudTimer();
      elements.playPauseButton.removeEventListener("click", onPlayPauseClick);
      elements.muteButton.removeEventListener("click", onMuteClick);
      elements.volumeInput.removeEventListener("input", onVolumeInput);
      for (const target of wheelTargets) {
        target.removeEventListener("wheel", onVolumeWheel);
      }
      elements.fullscreenButton.removeEventListener("click", onFullscreenClick);
      elements.frame.removeEventListener("pointermove", onFramePointerMove);
      elements.frame.removeEventListener("pointerdown", onFramePointerDown);
      elements.video.removeEventListener("click", onVideoClick);
      elements.bar.removeEventListener("focusin", onFocusIn);
      elements.bar.removeEventListener("focusout", onFocusOut);
      elements.video.removeEventListener("webkitbeginfullscreen", onWebkitBeginFullscreen);
      elements.video.removeEventListener("webkitendfullscreen", onWebkitEndFullscreen);
      document.removeEventListener("keydown", onKeyDown);
    },
  };
}
