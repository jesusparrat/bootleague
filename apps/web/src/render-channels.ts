import { channelSection, groupCounts, sourceHealthTier, type Section } from "@bootleague/domain";
import { formatDial, signalBarAriaLabel, signalBarSegments } from "./agenda-helpers.ts";
import type { AppState, SectionFilter } from "./app-state.ts";
import { visibleChannels } from "./catalog-view.ts";
import { dom } from "./dom.ts";
import { attachHorizontalScrollControls, syncHorizontalScrollVisibility } from "./h-scroll.ts";
import type { LogoLoadOptions, LogoLoadResult } from "./logo-loader.ts";
import { canManageCatalog } from "./session-role.ts";

export type ChannelListActions = {
  onPlayChannel(channelId: string, sourceId: string): void;
  onToggleFavorite?(channelId: string): void;
  onEditChannel(channelId: string): void;
  onRemoveChannel(id: string): void;
  onFilterChange?(): void;
  loadLogo?(url: string, signal?: AbortSignal, options?: LogoLoadOptions): Promise<string | null>;
  loadLogoResult?(url: string, signal?: AbortSignal, options?: LogoLoadOptions): Promise<LogoLoadResult>;
  onLogoRateLimitClear?(listener: () => void): () => void;
};

const SVG_NS = "http://www.w3.org/2000/svg";

function createStarSvg(filled: boolean): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "18");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute(
    "d",
    "M12 3.5l2.65 5.37 5.93.86-4.29 4.18 1.01 5.91L12 17.03l-5.3 2.79 1.01-5.91-4.29-4.18 5.93-.86L12 3.5z",
  );
  path.setAttribute("fill", filled ? "currentColor" : "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.8");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}

const SECTION_LABELS: Record<Section, string> = {
  sports: "Deportes",
  tdt: "TDT",
  fast: "FAST",
  other: "Otros",
};

function renderSectionBar(state: AppState, actions: ChannelListActions): void {
  const existing = document.querySelector<HTMLElement>("#sections-bar");
  const counts = new Map<Section, number>();
  for (const channel of state.catalog.channels) {
    const sec = channelSection(channel);
    counts.set(sec, (counts.get(sec) ?? 0) + 1);
  }
  const showBar = counts.size > 1;
  let bar = existing;
  if (!showBar) {
    if (bar) {
      bar.hidden = true;
      syncHorizontalScrollVisibility(bar, true);
    }
    return;
  }
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "sections-bar";
    bar.className = "sections-bar";
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", "Secciones");
    const groupsAnchor = dom.groups.parentElement?.classList.contains("h-scroll-wrap")
      ? dom.groups.parentElement
      : dom.groups;
    groupsAnchor.before(bar);
  }
  bar.hidden = false;
  syncHorizontalScrollVisibility(bar, false);
  const activeEl = document.activeElement;
  const focusedSection = activeEl instanceof HTMLButtonElement && bar.contains(activeEl)
    ? activeEl.dataset.section ?? null
    : null;
  bar.replaceChildren();
  const options: { id: SectionFilter; label: string; count: number }[] = [
    { id: "all", label: "Todo", count: state.catalog.channels.length },
  ];
  for (const sec of ["sports", "tdt", "fast", "other"] as const) {
    const n = counts.get(sec) ?? 0;
    if (n > 0) options.push({ id: sec, label: SECTION_LABELS[sec], count: n });
  }
  for (const option of options) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "section-tab";
    btn.dataset.section = option.id;
    btn.setAttribute("aria-pressed", state.section === option.id ? "true" : "false");
    btn.textContent = `${option.label} ${option.count}`;
    btn.addEventListener("click", () => {
      state.section = option.id;
      state.group = "Todos";
      actions.onFilterChange?.();
      renderList(state, actions);
    });
    bar.append(btn);
  }
  if (focusedSection) {
    const match = Array.from(bar.querySelectorAll<HTMLButtonElement>("button"))
      .find((btn) => btn.dataset.section === focusedSection);
    match?.focus();
  }
  attachHorizontalScrollControls(bar, "secciones");
}

let logoRenderAbort: AbortController | null = null;

function createLazyLogoScheduler(
  renderSignal: AbortSignal,
  loadLogoResult: (url: string, signal?: AbortSignal, options?: LogoLoadOptions) => Promise<LogoLoadResult>,
  onRateLimitClear?: (listener: () => void) => () => void,
): {
  schedule(placeholder: HTMLElement, url: string): void;
  disconnect(): void;
} {
  type PendingSlot = {
    placeholder: HTMLElement;
    url: string;
    loaded: boolean;
    isVisible: boolean;
    deferredByRateLimit: boolean;
    pendingAbort: AbortController | null;
  };

  const slots = new Map<Element, PendingSlot>();

  function startLoad(slot: PendingSlot, priority: "visible" | "normal"): void {
    if (slot.loaded || renderSignal.aborted || !slot.placeholder.isConnected) return;
    if (slot.pendingAbort) return;

    const itemAbort = new AbortController();
    slot.pendingAbort = itemAbort;

    const onRenderAbort = () => {
      itemAbort.abort();
    };
    renderSignal.addEventListener("abort", onRenderAbort, { once: true });

    const loadSignal = itemAbort.signal;
    void loadLogoResult(slot.url, loadSignal, { priority }).then((result) => {
      if (slot.pendingAbort === itemAbort) {
        slot.pendingAbort = null;
      }
      if (result.status !== "ok" || !slot.placeholder.isConnected || renderSignal.aborted || loadSignal.aborted) {
        renderSignal.removeEventListener("abort", onRenderAbort);
        if (result.status === "rate_limited" && !renderSignal.aborted && !loadSignal.aborted && slot.placeholder.isConnected) {
          slot.deferredByRateLimit = true;
        }
        return;
      }
      // Mantener onRenderAbort activo: cuando termine el render, itemAbort.abort()
      // liberará exactamente una vez la retención activeRefs de esta blob: URL.
      slot.loaded = true;
      slot.deferredByRateLimit = false;
      observer?.unobserve(slot.placeholder);
      slots.delete(slot.placeholder);
      const logo = document.createElement("img");
      logo.className = "channel-logo";
      logo.src = result.objectUrl;
      logo.alt = "";
      logo.loading = "lazy";
      logo.decoding = "async";
      logo.addEventListener("error", () => logo.replaceWith(slot.placeholder), { once: true });
      slot.placeholder.replaceWith(logo);
    });
  }

  let observer: IntersectionObserver | null = null;
  if (typeof IntersectionObserver === "function") {
    const channelsStyle = typeof window !== "undefined" && typeof window.getComputedStyle === "function"
      ? window.getComputedStyle(dom.channels)
      : null;
    const isScrollableList = channelsStyle
      ? (channelsStyle.overflowY === "auto" || channelsStyle.overflowY === "scroll")
        && dom.channels.clientHeight > 0
      : false;
    observer = new IntersectionObserver(
      (entries) => {
        if (renderSignal.aborted) return;
        for (const entry of entries) {
          const slot = slots.get(entry.target);
          if (!slot || slot.loaded) continue;
          slot.isVisible = entry.isIntersecting;
          if (entry.isIntersecting) {
            slot.deferredByRateLimit = false;
            startLoad(slot, "visible");
          } else if (slot.pendingAbort) {
            slot.pendingAbort.abort();
            slot.pendingAbort = null;
          }
        }
      },
      {
        root: isScrollableList ? dom.channels : null,
        rootMargin: "120px 0px",
      },
    );
  }

  const unsubscribeRateLimit = onRateLimitClear
    ? onRateLimitClear(() => {
      if (renderSignal.aborted) return;
      for (const slot of slots.values()) {
        if (!slot.loaded && slot.isVisible && slot.deferredByRateLimit && slot.placeholder.isConnected) {
          slot.deferredByRateLimit = false;
          startLoad(slot, "visible");
        }
      }
    })
    : null;

  return {
    schedule(placeholder, url) {
      const slot: PendingSlot = {
        placeholder,
        url,
        loaded: false,
        isVisible: !observer,
        deferredByRateLimit: false,
        pendingAbort: null,
      };
      slots.set(placeholder, slot);
      if (!observer) {
        startLoad(slot, "normal");
        return;
      }
      observer.observe(placeholder);
    },
    disconnect() {
      unsubscribeRateLimit?.();
      observer?.disconnect();
      for (const slot of slots.values()) {
        slot.pendingAbort?.abort();
        slot.pendingAbort = null;
      }
      slots.clear();
    },
  };
}

export function renderList(state: AppState, actions: ChannelListActions): void {
  logoRenderAbort?.abort();
  const renderAbort = new AbortController();
  logoRenderAbort = renderAbort;
  const resolvedLogoLoader = actions.loadLogoResult
    ?? (actions.loadLogo
      ? (url: string, signal?: AbortSignal, options?: LogoLoadOptions): Promise<LogoLoadResult> =>
        actions.loadLogo!(url, signal, options).then((objectUrl) =>
          objectUrl ? { status: "ok", objectUrl } : { status: "error" },
        )
      : null);
  const logoScheduler = resolvedLogoLoader
    ? createLazyLogoScheduler(
      renderAbort.signal,
      resolvedLogoLoader,
      actions.onLogoRateLimitClear,
    )
    : null;
  renderAbort.signal.addEventListener("abort", () => {
    logoScheduler?.disconnect();
  }, { once: true });
  const visible = visibleChannels(state);
  const scopedChannels = state.section === "all"
    ? state.catalog.channels
    : state.catalog.channels.filter((ch) => channelSection(ch) === state.section);
  const names = groupCounts(scopedChannels);

  if (state.activeDeskTab === "channels") {
    dom.deskTitle.textContent = "Canales";
    dom.channelCount.textContent = `${visible.length} de ${state.catalog.channels.length}`;
  }

  renderSectionBar(state, actions);

  const activeGroupEl = document.activeElement;
  const focusedGroup = activeGroupEl instanceof HTMLButtonElement && dom.groups.contains(activeGroupEl)
    ? activeGroupEl.dataset.group ?? null
    : null;
  const focusedFavChannelId = activeGroupEl instanceof HTMLButtonElement
    && dom.channels.contains(activeGroupEl)
    && activeGroupEl.classList.contains("channel-fav")
    ? activeGroupEl.dataset.channelId ?? null
    : null;

  const prevScrollTop = dom.channels.scrollTop;

  dom.groups.replaceChildren();
  const all = chip("Todos", scopedChannels.length, state.group === "Todos");
  all.dataset.group = "Todos";
  all.addEventListener("click", () => {
    state.group = "Todos";
    actions.onFilterChange?.();
    renderList(state, actions);
  });
  dom.groups.append(all);
  for (const item of names) {
    const button = chip(item.name, item.count, state.group === item.name);
    button.dataset.group = item.name;
    button.addEventListener("click", () => {
      state.group = item.name;
      actions.onFilterChange?.();
      renderList(state, actions);
    });
    dom.groups.append(button);
  }
  if (focusedGroup) {
    const match = Array.from(dom.groups.querySelectorAll<HTMLButtonElement>("button"))
      .find((btn) => btn.dataset.group === focusedGroup);
    match?.focus();
  }
  attachHorizontalScrollControls(dom.groups, "grupos");

  dom.channels.replaceChildren();
  const nothing = state.catalog.channels.length === 0;
  dom.empty.hidden = visible.length > 0;
  dom.empty.textContent = nothing
    ? (canManageCatalog(state.sessionRole)
      ? "No hay canales todavía. Añádelos desde Ajustes."
      : "Todavía no hay canales disponibles.")
    : "Ningún canal coincide con la búsqueda.";
  if (state.catalogOpError) {
    dom.catalogError.hidden = false;
    dom.catalogError.textContent = state.catalogOpError;
  } else {
    dom.catalogError.hidden = true;
    dom.catalogError.textContent = "";
  }

  visible.forEach((item, index) => {
    const isFavorite = state.favoriteChannelIds.has(item.channel.id);
    const row = document.createElement("li");
    row.className = item.channel.id === state.activeChannelId ? "channel is-on" : "channel";
    if (isFavorite) row.classList.add("is-fav");

    const play = document.createElement("button");
    play.type = "button";
    play.className = "channel-play";

    const dial = document.createElement("span");
    dial.className = "channel-dial";
    dial.textContent = formatDial(index);

    const textWrap = document.createElement("span");
    textWrap.className = "channel-text";
    const nameRow = document.createElement("span");
    nameRow.className = "channel-name-row";

    const safeLogo = safeLogoUrl(item.channel.logoUrl);
    let logoPlaceholder: HTMLElement | null = null;
    if (safeLogo && logoScheduler) {
      logoPlaceholder = document.createElement("span");
      logoPlaceholder.className = "channel-logo-fallback";
      logoPlaceholder.setAttribute("aria-hidden", "true");
      nameRow.append(logoPlaceholder);
    }

    const name = document.createElement("span");
    name.className = "channel-name";
    name.textContent = item.channel.name;
    nameRow.append(name);

    const meta = document.createElement("span");
    meta.className = "channel-meta";
    const sourceLabel = item.sources.length > 1 ? `${item.sources.length} fuentes` : null;
    const hlsLabel = item.primary.kind === "hls" ? "HLS" : null;
    const metaText = [item.channel.group, sourceLabel, hlsLabel].filter(Boolean).join(" · ");
    meta.textContent = metaText;

    textWrap.append(nameRow, meta);

    const right = document.createElement("span");
    right.className = "channel-signal";
    const tier = sourceHealthTier(item.primary);

    const topRight = document.createElement("span");
    topRight.className = "channel-signal-top";
    if (item.primary.quality) {
      const qual = document.createElement("span");
      qual.className = "quality-pill";
      qual.textContent = item.primary.quality;
      topRight.append(qual);
    }
    const bar = document.createElement("span");
    bar.className = "signal-bars";
    bar.dataset.tier = tier;
    bar.setAttribute("role", "img");
    bar.setAttribute("aria-label", signalBarAriaLabel(item.primary.health));
    for (const seg of signalBarSegments(item.primary.health)) {
      const i = document.createElement("i");
      i.dataset.state = seg;
      bar.append(i);
    }
    topRight.append(bar);
    right.append(topRight);

    play.append(dial, textWrap, right);
    play.addEventListener("click", () => {
      actions.onPlayChannel(item.channel.id, item.primary.id);
    });

    const favBtn = document.createElement("button");
    favBtn.type = "button";
    favBtn.className = isFavorite ? "channel-fav is-fav" : "channel-fav";
    favBtn.dataset.channelId = item.channel.id;
    favBtn.setAttribute("aria-pressed", isFavorite ? "true" : "false");
    favBtn.setAttribute(
      "aria-label",
      isFavorite ? `Quitar ${item.channel.name} de favoritos` : `Añadir ${item.channel.name} a favoritos`,
    );
    favBtn.title = isFavorite ? "Quitar de favoritos" : "Añadir a favoritos";
    favBtn.append(createStarSvg(isFavorite));
    favBtn.addEventListener("click", () => {
      actions.onToggleFavorite?.(item.channel.id);
    });

    row.append(play, favBtn);
    dom.channels.append(row);
    if (safeLogo && logoPlaceholder && logoScheduler) {
      logoScheduler.schedule(logoPlaceholder, safeLogo);
    }
  });

  if (focusedFavChannelId) {
    const match = Array.from(dom.channels.querySelectorAll<HTMLButtonElement>(".channel-fav"))
      .find((btn) => btn.dataset.channelId === focusedFavChannelId);
    match?.focus();
  }

  dom.channels.scrollTop = prevScrollTop;

  renderManageChannels(state, actions);
}

function renderManageChannels(state: AppState, actions: ChannelListActions): void {
  const list = document.querySelector<HTMLUListElement>("#manage-channels-list");
  if (!list) return;
  const empty = document.querySelector<HTMLElement>("#manage-channels-empty");
  const channels = state.catalog.channels;
  const manage = canManageCatalog(state.sessionRole);
  if (empty) empty.hidden = channels.length > 0 || !manage;

  list.replaceChildren();
  if (!manage) return;
  for (const channel of channels) {
    const row = document.createElement("li");
    row.className = "manage-channel-row";

    const info = document.createElement("div");
    info.className = "manage-channel-info";
    const title = document.createElement("span");
    title.className = "manage-channel-name";
    title.textContent = channel.name;
    const meta = document.createElement("span");
    meta.className = "channel-meta";
    const sourceCount = state.catalog.sources.filter((src) => src.channelId === channel.id).length;
    const sourceLabel = sourceCount === 1 ? "1 fuente" : `${sourceCount} fuentes`;
    meta.textContent = [channel.group || null, sourceLabel].filter(Boolean).join(" · ");
    info.append(title, meta);

    const rowActions = document.createElement("div");
    rowActions.className = "channel-actions";

    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "channel-edit";
    edit.textContent = "Editar";
    edit.setAttribute("aria-label", `Editar ${channel.name}`);
    edit.addEventListener("click", () => {
      actions.onEditChannel(channel.id);
    });

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "channel-remove";
    remove.textContent = state.pendingRemove === channel.id ? "Confirmar" : "Quitar";
    remove.setAttribute("aria-label", `${remove.textContent} ${channel.name}`);
    remove.addEventListener("click", () => {
      actions.onRemoveChannel(channel.id);
    });

    rowActions.append(edit, remove);
    row.append(info, rowActions);
    list.append(row);
  }
}

function chip(name: string, count: number, pressed: boolean): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.setAttribute("aria-pressed", pressed ? "true" : "false");
  button.textContent = `${name} ${count}`;
  return button;
}

function safeLogoUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.href;
  } catch {
    return null;
  }
}