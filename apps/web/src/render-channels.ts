import { sourceHealthTier } from "@bootleague/domain";
import { formatDial, signalBarAriaLabel, signalBarSegments, signalBarTooltip } from "./agenda-helpers.ts";
import { countTodayEventsByChannel } from "./agenda-view.ts";
import type { AppState } from "./app-state.ts";
import { channelSources } from "./catalog-view.ts";
import {
  buildChannelListView,
  CHANNEL_CATEGORY_LABELS,
  CHANNEL_CATEGORY_ORDER,
  type ChannelCategoryFilter,
} from "./channel-taxonomy.ts";
import { dom } from "./dom.ts";
import { attachHorizontalScrollControls, syncHorizontalScrollVisibility } from "./h-scroll.ts";
import type { LogoLoadOptions, LogoLoadResult } from "./logo-loader.ts";
import { firstPlayableSource } from "./playable-source.ts";
import { canManageCatalog } from "./session-role.ts";

export type ChannelListActions = {
  onPlayChannel(channelId: string, sourceId: string): void;
  onOpenChannelAgenda?(channelId: string, channelName: string): void;
  onToggleFavorite?(channelId: string): void;
  onEditChannel(channelId: string): void;
  onRemoveChannel(id: string): void;
  onFilterChange?(mode?: "push" | "replace"): void;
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

function hideLegacySectionBarIfPresent(): void {
  const existing = document.querySelector<HTMLElement>("#sections-bar");
  if (existing) {
    existing.hidden = true;
    syncHorizontalScrollVisibility(existing, true);
  }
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

let moreBtnBound = false;
let latestRenderState: AppState | null = null;
let latestRenderActions: ChannelListActions | null = null;

function ensureMoreButtonBound(): void {
  if (moreBtnBound) return;
  moreBtnBound = true;
  dom.channelsMoreBtn.addEventListener("click", () => {
    if (!latestRenderState || !latestRenderActions) return;
    latestRenderState.expandedSecondaryDials = !latestRenderState.expandedSecondaryDials;
    renderList(latestRenderState, latestRenderActions);
    if (!dom.channelsMoreWrap.hidden) {
      dom.channelsMoreBtn.focus({ preventScroll: true });
    }
  });
}

export function renderList(state: AppState, actions: ChannelListActions): void {
  latestRenderState = state;
  latestRenderActions = actions;
  ensureMoreButtonBound();
  hideLegacySectionBarIfPresent();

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

const MIN_OTHER_CATEGORY_CHIP_COUNT = 3;

  let view = buildChannelListView({
    channels: state.catalog.channels,
    sourcesForChannel: (channelId) => channelSources(state.catalog, channelId),
    pickPrimarySource: (sources) => firstPlayableSource(sources),
    favoriteChannelIds: state.favoriteChannelIds,
    category: state.channelCategory,
    subcategory: state.channelSubcategory,
    query: state.query,
    activeChannelId: state.activeChannelId,
    expandedSecondary: state.expandedSecondaryDials,
    legacySection: state.section,
    legacyGroup: state.group,
  });

  const hideResidualOther = view.categoryCounts.other < MIN_OTHER_CATEGORY_CHIP_COUNT;
  if (
    (state.channelCategory === "favorites" && view.favoriteCount === 0)
    || (state.channelCategory === "other" && hideResidualOther)
  ) {
    state.channelCategory = "all";
    state.channelSubcategory = "";
    actions.onFilterChange?.("replace");
    view = buildChannelListView({
      channels: state.catalog.channels,
      sourcesForChannel: (channelId) => channelSources(state.catalog, channelId),
      pickPrimarySource: (sources) => firstPlayableSource(sources),
      favoriteChannelIds: state.favoriteChannelIds,
      category: state.channelCategory,
      subcategory: state.channelSubcategory,
      query: state.query,
      activeChannelId: state.activeChannelId,
      expandedSecondary: state.expandedSecondaryDials,
      legacySection: state.section,
      legacyGroup: state.group,
    });
  }
  if (
    state.channelSubcategory
    && !view.subcategoryOptions.some((opt) => opt.key === state.channelSubcategory)
  ) {
    state.channelSubcategory = "";
  }

  const visible = view.visibleRows;
  const totalScoped = view.primaryRows.length + view.secondaryRows.length;

  if (state.activeDeskTab === "channels") {
    dom.deskTitle.textContent = "Canales";
    dom.channelCount.textContent = `${totalScoped} de ${view.totalPlayableCount}`;
  }

  const activeEl = document.activeElement;
  const focusedCategory = activeEl instanceof HTMLButtonElement && dom.groups.contains(activeEl)
    ? activeEl.dataset.category ?? null
    : null;
  const focusedSubcategory = activeEl instanceof HTMLButtonElement
    && dom.channelSubgroups
    && dom.channelSubgroups.contains(activeEl)
    ? activeEl.dataset.subcategory ?? null
    : null;
  const focusedFavChannelId = activeEl instanceof HTMLButtonElement
    && dom.channels.contains(activeEl)
    && activeEl.classList.contains("channel-fav")
    ? activeEl.dataset.channelId ?? null
    : null;

  const prevScrollTop = dom.channels.scrollTop;

  dom.groups.replaceChildren();
  const categoryOptions: { id: ChannelCategoryFilter; label: string; count: number }[] = [
    { id: "all", label: "Todos", count: view.totalPlayableCount },
  ];
  if (view.favoriteCount > 0) {
    categoryOptions.push({ id: "favorites", label: "Favoritos", count: view.favoriteCount });
  }
  for (const cat of CHANNEL_CATEGORY_ORDER) {
    const count = view.categoryCounts[cat];
    if (cat === "other" && count < MIN_OTHER_CATEGORY_CHIP_COUNT) continue;
    if (count > 0 || state.channelCategory === cat) {
      categoryOptions.push({ id: cat, label: CHANNEL_CATEGORY_LABELS[cat], count });
    }
  }

  const isLegacyFiltered = state.channelCategory === "all"
    && (state.section !== "all" || state.group !== "Todos");

  for (const option of categoryOptions) {
    const pressed = option.id === "all"
      ? state.channelCategory === "all" && !isLegacyFiltered
      : state.channelCategory === option.id;
    const button = chip(option.label, option.count, pressed);
    button.dataset.category = option.id;
    button.dataset.group = option.label;
    button.addEventListener("click", () => {
      state.channelCategory = option.id;
      state.channelSubcategory = "";
      state.section = "all";
      state.group = "Todos";
      state.expandedSecondaryDials = false;
      actions.onFilterChange?.("push");
      renderList(state, actions);
    });
    dom.groups.append(button);
  }

  if (focusedCategory) {
    const match = Array.from(dom.groups.querySelectorAll<HTMLButtonElement>("button"))
      .find((btn) => btn.dataset.category === focusedCategory);
    match?.focus();
  }
  attachHorizontalScrollControls(dom.groups, "categorías");

  if (dom.channelSubgroups) {
    const showSubs = view.subcategoryOptions.length >= 2;
    dom.channelSubgroups.hidden = !showSubs;
    dom.channelSubgroups.replaceChildren();
    if (showSubs) {
      for (const sub of view.subcategoryOptions) {
        const subBtn = document.createElement("button");
        subBtn.type = "button";
        subBtn.className = "channel-sub-chip";
        subBtn.dataset.subcategory = sub.key;
        subBtn.setAttribute("aria-pressed", state.channelSubcategory === sub.key ? "true" : "false");
        subBtn.textContent = `${sub.label} ${sub.count}`;
        subBtn.addEventListener("click", () => {
          state.channelSubcategory = state.channelSubcategory === sub.key ? "" : sub.key;
          renderList(state, actions);
        });
        dom.channelSubgroups.append(subBtn);
      }

      if (focusedSubcategory !== null) {
        const matchSub = Array.from(dom.channelSubgroups.querySelectorAll<HTMLButtonElement>("button"))
          .find((btn) => btn.dataset.subcategory === focusedSubcategory);
        matchSub?.focus();
      }
    }
  }

  dom.channels.replaceChildren();
  const nothing = state.catalog.channels.length === 0;
  dom.empty.hidden = visible.length > 0;
  if (dom.signalLegend) {
    dom.signalLegend.hidden = visible.length === 0;
  }
  dom.empty.textContent = nothing
    ? (canManageCatalog(state.sessionRole)
      ? "No hay canales todavía. Añádelos desde Admin o Ajustes."
      : "Todavía no hay canales disponibles.")
    : "Ningún canal coincide con la búsqueda.";
  if (state.catalogOpError) {
    dom.catalogError.hidden = false;
    dom.catalogError.textContent = state.catalogOpError;
  } else {
    dom.catalogError.hidden = true;
    dom.catalogError.textContent = "";
  }

  const todayEventsByChannel = countTodayEventsByChannel(
    state.catalog.events,
    state.catalog.channels,
  );

  visible.forEach((item) => {
    const isFavorite = item.isFavorite;
    const row = document.createElement("li");
    row.className = item.channel.id === state.activeChannelId ? "channel is-on" : "channel";
    if (isFavorite) row.classList.add("is-fav");
    if (item.classification.isSecondaryDial) row.classList.add("is-secondary-dial");
    row.dataset.channelId = item.channel.id;
    row.dataset.category = item.classification.category;

    const play = document.createElement("button");
    play.type = "button";
    play.className = "channel-play";
    play.dataset.channelId = item.channel.id;

    const dial = document.createElement("span");
    dial.className = "channel-dial";
    dial.textContent = formatDial(item.channelNumber - 1);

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
    const catLabel = CHANNEL_CATEGORY_LABELS[item.classification.category];
    const sourceLabel = item.sources.length > 1 ? `${item.sources.length} fuentes` : null;
    const hlsLabel = item.primary.kind === "hls" ? "HLS" : null;
    const metaText = [catLabel, sourceLabel, hlsLabel].filter(Boolean).join(" · ");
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
    bar.title = signalBarTooltip(item.primary.health);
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
    const todayEventCount = todayEventsByChannel.get(item.channel.id) ?? 0;
    if (todayEventCount > 0 && actions.onOpenChannelAgenda) {
      const agendaLink = document.createElement("button");
      agendaLink.type = "button";
      agendaLink.className = "channel-agenda-link";
      agendaLink.dataset.channelId = item.channel.id;
      const countText = todayEventCount === 1
        ? "1 evento en Agenda"
        : `${todayEventCount} eventos en Agenda`;
      agendaLink.textContent = countText;
      agendaLink.setAttribute(
        "aria-label",
        `${countText} para ${item.channel.name}`,
      );
      agendaLink.addEventListener("click", () => {
        actions.onOpenChannelAgenda?.(item.channel.id, item.channel.name);
      });
      row.append(agendaLink);
    }
    dom.channels.append(row);
    if (safeLogo && logoPlaceholder && logoScheduler) {
      logoScheduler.schedule(logoPlaceholder, safeLogo);
    }
  });

  const canToggleMore = !view.isAutoExpanded && view.secondaryRows.length > 0;
  dom.channelsMoreWrap.hidden = !canToggleMore;
  if (canToggleMore) {
    const expanded = state.expandedSecondaryDials;
    dom.channelsMoreBtn.setAttribute("aria-expanded", expanded ? "true" : "false");
    dom.channelsMoreBtn.textContent = expanded
      ? "Mostrar menos canales"
      : (view.hiddenSecondaryCount === 1
        ? "Mostrar 1 canal más"
        : `Mostrar ${view.hiddenSecondaryCount} canales más`);
  }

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
