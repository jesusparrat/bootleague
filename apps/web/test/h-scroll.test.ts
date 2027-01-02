import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import { attachHorizontalScrollControls } from "../src/h-scroll.ts";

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

  win.document.body.innerHTML = `<div id="groups" class="groups"></div>`;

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

describe("attachHorizontalScrollControls", () => {
  let restoreDom: (() => void) | null = null;

  afterEach(() => {
    restoreDom?.();
    restoreDom = null;
  });

  it("oculta flechas sin desbordamiento y las muestra con estado disabled en cada extremo", () => {
    const env = installDom();
    restoreDom = env.restore;
    const scroller = env.doc.querySelector("#groups") as unknown as HTMLElement;

    let scrollWidth = 200;
    const clientWidth = 200;
    let scrollLeft = 0;
    Object.defineProperty(scroller, "scrollWidth", { get: () => scrollWidth, configurable: true });
    Object.defineProperty(scroller, "clientWidth", { get: () => clientWidth, configurable: true });
    Object.defineProperty(scroller, "scrollLeft", {
      get: () => scrollLeft,
      set: (v: number) => { scrollLeft = Math.max(0, Math.min(scrollWidth - clientWidth, v)); },
      configurable: true,
    });

    const ctrl = attachHorizontalScrollControls(scroller, "grupos");
    const prevBtn = scroller.parentElement?.querySelector(".h-scroll-prev") as HTMLButtonElement;
    const nextBtn = scroller.parentElement?.querySelector(".h-scroll-next") as HTMLButtonElement;
    assert.ok(prevBtn && nextBtn);
    assert.equal(prevBtn.hidden, true);
    assert.equal(nextBtn.hidden, true);

    // Con desbordamiento horizontal
    scrollWidth = 500;
    ctrl.update();
    assert.equal(prevBtn.hidden, false);
    assert.equal(nextBtn.hidden, false);
    assert.equal(prevBtn.disabled, true);
    assert.equal(nextBtn.disabled, false);

    // Desplazar al final
    scrollLeft = 300;
    ctrl.update();
    assert.equal(prevBtn.disabled, false);
    assert.equal(nextBtn.disabled, true);

    ctrl.destroy();
  });

  it("rueda vertical desplaza en horizontal solo mientras haya recorrido y deja pasar el scroll de página en los extremos", () => {
    const env = installDom();
    restoreDom = env.restore;
    const scroller = env.doc.querySelector("#groups") as unknown as HTMLElement;

    let scrollLeft = 0;
    Object.defineProperty(scroller, "scrollWidth", { get: () => 500, configurable: true });
    Object.defineProperty(scroller, "clientWidth", { get: () => 200, configurable: true });
    Object.defineProperty(scroller, "scrollLeft", {
      get: () => scrollLeft,
      set: (v: number) => { scrollLeft = Math.max(0, Math.min(300, v)); },
      configurable: true,
    });

    const ctrl = attachHorizontalScrollControls(scroller, "grupos");

    // Al principio, rueda hacia arriba (negativa) no se cancela -> permite scroll de página
    const upAtStart = new env.win.WheelEvent("wheel", { deltaY: -80, cancelable: true });
    scroller.dispatchEvent(upAtStart);
    assert.equal(upAtStart.defaultPrevented, false);

    // Rueda hacia abajo (positiva) con recorrido -> se cancela y desplaza horizontal
    const downMid = new env.win.WheelEvent("wheel", { deltaY: 120, cancelable: true });
    scroller.dispatchEvent(downMid);
    assert.equal(downMid.defaultPrevented, true);
    assert.equal(scrollLeft, 120);

    // Al llegar al final, rueda hacia abajo no se cancela -> permite scroll vertical de página
    scrollLeft = 300;
    ctrl.update();
    const downAtEnd = new env.win.WheelEvent("wheel", { deltaY: 80, cancelable: true });
    scroller.dispatchEvent(downAtEnd);
    assert.equal(downAtEnd.defaultPrevented, false);

    ctrl.destroy();
  });

  it("actualiza data-can-scroll-left/right y permite arrastrar con ratón sin romper clics ni táctil", () => {
    const env = installDom();
    restoreDom = env.restore;
    const scroller = env.doc.querySelector("#groups") as unknown as HTMLElement;

    let scrollLeft = 0;
    Object.defineProperty(scroller, "scrollWidth", { get: () => 500, configurable: true });
    Object.defineProperty(scroller, "clientWidth", { get: () => 200, configurable: true });
    Object.defineProperty(scroller, "scrollLeft", {
      get: () => scrollLeft,
      set: (v: number) => { scrollLeft = Math.max(0, Math.min(300, v)); },
      configurable: true,
    });

    const ctrl = attachHorizontalScrollControls(scroller, "deportes");
    const wrap = scroller.parentElement!;
    assert.equal(wrap.dataset.canScrollLeft, "false");
    assert.equal(wrap.dataset.canScrollRight, "true");

    // Arrastre con ratón hacia la izquierda desplaza scrollLeft a la derecha
    const makePointer = (type: string, init: Record<string, unknown>) => {
      const ev = new env.win.Event(type, { bubbles: true, cancelable: true }) as Event & Record<string, unknown>;
      Object.assign(ev, init);
      return ev;
    };
    scroller.dispatchEvent(makePointer("pointerdown", { pointerType: "mouse", button: 0, pointerId: 1, clientX: 150 }));
    env.win.dispatchEvent(makePointer("pointermove", { pointerType: "mouse", pointerId: 1, clientX: 50 }));
    assert.equal(scrollLeft, 100);
    assert.equal(wrap.dataset.canScrollLeft, "true");
    assert.equal(wrap.dataset.canScrollRight, "true");
    env.win.dispatchEvent(makePointer("pointerup", { pointerType: "mouse", pointerId: 1, clientX: 50 }));

    // Eventos táctiles no son interceptados por el arrastre de ratón
    const beforeTouch = scrollLeft;
    scroller.dispatchEvent(makePointer("pointerdown", { pointerType: "touch", button: 0, pointerId: 2, clientX: 150 }));
    env.win.dispatchEvent(makePointer("pointermove", { pointerType: "touch", pointerId: 2, clientX: 50 }));
    assert.equal(scrollLeft, beforeTouch);

    ctrl.destroy();
  });

  it("focusin desplaza solo en horizontal sin llamar a scrollIntoView (evita mover la página en TV)", () => {
    const env = installDom();
    restoreDom = env.restore;
    const scroller = env.doc.querySelector("#groups") as unknown as HTMLElement;
    const chip = env.doc.createElement("button") as unknown as HTMLElement;
    chip.textContent = "Motor";
    scroller.append(chip);

    let scrollLeft = 0;
    let scrollIntoViewCalls = 0;
    Object.defineProperty(scroller, "scrollWidth", { get: () => 500, configurable: true });
    Object.defineProperty(scroller, "clientWidth", { get: () => 200, configurable: true });
    Object.defineProperty(scroller, "scrollLeft", {
      get: () => scrollLeft,
      set: (v: number) => { scrollLeft = Math.max(0, Math.min(300, v)); },
      configurable: true,
    });
    (scroller as unknown as { scrollTo: (opts: { left?: number }) => void }).scrollTo = (opts) => {
      if (typeof opts.left === "number") scrollLeft = Math.max(0, Math.min(300, opts.left));
    };
    Object.defineProperty(chip, "offsetLeft", { get: () => 260, configurable: true });
    Object.defineProperty(chip, "offsetWidth", { get: () => 80, configurable: true });
    (chip as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {
      scrollIntoViewCalls += 1;
    };

    const ctrl = attachHorizontalScrollControls(scroller, "grupos");
    chip.dispatchEvent(new env.win.Event("focusin", { bubbles: true }));

    assert.equal(scrollIntoViewCalls, 0);
    assert.equal(scrollLeft, 140);

    ctrl.destroy();
  });
});
