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
    wrap?.classList.toggle("has-overflow", overflow);
    prevBtn.hidden = !overflow;
    nextBtn.hidden = !overflow;
    if (!overflow) {
      prevBtn.disabled = true;
      nextBtn.disabled = true;
      return;
    }
    prevBtn.disabled = scroller.scrollLeft <= 1;
    nextBtn.disabled = scroller.scrollLeft + scroller.clientWidth >= scroller.scrollWidth - 1;
  }

  function stepScroll(direction: -1 | 1): void {
    const step = Math.max(120, Math.round(scroller.clientWidth * 0.7));
    const behavior: ScrollBehavior = prefersReducedMotion() ? "auto" : "smooth";
    if (typeof scroller.scrollBy === "function") {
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

  prevBtn.addEventListener("click", onPrev);
  nextBtn.addEventListener("click", onNext);
  scroller.addEventListener("scroll", onScroll, { passive: true });
  scroller.addEventListener("wheel", onWheel, { passive: false });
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
      window.removeEventListener("resize", update);
      resizeObserver?.disconnect();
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
