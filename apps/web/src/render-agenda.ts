import {
  AGENDA_TIME_SLOT_LABELS,
  AGENDA_TIME_SLOTS,
  agendaEventTemporalStatus,
  currentMadridServiceDay,
  groupEventsByMadridServiceDay,
  madridServiceDayInfo,
  matchChannelsForEvent,
  type AgendaEvent,
  type Sport,
} from "@bootleague/domain";
import {
  madridDateTimeToUtcIso,
  parseAgendaImportPayload,
  parseCsvList,
} from "./agenda-helpers.ts";
import {
  AGENDA_DAY_OPTIONS,
  AGENDA_SPORT_GROUP_LABELS,
  AGENDA_SPORT_GROUP_OPTIONS,
  classifyAgendaSportGroup,
  extractCompetitionOptions,
  filterAgendaEventsForDayAndDates,
  filterAgendaEventsForView,
  formatCompactChannelLabel,
  formatHumanAgendaTime,
  shiftIsoCalendarDay,
  type AgendaDayFilter,
  type AgendaSportGroup,
} from "./agenda-view.ts";
import type { AppState } from "./app-state.ts";
import { agendaPlaySource, channelSources } from "./catalog-view.ts";
import { dom } from "./dom.ts";
import { attachHorizontalScrollControls, syncHorizontalScrollVisibility } from "./h-scroll.ts";
import { canManageCatalog } from "./session-role.ts";

export const AGENDA_CLOCK_REFRESH_MS = 60_000;
const DELETE_CONFIRM_TIMEOUT_MS = 4_000;
const SVG_NS = "http://www.w3.org/2000/svg";

function createPlayIconSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "agenda-play-icon");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("width", "9");
  svg.setAttribute("height", "9");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M2.5 1.8v8.4L10 6z");
  path.setAttribute("fill", "currentColor");
  svg.append(path);
  return svg;
}

export type AgendaActions = {
  onPlayChannel(channelId: string, sourceId: string): void;
  onCatalogUpdated(): void;
  onFilterChange?(mode?: "push" | "replace"): void;
};

export type AgendaOptions = {
  now?: () => number;
  tickIntervalMs?: number;
};

export function initAgenda(
  state: AppState,
  actions: AgendaActions,
  options: AgendaOptions = {},
): {
  refresh(): Promise<void>;
  render(): void;
  setVisible(visible: boolean): void;
  dispose(): void;
} {
  const getNow = options.now ?? (() => Date.now());
  const tickIntervalMs = options.tickIntervalMs ?? AGENDA_CLOCK_REFRESH_MS;
  let clockTimer: ReturnType<typeof setInterval> | null = null;
  let lastVisibleSignature: string | null = null;
  const deleteConfirmTimers = new Set<ReturnType<typeof setTimeout>>();

  function clearDeleteConfirmTimers(): void {
    for (const timer of deleteConfirmTimers) {
      clearTimeout(timer);
    }
    deleteConfirmTimers.clear();
  }

  function closeOpenMorePopovers(except?: HTMLDetailsElement): void {
    for (const details of dom.agendaList.querySelectorAll<HTMLDetailsElement>("details.agenda-more-sources[open]")) {
      if (details !== except) {
        details.open = false;
      }
    }
  }

  function onDocumentClick(event: MouseEvent): void {
    const target = event.target as Node | null;
    if (!target || typeof target.nodeType !== "number") return;
    for (const details of dom.agendaList.querySelectorAll<HTMLDetailsElement>("details.agenda-more-sources[open]")) {
      if (!details.contains(target)) {
        details.open = false;
      }
    }
  }

  function onDocumentKeydown(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    const openDetails = dom.agendaList.querySelector<HTMLDetailsElement>("details.agenda-more-sources[open]");
    if (!openDetails) return;
    openDetails.open = false;
    openDetails.querySelector<HTMLElement>("summary")?.focus({ preventScroll: true });
  }

  document.addEventListener("click", onDocumentClick);
  document.addEventListener("keydown", onDocumentKeydown);

  function currentFilters() {
    return {
      day: state.agendaDay,
      sportGroup: state.agendaSportGroup,
      competition: state.agendaCompetition,
      query: state.agendaQuery,
      channelId: state.agendaChannelId,
      from: state.agendaFrom,
      to: state.agendaTo,
      showFinished: state.agendaShowFinished,
    };
  }

  function computeVisibleSignature(
    visibleEvents: readonly AgendaEvent[],
    nowMs: number,
  ): string {
    const items = visibleEvents
      .map((event) => `${event.id}:${agendaEventTemporalStatus(event, nowMs)}`)
      .join(",");
    return [
      currentMadridServiceDay(nowMs),
      state.agendaDay,
      state.agendaSportGroup,
      state.agendaCompetition,
      state.agendaQuery,
      state.agendaChannelId ?? "",
      state.agendaFrom,
      state.agendaTo,
      state.agendaShowFinished ? "1" : "0",
      items,
    ].join("|");
  }

  function stopClockTicker(): void {
    if (clockTimer !== null) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
  }

  function handleClockTick(): void {
    if (state.activeDeskTab !== "agenda") {
      stopClockTicker();
      return;
    }
    const nowMs = getNow();
    const visibleEvents = filterAgendaEventsForView(
      state.agendaEvents,
      currentFilters(),
      nowMs,
      state.catalog.channels,
    );
    const nextSignature = computeVisibleSignature(visibleEvents, nowMs);
    if (lastVisibleSignature !== null && nextSignature === lastVisibleSignature) {
      return;
    }
    render();
  }

  function setVisible(visible: boolean): void {
    if (!visible) {
      stopClockTicker();
      return;
    }
    if (clockTimer !== null) return;
    // Refresco local del reloj cada 60 s mientras la pestaña Agenda está visible,
    // sin volver a pedir el catálogo ni los eventos al gateway ni repintar si nada cambió.
    clockTimer = setInterval(handleClockTick, tickIntervalMs);
  }

  async function refresh(): Promise<void> {
    if (!state.api) return;
    state.agendaLoading = true;
    state.agendaError = "";
    render();
    try {
      // Pedimos la agenda completa sin filtrar por sport/from/to en servidor:
      // la agrupación visual (Baloncesto/Motor) y el día de servicio Madrid (08:00-07:59)
      // se resuelven de forma instantánea y consistente en cliente sin tocar el gateway.
      const response = await state.api.listEvents({});
      state.agendaEvents = response.events;
    } catch (error) {
      state.agendaError = error instanceof Error ? error.message : "No se ha podido cargar la agenda.";
    } finally {
      state.agendaLoading = false;
      render();
    }
  }

  function renderFilterChips(dayScopedEvents: readonly AgendaEvent[]): void {
    const activeEl = document.activeElement;
    const focusedDay = activeEl instanceof HTMLButtonElement && dom.agendaDayChips.contains(activeEl)
      ? activeEl.dataset.day ?? null
      : null;
    const focusedSport = activeEl instanceof HTMLButtonElement && dom.agendaSportChips.contains(activeEl)
      ? activeEl.dataset.sportGroup ?? null
      : null;
    const focusedComp = activeEl instanceof HTMLButtonElement && dom.agendaCompetitionChips.contains(activeEl)
      ? activeEl.dataset.competition ?? null
      : null;

    dom.agendaDayChips.replaceChildren();
    for (const opt of AGENDA_DAY_OPTIONS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "agenda-chip";
      btn.dataset.day = opt.id;
      btn.setAttribute("aria-pressed", state.agendaDay === opt.id ? "true" : "false");
      btn.textContent = opt.label;
      btn.addEventListener("click", () => {
        if (state.agendaDay === opt.id) return;
        state.agendaDay = opt.id;
        actions.onFilterChange?.("push");
        render();
      });
      dom.agendaDayChips.append(btn);
    }

    const sportCounts = new Map<AgendaSportGroup, number>();
    for (const ev of dayScopedEvents) {
      const group = classifyAgendaSportGroup(ev);
      sportCounts.set(group, (sportCounts.get(group) ?? 0) + 1);
    }

    if (state.agendaSportGroup && (sportCounts.get(state.agendaSportGroup) ?? 0) === 0) {
      state.agendaSportGroup = "";
      state.agendaCompetition = "";
      actions.onFilterChange?.("replace");
    }

    dom.agendaSportChips.replaceChildren();
    for (const opt of AGENDA_SPORT_GROUP_OPTIONS) {
      const count = opt.id === "" ? dayScopedEvents.length : (sportCounts.get(opt.id) ?? 0);
      // Ocultar deportes sin eventos en el día activo (cero botones fantasma).
      if (opt.id !== "" && count === 0) continue;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "agenda-chip agenda-sport-chip";
      btn.dataset.sportGroup = opt.id;
      btn.setAttribute("aria-pressed", state.agendaSportGroup === opt.id ? "true" : "false");
      btn.textContent = opt.id === "" ? `Todos · ${count}` : `${opt.label} ${count}`;
      btn.addEventListener("click", () => {
        if (state.agendaSportGroup === opt.id) return;
        state.agendaSportGroup = opt.id;
        state.agendaCompetition = "";
        actions.onFilterChange?.("push");
        render();
      });
      dom.agendaSportChips.append(btn);
    }

    // Mostrar sub-chips de competición SOLO al seleccionar un deporte con >= 2 competiciones.
    const competitions = state.agendaSportGroup
      ? extractCompetitionOptions(dayScopedEvents, state.agendaSportGroup)
      : [];
    const showCompBar = Boolean(state.agendaSportGroup) && competitions.length >= 2;
    const activeCompValid = showCompBar && competitions.some((c) => c.key === state.agendaCompetition);
    if (state.agendaCompetition && !activeCompValid) {
      state.agendaCompetition = "";
      actions.onFilterChange?.("replace");
    }

    dom.agendaCompetitionChips.hidden = !showCompBar;
    dom.agendaCompetitionChips.replaceChildren();
    if (showCompBar) {
      for (const comp of competitions) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "agenda-chip agenda-comp-chip";
        btn.dataset.competition = comp.key;
        btn.setAttribute("aria-pressed", state.agendaCompetition === comp.key ? "true" : "false");
        btn.textContent = `${comp.label} ${comp.count}`;
        btn.addEventListener("click", () => {
          state.agendaCompetition = state.agendaCompetition === comp.key ? "" : comp.key;
          actions.onFilterChange?.("push");
          render();
        });
        dom.agendaCompetitionChips.append(btn);
      }
    }

    if (focusedDay) {
      dom.agendaDayChips.querySelector<HTMLButtonElement>(`button[data-day="${CSS.escape(focusedDay)}"]`)?.focus();
    } else if (focusedSport !== null) {
      dom.agendaSportChips.querySelector<HTMLButtonElement>(`button[data-sport-group="${CSS.escape(focusedSport)}"]`)?.focus();
    } else if (focusedComp !== null && !dom.agendaCompetitionChips.hidden) {
      dom.agendaCompetitionChips.querySelector<HTMLButtonElement>(`button[data-competition="${CSS.escape(focusedComp)}"]`)?.focus();
    }

    attachHorizontalScrollControls(dom.agendaSportChips, "deportes de la agenda");
    attachHorizontalScrollControls(dom.agendaCompetitionChips, "competiciones");
    syncHorizontalScrollVisibility(dom.agendaCompetitionChips, !showCompBar);
  }

  function renderEventRow(
    event: AgendaEvent,
    manage: boolean,
    nowMs: number,
    openMoreEventIds: ReadonlySet<string>,
  ): HTMLLIElement {
    const status = agendaEventTemporalStatus(event, nowMs);
    const isLive = status === "live";
    const row = document.createElement("li");
    row.className = status === "finished"
      ? "agenda-item is-finished"
      : (isLive ? "agenda-item is-live" : "agenda-item");
    row.dataset.status = status;
    row.dataset.eventId = event.id;

    // Opción A (Filas Guía TV): columna de hora fija a la izquierda
    const timeCol = document.createElement("span");
    timeCol.className = "agenda-time-col";
    const timeVal = document.createElement("span");
    timeVal.className = "agenda-time";
    timeVal.textContent = formatHumanAgendaTime(event);
    timeCol.append(timeVal);
    if (isLive) {
      const liveBadge = document.createElement("span");
      liveBadge.className = "agenda-status-badge is-live";
      liveBadge.textContent = "En directo";
      timeCol.append(liveBadge);
    }

    // Columna central: título legible + competición discreta
    const main = document.createElement("span");
    main.className = "agenda-item-main";

    const title = document.createElement("span");
    title.className = "agenda-title";
    title.textContent = event.title;

    const meta = document.createElement("span");
    meta.className = "agenda-meta";
    const sportGroupLabel = AGENDA_SPORT_GROUP_LABELS[classifyAgendaSportGroup(event)];
    const confidenceTag = event.confidence === "tentative" ? "provisional" : null;
    meta.textContent = [
      event.competition || sportGroupLabel,
      confidenceTag,
    ].filter(Boolean).join(" · ");

    main.append(title, meta);

    // matchChannelsForEvent recibe siempre el catálogo completo, nunca una lista plegada.
    const matched = matchChannelsForEvent(event, state.catalog.channels)
      .map((channel) => {
        const sources = channelSources(state.catalog, channel.id);
        const primary = agendaPlaySource(sources);
        return primary ? { channel, primary } : null;
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    // No duplicar "Emisoras:" cuando ya mostramos botones con los canales coincidentes.
    if (matched.length === 0 && event.broadcasters.length > 0) {
      const broadcasters = document.createElement("span");
      broadcasters.className = "agenda-broadcasters";
      broadcasters.textContent = event.broadcasters.join(", ");
      main.append(broadcasters);
    }

    const [primaryMatch, ...extraMatches] = matched;
    let body: HTMLElement;
    if (primaryMatch) {
      row.classList.add("is-playable");
      const trigger = document.createElement("button");
      trigger.type = "button";
      trigger.className = "agenda-item-body agenda-item-trigger";
      trigger.dataset.agendaFocusKey = `row:${event.id}`;
      trigger.title = `Abrir ${primaryMatch.channel.name}`;
      const srAction = document.createElement("span");
      srAction.className = "sr-only";
      srAction.textContent = `, abrir ${primaryMatch.channel.name}`;
      trigger.append(timeCol, main, srAction);
      trigger.addEventListener("click", () => {
        actions.onPlayChannel(primaryMatch.channel.id, primaryMatch.primary.id);
      });
      body = trigger;
    } else {
      const staticBody = document.createElement("div");
      staticBody.className = "agenda-item-body";
      staticBody.append(timeCol, main);
      body = staticBody;
    }

    // Columna derecha: chips compactos de canal (acento sólido SOLO en directo) + borrar discreto en admin
    const footer = document.createElement("div");
    footer.className = "agenda-actions";

    if (matched.length > 0) {
      if (primaryMatch) {
        const playBtn = document.createElement("button");
        playBtn.type = "button";
        playBtn.className = isLive ? "btn-solid agenda-play is-live-cta" : "btn-outline agenda-play";
        playBtn.dataset.agendaFocusKey = `play:${event.id}:${primaryMatch.channel.id}`;
        const fullLabel = document.createElement("span");
        fullLabel.className = "agenda-play-label agenda-play-label-full";
        fullLabel.textContent = primaryMatch.channel.name;
        const compactLabel = document.createElement("span");
        compactLabel.className = "agenda-play-label agenda-play-label-compact";
        compactLabel.setAttribute("aria-hidden", "true");
        compactLabel.textContent = formatCompactChannelLabel(primaryMatch.channel.name);
        playBtn.append(createPlayIconSvg(), fullLabel, compactLabel);
        playBtn.setAttribute("aria-label", `Ver en ${primaryMatch.channel.name}`);
        playBtn.title = `Ver en ${primaryMatch.channel.name}`;
        playBtn.addEventListener("click", () => {
          actions.onPlayChannel(primaryMatch.channel.id, primaryMatch.primary.id);
        });
        footer.append(playBtn);
      }
      if (extraMatches.length > 0) {
        const more = document.createElement("details");
        more.className = "agenda-more-sources";
        more.dataset.eventId = event.id;
        if (openMoreEventIds.has(event.id)) {
          more.open = true;
        }
        const summary = document.createElement("summary");
        summary.dataset.agendaFocusKey = `more-summary:${event.id}`;
        summary.textContent = `+${extraMatches.length}`;
        summary.setAttribute("aria-label", `Más canales (${extraMatches.length})`);
        more.append(summary);
        const moreList = document.createElement("div");
        moreList.className = "agenda-more-list";
        for (const item of extraMatches) {
          const extraBtn = document.createElement("button");
          extraBtn.type = "button";
          extraBtn.className = "btn-outline agenda-play-alt";
          extraBtn.dataset.agendaFocusKey = `more:${event.id}:${item.channel.id}`;
          const extraLabel = document.createElement("span");
          extraLabel.className = "agenda-play-label";
          extraLabel.textContent = item.channel.name;
          extraBtn.append(createPlayIconSvg(), extraLabel);
          extraBtn.setAttribute("aria-label", `Ver en ${item.channel.name}`);
          extraBtn.addEventListener("click", () => {
            more.open = false;
            actions.onPlayChannel(item.channel.id, item.primary.id);
          });
          moreList.append(extraBtn);
        }
        more.append(moreList);
        more.addEventListener("toggle", () => {
          if (!more.open) {
            delete more.dataset.drop;
            return;
          }
          closeOpenMorePopovers(more);
          const rect = summary.getBoundingClientRect();
          const viewportBottom = typeof window !== "undefined" ? window.innerHeight : 900;
          const listRect = dom.agendaList.getBoundingClientRect();
          const listStyle = typeof window !== "undefined" && typeof window.getComputedStyle === "function"
            ? window.getComputedStyle(dom.agendaList)
            : null;
          const listClips = Boolean(
            listStyle && (listStyle.overflowY === "auto" || listStyle.overflowY === "scroll"),
          );
          const bottomLimit = listClips && listRect.height > 0
            ? Math.min(viewportBottom, listRect.bottom)
            : viewportBottom;
          const spaceBelow = bottomLimit - rect.bottom;
          const estimatedHeight = Math.max(88, extraMatches.length * 44 + 18);
          more.dataset.drop = spaceBelow < estimatedHeight && rect.top > estimatedHeight ? "up" : "down";
        });
        footer.append(more);
      }
    } else {
      const noMatch = document.createElement("span");
      noMatch.className = "agenda-no-match";
      noMatch.textContent = "Sin canal";
      footer.append(noMatch);
    }

    if (manage) {
      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "agenda-delete";
      deleteBtn.dataset.agendaFocusKey = `delete:${event.id}`;
      deleteBtn.dataset.confirm = "false";
      deleteBtn.textContent = "×";
      deleteBtn.title = `Borrar ${event.title}`;
      deleteBtn.setAttribute("aria-label", `Borrar ${event.title}`);
      let resetTimer: ReturnType<typeof setTimeout> | null = null;
      const resetConfirm = () => {
        if (resetTimer !== null) {
          clearTimeout(resetTimer);
          deleteConfirmTimers.delete(resetTimer);
          resetTimer = null;
        }
        deleteBtn.dataset.confirm = "false";
        deleteBtn.textContent = "×";
        deleteBtn.setAttribute("aria-label", `Borrar ${event.title}`);
      };
      deleteBtn.addEventListener("click", () => {
        if (!state.api) return;
        if (deleteBtn.dataset.confirm !== "true") {
          deleteBtn.dataset.confirm = "true";
          deleteBtn.textContent = "¿Borrar?";
          deleteBtn.setAttribute("aria-label", `Confirmar borrado de ${event.title}`);
          resetTimer = setTimeout(resetConfirm, DELETE_CONFIRM_TIMEOUT_MS);
          deleteConfirmTimers.add(resetTimer);
          return;
        }
        resetConfirm();
        void state.api.removeEvent(event.id).then((result) => {
          state.catalog = result.catalog;
          state.agendaEvents = result.catalog.events;
          actions.onCatalogUpdated();
          void refresh();
        }).catch((error: unknown) => {
          state.agendaError = error instanceof Error ? error.message : "No se ha podido borrar el evento.";
          render();
        });
      });
      footer.append(deleteBtn);
    }

    row.append(body, footer);
    return row;
  }

  function render(): void {
    const nowMs = getNow();
    const filters = currentFilters();
    const dayScopedEvents = filterAgendaEventsForDayAndDates(state.agendaEvents, filters, nowMs);
    const visibleEvents = filterAgendaEventsForView(
      state.agendaEvents,
      filters,
      nowMs,
      state.catalog.channels,
    );
    lastVisibleSignature = computeVisibleSignature(visibleEvents, nowMs);

    if (dom.agendaSearch && dom.agendaSearch.value !== state.agendaQuery) {
      dom.agendaSearch.value = state.agendaQuery;
    }
    if (dom.agendaSearchClear) {
      dom.agendaSearchClear.hidden = !state.agendaQuery.trim() && !state.agendaChannelId;
    }

    // Captura desplegables abiertos y foco activo antes de reconstruir la lista.
    const openMoreEventIds = new Set<string>();
    for (const details of dom.agendaList.querySelectorAll<HTMLDetailsElement>("details.agenda-more-sources")) {
      if (details.open && details.dataset.eventId) {
        openMoreEventIds.add(details.dataset.eventId);
      }
    }
    const activeEl = document.activeElement;
    const focusedKey = activeEl instanceof HTMLElement && dom.agendaList.contains(activeEl)
      ? activeEl.dataset.agendaFocusKey ?? null
      : null;

    renderFilterChips(dayScopedEvents);

    const visibleAfterChipSync = filterAgendaEventsForView(
      state.agendaEvents,
      currentFilters(),
      nowMs,
      state.catalog.channels,
    );
    lastVisibleSignature = computeVisibleSignature(visibleAfterChipSync, nowMs);

    if (state.activeDeskTab === "agenda") {
      dom.deskTitle.textContent = "Agenda";
      dom.channelCount.textContent = state.agendaLoading
        ? "Cargando"
        : `${visibleAfterChipSync.length} ${visibleAfterChipSync.length === 1 ? "evento" : "eventos"}`;
    }

    const prevScrollTop = dom.agendaList.scrollTop;
    dom.agendaError.hidden = !state.agendaError;
    dom.agendaError.textContent = state.agendaError;

    clearDeleteConfirmTimers();
    dom.agendaList.replaceChildren();
    const showSkeleton = state.agendaLoading && state.agendaEvents.length === 0;
    dom.agendaEmpty.hidden = state.agendaLoading || Boolean(state.agendaError) || visibleAfterChipSync.length > 0;
    if (showSkeleton) {
      const skel = document.createElement("li");
      skel.className = "agenda-skeleton";
      skel.setAttribute("role", "status");
      skel.setAttribute("aria-label", "Cargando agenda");
      for (let i = 0; i < 3; i += 1) {
        const rowSkel = document.createElement("span");
        rowSkel.className = "agenda-skeleton-row";
        rowSkel.setAttribute("aria-hidden", "true");
        skel.append(rowSkel);
      }
      dom.agendaList.append(skel);
      return;
    }
    if (!state.agendaLoading && !state.agendaError && visibleAfterChipSync.length === 0) {
      if (state.agendaQuery.trim() || state.agendaChannelId) {
        dom.agendaEmpty.textContent = state.agendaDay === "today"
          ? "Ningún evento hoy coincide con la búsqueda. Prueba en Mañana o limpia el filtro."
          : "Ningún evento coincide con la búsqueda.";
      } else if (state.agendaDay === "today" && state.agendaEvents.length > 0) {
        dom.agendaEmpty.textContent = "No hay más eventos hoy. Prueba en Mañana.";
      } else if (state.agendaDay === "tomorrow" && state.agendaEvents.length > 0) {
        dom.agendaEmpty.textContent = "No hay eventos para mañana.";
      } else {
        dom.agendaEmpty.textContent = "No hay eventos próximos ni en directo.";
      }
    }
    const manage = canManageCatalog(state.sessionRole);

    const groups = groupEventsByMadridServiceDay(visibleAfterChipSync, nowMs);
    for (const group of groups) {
      const dayHeading = document.createElement("li");
      dayHeading.className = "agenda-day-heading";
      dayHeading.dataset.serviceDay = group.serviceDay;
      dayHeading.textContent = group.label;
      dom.agendaList.append(dayHeading);

      for (const slot of AGENDA_TIME_SLOTS) {
        const slotEvents = group[slot];
        if (slotEvents.length === 0) continue;
        const slotHeading = document.createElement("li");
        slotHeading.className = slot === "madrugada"
          ? "agenda-slot-heading agenda-madrugada-heading"
          : "agenda-slot-heading";
        slotHeading.dataset.slot = slot;
        slotHeading.textContent = AGENDA_TIME_SLOT_LABELS[slot];
        dom.agendaList.append(slotHeading);

        for (const event of slotEvents) {
          dom.agendaList.append(renderEventRow(event, manage, nowMs, openMoreEventIds));
        }
      }

      for (const event of group.untimed) {
        dom.agendaList.append(renderEventRow(event, manage, nowMs, openMoreEventIds));
      }
    }

    if (focusedKey) {
      const target = Array.from(dom.agendaList.querySelectorAll<HTMLElement>("[data-agenda-focus-key]"))
        .find((el) => el.dataset.agendaFocusKey === focusedKey);
      target?.focus();
    }
    dom.agendaList.scrollTop = prevScrollTop;
  }

  function adjustDayAfterAdminMutation(targetEvents: readonly AgendaEvent[]): void {
    if (targetEvents.length === 0 || state.agendaDay === "all") return;
    const nowMs = getNow();
    const today = currentMadridServiceDay(nowMs);
    const tomorrow = shiftIsoCalendarDay(today, 1);
    const days = new Set(
      targetEvents
        .map((ev) => madridServiceDayInfo(ev).serviceDay)
        .filter((d): d is string => Boolean(d)),
    );
    const wanted: AgendaDayFilter | null = state.agendaDay === "today"
      ? (days.has(today) ? null : (days.size === 1 && days.has(tomorrow) ? "tomorrow" : "all"))
      : (days.has(tomorrow) ? null : "all");
    if (wanted) {
      state.agendaDay = wanted;
      actions.onFilterChange?.("replace");
    }
  }

  dom.agendaFilters.addEventListener("submit", (event) => {
    event.preventDefault();
    render();
  });

  const onAgendaSearchInput = () => {
    if (!dom.agendaSearch) return;
    state.agendaQuery = dom.agendaSearch.value;
    state.agendaChannelId = null;
    render();
  };

  const onAgendaSearchKeydown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    if (!state.agendaQuery && !state.agendaChannelId) return;
    event.preventDefault();
    state.agendaQuery = "";
    state.agendaChannelId = null;
    render();
  };

  const onAgendaSearchClear = () => {
    state.agendaQuery = "";
    state.agendaChannelId = null;
    render();
    dom.agendaSearch?.focus({ preventScroll: true });
  };

  dom.agendaSearch?.addEventListener("input", onAgendaSearchInput);
  dom.agendaSearch?.addEventListener("keydown", onAgendaSearchKeydown);
  dom.agendaSearchClear?.addEventListener("click", onAgendaSearchClear);

  dom.agendaCreateForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!state.api || !canManageCatalog(state.sessionRole)) return;
    const data = new FormData(dom.agendaCreateForm);
    const sportRaw = String(data.get("sport") ?? "");
    const competition = String(data.get("competition") ?? "");
    const title = String(data.get("title") ?? "");
    const date = String(data.get("date") ?? "").trim();
    const time = String(data.get("time") ?? "").trim();
    const broadcasters = parseCsvList(String(data.get("broadcasters") ?? ""));

    dom.agendaCreateStatus.textContent = "";
    let startsAt = date;
    let timeKnown = false;
    try {
      if (time) {
        startsAt = madridDateTimeToUtcIso(date, time);
        timeKnown = true;
      }
    } catch (error) {
      dom.agendaCreateStatus.textContent = error instanceof Error ? error.message : "Fecha u hora no válida.";
      return;
    }

    void state.api.createEvent({
      sport: sportRaw as Sport,
      competition,
      title,
      startsAt,
      timeKnown,
      broadcasters,
      source: "manual",
      confidence: "confirmed",
    }).then((result) => {
      state.catalog = result.catalog;
      state.agendaEvents = result.catalog.events;
      dom.agendaCreateForm.reset();
      dom.agendaCreateStatus.textContent = "Evento guardado.";
      adjustDayAfterAdminMutation([result.event]);
      actions.onCatalogUpdated();
      void refresh();
    }).catch((error: unknown) => {
      dom.agendaCreateStatus.textContent = error instanceof Error ? error.message : "No se ha podido guardar el evento.";
    });
  });

  dom.agendaImportForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!state.api || !canManageCatalog(state.sessionRole)) return;
    const data = new FormData(dom.agendaImportForm);
    const source = String(data.get("source") ?? "");
    const rawJson = String(data.get("eventsJson") ?? "");
    dom.agendaImportStatus.textContent = "";

    let payload;
    try {
      payload = parseAgendaImportPayload(rawJson, source);
    } catch (error) {
      dom.agendaImportStatus.textContent = error instanceof Error ? error.message : "JSON no válido.";
      return;
    }

    void state.api.importEvents(payload).then((result) => {
      state.catalog = result.catalog;
      state.agendaEvents = result.catalog.events;
      dom.agendaImportForm.reset();
      dom.agendaImportStatus.textContent = `${result.count} eventos importados en ${result.source}.`;
      adjustDayAfterAdminMutation(result.catalog.events);
      actions.onCatalogUpdated();
      void refresh();
    }).catch((error: unknown) => {
      dom.agendaImportStatus.textContent = error instanceof Error ? error.message : "No se ha podido importar la agenda.";
    });
  });

  return {
    refresh,
    render,
    setVisible,
    dispose() {
      stopClockTicker();
      clearDeleteConfirmTimers();
      document.removeEventListener("click", onDocumentClick);
      document.removeEventListener("keydown", onDocumentKeydown);
      dom.agendaSearch?.removeEventListener("input", onAgendaSearchInput);
      dom.agendaSearch?.removeEventListener("keydown", onAgendaSearchKeydown);
      dom.agendaSearchClear?.removeEventListener("click", onAgendaSearchClear);
    },
  };
}
