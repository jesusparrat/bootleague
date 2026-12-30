import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import {
  createPlayerControls,
  isEditableOrInteractiveTarget,
  shouldKeepControlsVisible,
  shouldUseNativeControls,
} from "../src/player-controls.ts";
import { detectPlayerCapabilities, type PlayerSnapshot } from "../src/player.ts";

function installDom() {
  const win = new Window({ url: "http://localhost/" });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevNode = globalThis.Node;

  Object.defineProperty(globalThis, "window", { value: win, configurable: true });
  Object.defineProperty(globalThis, "document", { value: win.document, configurable: true });
  Object.defineProperty(globalThis, "HTMLElement", { value: win.HTMLElement, configurable: true });
  Object.defineProperty(globalThis, "Node", { value: win.Node, configurable: true });

  win.document.body.innerHTML = `
    <div id="stage-frame">
      <video id="video" playsinline></video>
      <div id="player-controls" hidden>
        <button type="button" id="pc-play-pause"><span class="pc-btn-label">Reproducir</span></button>
        <span id="pc-live" hidden>DIRECTO</span>
        <button type="button" id="pc-mute"><span class="pc-btn-label">Sonido</span></button>
        <input id="pc-volume" type="range" min="0" max="1" step="0.05" value="1" />
        <button type="button" id="fullscreen"><span class="pc-btn-label">Pantalla completa</span></button>
      </div>
      <input id="search" type="search" />
      <div id="editable" contenteditable="true"></div>
      <button type="button" id="other-btn">Otro</button>
    </div>
  `;

  return {
    win,
    doc: win.document,
    restore() {
      Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true });
      Object.defineProperty(globalThis, "document", { value: prevDocument, configurable: true });
      Object.defineProperty(globalThis, "HTMLElement", { value: prevHTMLElement, configurable: true });
      Object.defineProperty(globalThis, "Node", { value: prevNode, configurable: true });
    },
  };
}

function makeSnapshot(overrides: Partial<PlayerSnapshot> = {}): PlayerSnapshot {
  return {
    phase: "playing",
    message: "Señal en marcha.",
    telemetry: null,
    live: true,
    sourceTitle: "Canal 1",
    aceId: "0123456789abcdef0123456789abcdef01234567",
    muted: false,
    volume: 0.8,
    nativeMode: false,
    capabilities: {
      volumeControl: true,
      nativeControlsFallback: false,
      fullscreen: true,
    },
    ...overrides,
  };
}

describe("player-controls helpers", () => {
  it("decide controles nativos siempre en fullscreen nativo de WebKit o sin soporte custom", () => {
    assert.equal(shouldUseNativeControls({
      nativeFullscreen: true,
      nativeControlsFallback: false,
      customControlsSupported: true,
    }), true);

    assert.equal(shouldUseNativeControls({
      nativeFullscreen: false,
      nativeControlsFallback: true,
      customControlsSupported: false,
    }), true);

    assert.equal(shouldUseNativeControls({
      nativeFullscreen: false,
      nativeControlsFallback: true,
      customControlsSupported: true,
    }), false);
  });

  it("mantiene controles visibles en pausa, buffering, error, listo o con foco", () => {
    assert.equal(shouldKeepControlsVisible({ phase: "paused", hasFocusInBar: false, nativeFullscreen: false }), true);
    assert.equal(shouldKeepControlsVisible({ phase: "buffering", hasFocusInBar: false, nativeFullscreen: false }), true);
    assert.equal(shouldKeepControlsVisible({ phase: "error", hasFocusInBar: false, nativeFullscreen: false }), true);
    assert.equal(shouldKeepControlsVisible({ phase: "ready", hasFocusInBar: false, nativeFullscreen: false }), true);
    assert.equal(shouldKeepControlsVisible({ phase: "playing", hasFocusInBar: true, nativeFullscreen: false }), true);
    assert.equal(shouldKeepControlsVisible({ phase: "playing", hasFocusInBar: false, nativeFullscreen: false }), false);
  });

  it("detecta capacidades de volumen y fallback iOS", () => {
    const ios = detectPlayerCapabilities({}, { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" });
    assert.equal(ios.volumeControl, false);
    assert.equal(ios.nativeControlsFallback, true);

    const ipadOs = detectPlayerCapabilities({}, { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform: "MacIntel", maxTouchPoints: 5 });
    assert.equal(ipadOs.volumeControl, false);
    assert.equal(ipadOs.nativeControlsFallback, true);

    const desktop = detectPlayerCapabilities(
      {},
      { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0", platform: "Linux x86_64", maxTouchPoints: 0 },
      { fullscreenEnabled: true },
    );
    assert.equal(desktop.volumeControl, true);
    assert.equal(desktop.nativeControlsFallback, false);
    assert.equal(desktop.fullscreen, true);

    const unsupported = detectPlayerCapabilities(
      {},
      { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0", platform: "Linux x86_64", maxTouchPoints: 0 },
      { fullscreenEnabled: false, webkitFullscreenEnabled: false },
    );
    assert.equal(unsupported.fullscreen, false);

    const iosFallback = detectPlayerCapabilities(
      { webkitEnterFullscreen: () => undefined, webkitSupportsFullscreen: true },
      { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" },
      { fullscreenEnabled: false },
    );
    assert.equal(iosFallback.fullscreen, true);

    const iosBlocked = detectPlayerCapabilities(
      { webkitEnterFullscreen: () => undefined, webkitSupportsFullscreen: false },
      { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" },
      { fullscreenEnabled: false },
    );
    assert.equal(iosBlocked.fullscreen, false);
  });
});

describe("player-controls lifecycle", () => {
  let restoreDom: (() => void) | null = null;

  afterEach(() => {
    restoreDom?.();
    restoreDom = null;
  });

  it("renderiza snapshot, oculta volumen en iOS y cambia a controles nativos en webkitbeginfullscreen", () => {
    const env = installDom();
    restoreDom = env.restore;
    const { doc, win } = env;

    const frame = doc.querySelector("#stage-frame") as unknown as HTMLElement;
    const video = doc.querySelector("#video") as unknown as HTMLVideoElement;
    const bar = doc.querySelector("#player-controls") as unknown as HTMLElement;
    const playPauseButton = doc.querySelector("#pc-play-pause") as unknown as HTMLButtonElement;
    const muteButton = doc.querySelector("#pc-mute") as unknown as HTMLButtonElement;
    const volumeInput = doc.querySelector("#pc-volume") as unknown as HTMLInputElement;
    const liveIndicator = doc.querySelector("#pc-live") as unknown as HTMLElement;
    const fullscreenButton = doc.querySelector("#fullscreen") as unknown as HTMLButtonElement;

    const emitted: string[] = [];
    const controls = createPlayerControls(
      { frame, video, bar, playPauseButton, muteButton, volumeInput, liveIndicator, fullscreenButton },
      {
        onPlay: () => emitted.push("play"),
        onPause: () => emitted.push("pause"),
        onToggleMute: () => emitted.push("mute"),
        onSetVolume: (v) => emitted.push(`vol:${v}`),
        onToggleFullscreen: () => emitted.push("fs"),
      },
      { autoHideMs: 60_000 },
    );

    // Desktop playing
    controls.update(makeSnapshot());
    assert.equal(bar.hidden, false);
    assert.equal(video.controls, false);
    assert.equal(liveIndicator.hidden, false);
    assert.equal(volumeInput.hidden, false);
    assert.equal(playPauseButton.getAttribute("aria-label"), "Pausar");

    // iOS inline hides volume slider
    controls.update(makeSnapshot({
      capabilities: { volumeControl: false, nativeControlsFallback: true, fullscreen: true },
    }));
    assert.equal(volumeInput.hidden, true);
    assert.equal(bar.hidden, false);
    assert.equal(video.controls, false);

    // Entering native WebKit fullscreen forces native controls ON and hides custom bar
    video.dispatchEvent(new win.Event("webkitbeginfullscreen"));
    assert.equal(controls.isNativeControlsActive(), true);
    assert.equal(video.controls, true);
    assert.equal(bar.hidden, true);

    // Exiting native WebKit fullscreen restores custom inline bar
    video.dispatchEvent(new win.Event("webkitendfullscreen"));
    assert.equal(controls.isNativeControlsActive(), false);
    assert.equal(video.controls, false);
    assert.equal(bar.hidden, false);

    // Emits intents cleanly
    playPauseButton.click();
    muteButton.click();
    fullscreenButton.click();
    assert.deepEqual(emitted, ["pause", "mute", "fs"]);

    controls.destroy();
  });

  it("auto-oculta solo en playing sin foco y muestra al tocar", async () => {
    const env = installDom();
    restoreDom = env.restore;
    const { doc, win } = env;

    const frame = doc.querySelector("#stage-frame") as unknown as HTMLElement;
    const video = doc.querySelector("#video") as unknown as HTMLVideoElement;
    const bar = doc.querySelector("#player-controls") as unknown as HTMLElement;
    const playPauseButton = doc.querySelector("#pc-play-pause") as unknown as HTMLButtonElement;
    const muteButton = doc.querySelector("#pc-mute") as unknown as HTMLButtonElement;
    const volumeInput = doc.querySelector("#pc-volume") as unknown as HTMLInputElement;
    const liveIndicator = doc.querySelector("#pc-live") as unknown as HTMLElement;
    const fullscreenButton = doc.querySelector("#fullscreen") as unknown as HTMLButtonElement;

    const controls = createPlayerControls(
      { frame, video, bar, playPauseButton, muteButton, volumeInput, liveIndicator, fullscreenButton },
      {
        onPlay: () => undefined,
        onPause: () => undefined,
        onToggleMute: () => undefined,
        onSetVolume: () => undefined,
        onToggleFullscreen: () => undefined,
      },
      { autoHideMs: 30 },
    );

    controls.update(makeSnapshot({ phase: "paused" }));
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(bar.dataset.visible, "true");

    controls.update(makeSnapshot({ phase: "playing" }));
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(bar.dataset.visible, "false");

    // Touch while hidden reveals controls without accidental click propagation
    const touchDown = new win.Event("pointerdown");
    Object.defineProperty(touchDown, "pointerType", { value: "touch" });
    frame.dispatchEvent(touchDown);
    assert.equal(bar.dataset.visible, "true");

    const clickAfterTouch = new win.Event("click", { cancelable: true });
    video.dispatchEvent(clickAfterTouch);
    assert.equal(clickAfterTouch.defaultPrevented, true);

    controls.destroy();
  });

  it("respeta atajos de teclado (Espacio, f, m) e ignora inputs, botones, repeat y diálogos abiertos", () => {
    const env = installDom();
    restoreDom = env.restore;
    const { doc, win } = env;

    const frame = doc.querySelector("#stage-frame") as unknown as HTMLElement;
    const video = doc.querySelector("#video") as unknown as HTMLVideoElement;
    const bar = doc.querySelector("#player-controls") as unknown as HTMLElement;
    const playPauseButton = doc.querySelector("#pc-play-pause") as unknown as HTMLButtonElement;
    const muteButton = doc.querySelector("#pc-mute") as unknown as HTMLButtonElement;
    const volumeInput = doc.querySelector("#pc-volume") as unknown as HTMLInputElement;
    const liveIndicator = doc.querySelector("#pc-live") as unknown as HTMLElement;
    const fullscreenButton = doc.querySelector("#fullscreen") as unknown as HTMLButtonElement;
    const search = doc.querySelector("#search") as unknown as HTMLInputElement;
    const editable = doc.querySelector("#editable") as unknown as HTMLElement;
    const otherBtn = doc.querySelector("#other-btn") as unknown as HTMLButtonElement;

    assert.equal(isEditableOrInteractiveTarget(search), true);
    assert.equal(isEditableOrInteractiveTarget(editable), true);
    assert.equal(isEditableOrInteractiveTarget(otherBtn), true);
    assert.equal(isEditableOrInteractiveTarget(doc.body as unknown as EventTarget), false);

    let blocked = false;
    const emitted: string[] = [];
    const controls = createPlayerControls(
      { frame, video, bar, playPauseButton, muteButton, volumeInput, liveIndicator, fullscreenButton },
      {
        onPlay: () => emitted.push("play"),
        onPause: () => emitted.push("pause"),
        onToggleMute: () => emitted.push("mute"),
        onSetVolume: () => undefined,
        onToggleFullscreen: () => emitted.push("fs"),
      },
      { isBlocked: () => blocked, autoHideMs: 60_000 },
    );

    controls.update(makeSnapshot({ phase: "playing" }));

    const dispatchKey = (target: EventTarget, key: string, opts: { repeat?: boolean } = {}) => {
      const event = new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, repeat: opts.repeat ?? false });
      target.dispatchEvent(event);
      return event;
    };

    const sp = dispatchKey(doc.body as unknown as EventTarget, " ");
    assert.equal(sp.defaultPrevented, true);
    dispatchKey(doc.body as unknown as EventTarget, "f");
    dispatchKey(doc.body as unknown as EventTarget, "m");
    assert.deepEqual(emitted, ["pause", "fs", "mute"]);

    // Ignored cases
    dispatchKey(doc.body as unknown as EventTarget, " ", { repeat: true });
    dispatchKey(search as unknown as EventTarget, " ");
    dispatchKey(otherBtn as unknown as EventTarget, " ");
    blocked = true;
    dispatchKey(doc.body as unknown as EventTarget, "f");
    assert.deepEqual(emitted, ["pause", "fs", "mute"]);

    // Space does NOT preventDefault when idle
    blocked = false;
    controls.update(makeSnapshot({ phase: "idle", live: false }));
    const spIdle = dispatchKey(doc.body as unknown as EventTarget, " ");
    assert.equal(spIdle.defaultPrevented, false);

    controls.destroy();
  });

  it("oculta el botón de pantalla completa y desactiva el atajo F cuando no hay soporte", () => {
    const env = installDom();
    restoreDom = env.restore;
    const { doc, win } = env;

    const frame = doc.querySelector("#stage-frame") as unknown as HTMLElement;
    const video = doc.querySelector("#video") as unknown as HTMLVideoElement;
    const bar = doc.querySelector("#player-controls") as unknown as HTMLElement;
    const playPauseButton = doc.querySelector("#pc-play-pause") as unknown as HTMLButtonElement;
    const muteButton = doc.querySelector("#pc-mute") as unknown as HTMLButtonElement;
    const volumeInput = doc.querySelector("#pc-volume") as unknown as HTMLInputElement;
    const liveIndicator = doc.querySelector("#pc-live") as unknown as HTMLElement;
    const fullscreenButton = doc.querySelector("#fullscreen") as unknown as HTMLButtonElement;

    const emitted: string[] = [];
    const controls = createPlayerControls(
      { frame, video, bar, playPauseButton, muteButton, volumeInput, liveIndicator, fullscreenButton },
      {
        onPlay: () => emitted.push("play"),
        onPause: () => emitted.push("pause"),
        onToggleMute: () => emitted.push("mute"),
        onSetVolume: () => undefined,
        onToggleFullscreen: () => emitted.push("fs"),
      },
      { isFullscreenSupported: () => false, autoHideMs: 60_000 },
    );

    controls.update(makeSnapshot({
      phase: "playing",
      capabilities: { volumeControl: true, nativeControlsFallback: false, fullscreen: false },
    }));

    assert.equal(fullscreenButton.hidden, true);
    assert.equal(fullscreenButton.disabled, true);
    assert.equal(fullscreenButton.getAttribute("aria-pressed"), "false");

    const fEvent = new win.KeyboardEvent("keydown", { key: "f", bubbles: true, cancelable: true });
    doc.body.dispatchEvent(fEvent);
    assert.equal(fEvent.defaultPrevented, false);
    assert.deepEqual(emitted, []);

    fullscreenButton.click();
    assert.deepEqual(emitted, []);

    controls.destroy();
  });

  it("oculta la barra en connecting, alterna controles al tocar vídeo en playing e ignora F en idle", () => {
    const env = installDom();
    restoreDom = env.restore;
    const { doc, win } = env;

    const frame = doc.querySelector("#stage-frame") as unknown as HTMLElement;
    const video = doc.querySelector("#video") as unknown as HTMLVideoElement;
    const bar = doc.querySelector("#player-controls") as unknown as HTMLElement;
    const playPauseButton = doc.querySelector("#pc-play-pause") as unknown as HTMLButtonElement;
    const muteButton = doc.querySelector("#pc-mute") as unknown as HTMLButtonElement;
    const volumeInput = doc.querySelector("#pc-volume") as unknown as HTMLInputElement;
    const liveIndicator = doc.querySelector("#pc-live") as unknown as HTMLElement;
    const fullscreenButton = doc.querySelector("#fullscreen") as unknown as HTMLButtonElement;

    const emitted: string[] = [];
    const controls = createPlayerControls(
      { frame, video, bar, playPauseButton, muteButton, volumeInput, liveIndicator, fullscreenButton },
      {
        onPlay: () => emitted.push("play"),
        onPause: () => emitted.push("pause"),
        onToggleMute: () => emitted.push("mute"),
        onSetVolume: () => undefined,
        onToggleFullscreen: () => emitted.push("fs"),
      },
      { autoHideMs: 60_000 },
    );

    // En idle la tecla f no dispara pantalla completa.
    controls.update(makeSnapshot({ phase: "idle", live: false }));
    const fIdle = new win.KeyboardEvent("keydown", { key: "f", bubbles: true, cancelable: true });
    doc.body.dispatchEvent(fIdle);
    assert.equal(fIdle.defaultPrevented, false);
    assert.deepEqual(emitted, []);

    // En connecting la barra de controles permanece oculta.
    controls.update(makeSnapshot({ phase: "connecting", live: false }));
    assert.equal(bar.hidden, true);
    assert.equal(frame.dataset.controlsVisible, "false");

    // En playing tocar el vídeo alterna visibilidad de controles.
    controls.update(makeSnapshot({ phase: "playing", live: true }));
    assert.equal(bar.hidden, false);
    assert.equal(frame.dataset.controlsVisible, "true");

    video.dispatchEvent(new win.Event("click", { bubbles: true, cancelable: true }));
    assert.equal(frame.dataset.controlsVisible, "false");

    video.dispatchEvent(new win.Event("click", { bubbles: true, cancelable: true }));
    assert.equal(frame.dataset.controlsVisible, "true");

    controls.destroy();
  });

  it("ajusta el volumen con la rueda del ratón solo sobre el grupo de sonido, muestra HUD fugaz y no captura el scroll del vídeo", () => {
    const env = installDom();
    restoreDom = env.restore;
    const { doc, win } = env;

    const frame = doc.querySelector("#stage-frame") as unknown as HTMLElement;
    const video = doc.querySelector("#video") as unknown as HTMLVideoElement;
    const bar = doc.querySelector("#player-controls") as unknown as HTMLElement;
    const playPauseButton = doc.querySelector("#pc-play-pause") as unknown as HTMLButtonElement;
    const muteButton = doc.querySelector("#pc-mute") as unknown as HTMLButtonElement;
    const volumeInput = doc.querySelector("#pc-volume") as unknown as HTMLInputElement;
    const liveIndicator = doc.querySelector("#pc-live") as unknown as HTMLElement;
    const fullscreenButton = doc.querySelector("#fullscreen") as unknown as HTMLButtonElement;

    const volumeGroup = doc.createElement("div");
    volumeGroup.id = "pc-volume-group";
    muteButton.replaceWith(volumeGroup);
    volumeGroup.append(muteButton, volumeInput);

    const volumeHud = doc.createElement("div");
    volumeHud.id = "pc-volume-hud";
    volumeHud.hidden = true;
    frame.append(volumeHud);

    const volumes: number[] = [];
    const controls = createPlayerControls(
      {
        frame,
        video,
        bar,
        playPauseButton,
        muteButton,
        volumeInput,
        volumeGroup: volumeGroup as unknown as HTMLElement,
        volumeHud: volumeHud as unknown as HTMLElement,
        liveIndicator,
        fullscreenButton,
      },
      {
        onPlay: () => undefined,
        onPause: () => undefined,
        onToggleMute: () => undefined,
        onSetVolume: (v) => volumes.push(v),
        onToggleFullscreen: () => undefined,
      },
      { autoHideMs: 60_000 },
    );

    controls.update(makeSnapshot({ phase: "playing", volume: 0.75, muted: false }));

    // Rueda sobre el vídeo NO debe interceptarse ni cambiar volumen
    const videoWheel = new win.Event("wheel", { bubbles: true, cancelable: true });
    Object.defineProperty(videoWheel, "deltaY", { value: -100 });
    video.dispatchEvent(videoWheel);
    assert.equal(videoWheel.defaultPrevented, false);
    assert.deepEqual(volumes, []);

    // Rueda arriba sobre el grupo de sonido sube +5% y evita scroll
    const upWheel = new win.Event("wheel", { bubbles: true, cancelable: true });
    Object.defineProperty(upWheel, "deltaY", { value: -120 });
    volumeGroup.dispatchEvent(upWheel);
    assert.equal(upWheel.defaultPrevented, true);
    assert.deepEqual(volumes, [0.8]);
    assert.equal(volumeHud.hidden, false);
    assert.equal(volumeHud.textContent, "Volumen 80%");

    // Rueda abajo baja -5%
    controls.update(makeSnapshot({ phase: "playing", volume: 0.8, muted: false }));
    const downWheel = new win.Event("wheel", { bubbles: true, cancelable: true });
    Object.defineProperty(downWheel, "deltaY", { value: 120 });
    volumeInput.dispatchEvent(downWheel);
    assert.equal(downWheel.defaultPrevented, true);
    assert.deepEqual(volumes, [0.8, 0.75]);
    assert.equal(volumeHud.textContent, "Volumen 75%");

    controls.destroy();
  });
});
