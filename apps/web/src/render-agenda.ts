import {
  AGENDA_TIME_SLOT_LABELS,
  AGENDA_TIME_SLOTS,
  agendaEventTemporalStatus,
  currentMadridServiceDay,
  filterVisibleAgendaEvents,
  formatMadrid,
  groupEventsByMadridServiceDay,
  matchChannelsForEvent,
  SPORTS,
  type AgendaEvent,
  type Sport,
} from "@bootleague/domain";
import {
  madridDateTimeToUtcIso,
  parseAgendaImportPayload,
  parseCsvList,
  sportLabel,
} from "./agenda-helpers.ts";
import type { AppState } from "./app-state.ts";
import { agendaPlaySource, channelSources } from "./catalog-view.ts";
import { dom } from "./dom.ts";
import { canManageCatalog } from "./session-role.ts";

export const AGENDA_CLOCK_REFRESH_MS = 60_000;

export type AgendaActions = {
  onPlayChannel(channelId: string, sourceId: string): void;
  onCatalogUpdated(): void;
  onFilterChange?(): void;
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

  function computeVisibleSignature(
    visibleEvents: readonly AgendaEvent[],
    nowMs: number,
    showFinished: boolean,
  ): string {
    const items = visibleEvents
      .map((event) => `${event.id}:${agendaEventTemporalStatus(event, nowMs)}`)
      .join(",");
    return `${currentMadridServiceDay(nowMs)}|${showFinished ? "1" : "0"}|${items}`;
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
    const visibleEvents = filterVisibleAgendaEvents(state.agendaEvents, nowMs, state.agendaShowFinished);
    const nextSignature = computeVisibleSignature(visibleEvents, nowMs, state.agendaShowFinished);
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
      const response = await state.api.listEvents({
        sport: state.agendaSport || undefined,
        from: state.agendaFrom || undefined,
        to: state.agendaTo || undefined,
      });
      state.agendaEvents = response.events;
    } catch (error) {
      state.agendaError = error instanceof Error ? error.message : "No se ha podido cargar la agenda.";
    } finally {
      state.agendaLoading = false;
      render();
    }
  }

  function renderEventRow(
    event: AgendaEvent,
    manage: boolean,
    nowMs: number,
    openMoreEventIds: ReadonlySet<string>,
  ): HTMLLIElement {
    const status = agendaEventTemporalStatus(event, nowMs);
    const row = document.createElement("li");
    row.className = status === "finished" ? "agenda-item is-finished" : "agenda-item";
    row.dataset.status = status;
    row.dataset.eventId = event.id;

    const meta = document.createElement("p");
    meta.className = "agenda-meta";
    const confidenceTag = event.confidence === "tentative" ? "provisional" : null;
    meta.textContent = [
      sportLabel(event.sport),
      event.competition,
      formatMadrid(event),
      confidenceTag,
    ].filter(Boolean).join(" · ");

    if (status === "live" || status === "finished") {
      const badge = document.createElement("span");
      badge.className = status === "live" ? "agenda-status-badge is-live" : "agenda-status-badge is-finished";
      badge.textContent = status === "live" ? "En directo" : "Terminado";
      meta.append(" ", badge);
    }

    const title = document.createElement("p");
    title.className = "agenda-title";
    title.textContent = event.title;

    row.append(meta, title);

    if (event.broadcasters.length > 0) {
      const broadcasters = document.createElement("p");
      broadcasters.className = "agenda-broadcasters";
      broadcasters.textContent = `Emisoras: ${event.broadcasters.join(", ")}`;
      row.append(broadcasters);
    }

    const footer = document.createElement("div");
    footer.className = "agenda-actions";

    const matched = matchChannelsForEvent(event, state.catalog.channels)
      .map((channel) => {
        const sources = channelSources(state.catalog, channel.id);
        const primary = agendaPlaySource(sources);
        return primary ? { channel, primary } : null;
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    if (matched.length > 0) {
      const [primaryMatch, altMatch, ...restMatches] = matched;
      if (primaryMatch) {
        const playBtn = document.createElement("button");
        playBtn.type = "button";
        playBtn.className = "btn-solid agenda-play";
        playBtn.dataset.agendaFocusKey = `play:${event.id}:${primaryMatch.channel.id}`;
        playBtn.textContent = `Ver en ${primaryMatch.channel.name}`;
        playBtn.addEventListener("click", () => {
          actions.onPlayChannel(primaryMatch.channel.id, primaryMatch.primary.id);
        });
        footer.append(playBtn);
      }
      if (altMatch) {
        const altBtn = document.createElement("button");
        altBtn.type = "button";
        altBtn.className = "btn-outline agenda-play-alt";
        altBtn.dataset.agendaFocusKey = `alt:${event.id}:${altMatch.channel.id}`;
        altBtn.textContent = altMatch.channel.name;
        altBtn.setAttribute("aria-label", `Alternativa: ver en ${altMatch.channel.name}`);
        altBtn.addEventListener("click", () => {
          actions.onPlayChannel(altMatch.channel.id, altMatch.primary.id);
        });
        footer.append(altBtn);
      }
      if (restMatches.length > 0) {
        const more = document.createElement("details");
        more.className = "agenda-more-sources";
        more.dataset.eventId = event.id;
        if (openMoreEventIds.has(event.id)) {
          more.open = true;
        }
        const summary = document.createElement("summary");
        summary.dataset.agendaFocusKey = `more-summary:${event.id}`;
        summary.textContent = `Más canales (${restMatches.length})`;
        more.append(summary);
        const moreList = document.createElement("div");
        moreList.className = "agenda-more-list";
        for (const item of restMatches) {
          const extraBtn = document.createElement("button");
          extraBtn.type = "button";
          extraBtn.className = "btn-outline agenda-play-alt";
          extraBtn.dataset.agendaFocusKey = `more:${event.id}:${item.channel.id}`;
          extraBtn.textContent = item.channel.name;
          extraBtn.addEventListener("click", () => {
            actions.onPlayChannel(item.channel.id, item.primary.id);
          });
          moreList.append(extraBtn);
        }
        more.append(moreList);
        footer.append(more);
      }
    } else {
      const noMatch = document.createElement("span");
      noMatch.className = "agenda-no-match";
      noMatch.textContent = "Sin canal coincidente en tu lista.";
      footer.append(noMatch);
    }

    if (manage) {
      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "btn-outline agenda-delete";
      deleteBtn.dataset.agendaFocusKey = `delete:${event.id}`;
      deleteBtn.textContent = "Borrar";
      deleteBtn.setAttribute("aria-label", `Borrar ${event.title}`);
      deleteBtn.addEventListener("click", () => {
        if (!state.api) return;
        void state.api.removeEvent(event.id).then((result) => {
          state.catalog = result.catalog;
          actions.onCatalogUpdated();
          void refresh();
        }).catch((error: unknown) => {
          state.agendaError = error instanceof Error ? error.message : "No se ha podido borrar el evento.";
          render();
        });
      });
      footer.append(deleteBtn);
    }
    row.append(footer);
    return row;
  }

  function render(): void {
    const nowMs = getNow();
    const visibleEvents = filterVisibleAgendaEvents(state.agendaEvents, nowMs, state.agendaShowFinished);
    lastVisibleSignature = computeVisibleSignature(visibleEvents, nowMs, state.agendaShowFinished);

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

    dom.agendaFilterSport.value = state.agendaSport;
    dom.agendaFilterFrom.value = state.agendaFrom;
    dom.agendaFilterTo.value = state.agendaTo;
    dom.agendaShowFinished.checked = state.agendaShowFinished;

    if (state.activeDeskTab === "agenda") {
      dom.deskTitle.textContent = "Agenda";
      dom.channelCount.textContent = state.agendaLoading
        ? "Cargando"
        : `${visibleEvents.length} ${visibleEvents.length === 1 ? "evento" : "eventos"}`;
    }

    const prevScrollTop = dom.agendaList.scrollTop;
    dom.agendaError.hidden = !state.agendaError;
    dom.agendaError.textContent = state.agendaError;

    dom.agendaList.replaceChildren();
    const showSkeleton = state.agendaLoading && state.agendaEvents.length === 0;
    dom.agendaEmpty.hidden = state.agendaLoading || Boolean(state.agendaError) || visibleEvents.length > 0;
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
    if (!state.agendaLoading && !state.agendaError && visibleEvents.length === 0) {
      dom.agendaEmpty.textContent = state.agendaEvents.length > 0 && !state.agendaShowFinished
        ? "No hay eventos próximos ni en directo. Activa «Ver terminados» para ver los anteriores."
        : "No hay eventos en la agenda para este filtro.";
    }
    const manage = canManageCatalog(state.sessionRole);

    const groups = groupEventsByMadridServiceDay(visibleEvents, nowMs);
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

  dom.agendaFilters.addEventListener("submit", (event) => {
    event.preventDefault();
    const sportRaw = dom.agendaFilterSport.value;
    state.agendaSport = (SPORTS as readonly string[]).includes(sportRaw) ? (sportRaw as Sport) : "";
    state.agendaFrom = dom.agendaFilterFrom.value;
    state.agendaTo = dom.agendaFilterTo.value;
    actions.onFilterChange?.();
    void refresh();
  });

  dom.agendaFilterSport.addEventListener("change", () => {
    const sportRaw = dom.agendaFilterSport.value;
    state.agendaSport = (SPORTS as readonly string[]).includes(sportRaw) ? (sportRaw as Sport) : "";
    actions.onFilterChange?.();
    void refresh();
  });

  dom.agendaShowFinished.addEventListener("change", () => {
    state.agendaShowFinished = dom.agendaShowFinished.checked;
    actions.onFilterChange?.();
    render();
  });

  dom.agendaFilterClear.addEventListener("click", () => {
    state.agendaSport = "";
    state.agendaFrom = "";
    state.agendaTo = "";
    state.agendaShowFinished = false;
    actions.onFilterChange?.();
    void refresh();
  });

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
      dom.agendaCreateForm.reset();
      dom.agendaCreateStatus.textContent = "Evento guardado.";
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
      dom.agendaImportForm.reset();
      dom.agendaImportStatus.textContent = `${result.count} eventos importados en ${result.source}.`;
      actions.onCatalogUpdated();
      void refresh();
    }).catch((error: unknown) => {
      dom.agendaImportStatus.textContent = error instanceof Error ? error.message : "No se ha podido importar la agenda.";
    });
  });

  return { refresh, render, setVisible, dispose: stopClockTicker };
}
