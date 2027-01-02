export type HorizontalScrollController = {
  update(): void;
  destroy(): void;
};

const controllers = new WeakMap<HTMLElement, HorizontalScrollController>();

function prefersReducedMotion(): boolean {
  try {
    return typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export function attachHorizontalScrollControls(
  scroller: HTMLElement,
  label: string,
): HorizontalScrollController {
  const existing = controllers.get(scroller);
  if (existing) {
    existing.update();
    return existing;
  }

  let wrap = scroller.parentElement;
  if (!wrap || !wrap.classList.contains("h-scroll-wrap")) {
    wrap = document.createElement("div");
    wrap.className = "h-scroll-wrap";
    scroller.before(wrap);
    wrap.append(scroller);
  }

  const prevBtn = document.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "h-scroll-btn h-scroll-prev";
  prevBtn.setAttribute("aria-label", `Desplazar ${label} a la izquierda`);
  prevBtn.title = "Anterior";
  prevBtn.textContent = "<";
  prevBtn.hidden = true;

  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "h-scroll-btn h-scroll-next";
  nextBtn.setAttribute("aria-label", `Desplazar ${label} a la derecha`);
  nextBtn.title = "Siguiente";
  nextBtn.textContent = ">";
  nextBtn.hidden = true;

  wrap.prepend(prevBtn);
  wrap.append(nextBtn);

  function update(): void {
    const overflow = scroller.scrollWidth > scroller.clientWidth + 1;
    const canLeft = overflow && scroller.scrollLeft > 1;
    const canRight = overflow && scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1;
    wrap?.classList.toggle("has-overflow", overflow);
    if (wrap) {
      wrap.dataset.canScrollLeft = canLeft ? "true" : "false";
      wrap.dataset.canScrollRight = canRight ? "true" : "false";
    }
    prevBtn.hidden = !overflow;
    nextBtn.hidden = !overflow;
    if (!overflow) {
      prevBtn.disabled = true;
      nextBtn.disabled = true;
      return;
    }
    prevBtn.disabled = !canLeft;
    nextBtn.disabled = !canRight;
  }

  function findChipAlignedTarget(direction: -1 | 1): number | null {
    const children = Array.from(scroller.children).filter(
      (child): child is HTMLElement => child instanceof HTMLElement && !child.hidden,
    );
    if (children.length === 0) return null;
    const left = scroller.scrollLeft;
    const right = left + scroller.clientWidth;
    if (direction === 1) {
      const nextClipped = children.find((child) => child.offsetLeft + child.offsetWidth > right + 1);
      if (nextClipped && nextClipped.offsetLeft > left + 1) {
        return nextClipped.offsetLeft;
      }
      return null;
    }
    const prevClipped = [...children].reverse().find((child) => child.offsetLeft < left - 1);
    if (prevClipped) {
      return Math.max(0, prevClipped.offsetLeft + prevClipped.offsetWidth - scroller.clientWidth);
    }
    return null;
  }

  function stepScroll(direction: -1 | 1): void {
    const aligned = findChipAlignedTarget(direction);
    const step = Math.max(120, Math.round(scroller.clientWidth * 0.7));
    const behavior: ScrollBehavior = prefersReducedMotion() ? "auto" : "smooth";
    if (aligned !== null && Math.abs(aligned - scroller.scrollLeft) >= 8) {
      if (typeof scroller.scrollTo === "function") {
        scroller.scrollTo({ left: aligned, behavior });
      } else {
        scroller.scrollLeft = aligned;
      }
    } else if (typeof scroller.scrollBy === "function") {
      scroller.scrollBy({ left: direction * step, behavior });
    } else {
      scroller.scrollLeft += direction * step;
    }
    update();
  }

  const onPrev = () => stepScroll(-1);
  const onNext = () => stepScroll(1);
  const onScroll = () => update();

  const onWheel = (event: WheelEvent) => {
    const hasOverflow = scroller.scrollWidth > scroller.clientWidth + 1;
    if (!hasOverflow) return;
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;

    const delta = event.shiftKey && event.deltaX !== 0 ? event.deltaX : event.deltaY;
    if (delta === 0) return;

    const canScrollRight = scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1;
    const canScrollLeft = scroller.scrollLeft > 1;
    if ((delta > 0 && !canScrollRight) || (delta < 0 && !canScrollLeft)) {
      return;
    }

    event.preventDefault();
    scroller.scrollLeft += delta;
    update();
  };

  // Arrastre con ratón en PC sin interferir con el deslizamiento táctil en móvil ni con el foco D-pad en TV.
  let dragPointerId: number | null = null;
  let dragStartX = 0;
  let dragStartScrollLeft = 0;
  let dragMoved = false;
  let suppressNextClick = false;

  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType !== "mouse" || event.button !== 0) return;
    if (scroller.scrollWidth <= scroller.clientWidth + 1) return;
    dragPointerId = event.pointerId;
    dragStartX = event.clientX;
    dragStartScrollLeft = scroller.scrollLeft;
    dragMoved = false;
    suppressNextClick = false;
  };

  const onPointerMove = (event: PointerEvent) => {
    if (dragPointerId === null || event.pointerId !== dragPointerId) return;
    const dx = event.clientX - dragStartX;
    if (!dragMoved && Math.abs(dx) < 5) return;
    if (!dragMoved) {
      dragMoved = true;
      scroller.classList.add("is-dragging");
      try {
        scroller.setPointerCapture?.(event.pointerId);
      } catch {
        // Algunos entornos sin soporte completo de pointer capture lo ignoran.
      }
    }
    scroller.scrollLeft = dragStartScrollLeft - dx;
    update();
  };

  const endMouseDrag = (event: PointerEvent) => {
    if (dragPointerId === null || event.pointerId !== dragPointerId) return;
    if (dragMoved) {
      suppressNextClick = true;
      scroller.classList.remove("is-dragging");
      try {
        scroller.releasePointerCapture?.(event.pointerId);
      } catch {
        // Nada que liberar.
      }
    }
    dragPointerId = null;
    dragMoved = false;
  };

  const onClickCapture = (event: MouseEvent) => {
    if (!suppressNextClick) return;
    suppressNextClick = false;
    event.preventDefault();
    event.stopPropagation();
  };

  function scrollTargetHorizontally(target: HTMLElement): void {
    const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
    if (maxScroll <= 0) return;

    const scrollerRect = typeof scroller.getBoundingClientRect === "function"
      ? scroller.getBoundingClientRect()
      : null;
    const targetRect = typeof target.getBoundingClientRect === "function"
      ? target.getBoundingClientRect()
      : null;

    let nextScrollLeft: number | null = null;
    if (scrollerRect && targetRect && scrollerRect.width > 0 && targetRect.width > 0) {
      if (targetRect.left < scrollerRect.left) {
        nextScrollLeft = scroller.scrollLeft + (targetRect.left - scrollerRect.left);
      } else if (targetRect.right > scrollerRect.right) {
        nextScrollLeft = scroller.scrollLeft + (targetRect.right - scrollerRect.right);
      }
    } else {
      const targetLeft = target.offsetLeft;
      const targetRight = targetLeft + target.offsetWidth;
      if (targetLeft < scroller.scrollLeft) {
        nextScrollLeft = targetLeft;
      } else if (targetRight > scroller.scrollLeft + scroller.clientWidth) {
        nextScrollLeft = targetRight - scroller.clientWidth;
      }
    }

    if (nextScrollLeft === null) return;
    const clamped = Math.max(0, Math.min(maxScroll, nextScrollLeft));
    if (Math.abs(clamped - scroller.scrollLeft) < 1) return;
    const behavior: ScrollBehavior = prefersReducedMotion() ? "auto" : "smooth";
    if (typeof scroller.scrollTo === "function") {
      scroller.scrollTo({ left: clamped, behavior });
    } else {
      scroller.scrollLeft = clamped;
    }
  }

  const onFocusIn = (event: FocusEvent) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !scroller.contains(target)) return;
    scrollTargetHorizontally(target);
    update();
  };

  prevBtn.addEventListener("click", onPrev);
  nextBtn.addEventListener("click", onNext);
  scroller.addEventListener("scroll", onScroll, { passive: true });
  scroller.addEventListener("wheel", onWheel, { passive: false });
  scroller.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", endMouseDrag);
  window.addEventListener("pointercancel", endMouseDrag);
  scroller.addEventListener("click", onClickCapture, true);
  scroller.addEventListener("focusin", onFocusIn);
  window.addEventListener("resize", update);

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => update());
    resizeObserver.observe(scroller);
  }

  const controller: HorizontalScrollController = {
    update,
    destroy() {
      prevBtn.removeEventListener("click", onPrev);
      nextBtn.removeEventListener("click", onNext);
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("wheel", onWheel);
      scroller.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", endMouseDrag);
      window.removeEventListener("pointercancel", endMouseDrag);
      scroller.removeEventListener("click", onClickCapture, true);
      scroller.removeEventListener("focusin", onFocusIn);
      window.removeEventListener("resize", update);
      resizeObserver?.disconnect();
      scroller.classList.remove("is-dragging");
      prevBtn.remove();
      nextBtn.remove();
      controllers.delete(scroller);
    },
  };

  controllers.set(scroller, controller);
  update();
  return controller;
}

export function syncHorizontalScrollVisibility(scroller: HTMLElement, hidden: boolean): void {
  const wrap = scroller.parentElement;
  if (wrap && wrap.classList.contains("h-scroll-wrap")) {
    wrap.hidden = hidden;
  } else {
    scroller.hidden = hidden;
  }
}
