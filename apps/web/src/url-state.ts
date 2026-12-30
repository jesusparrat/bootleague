import { SPORTS, type Sport } from "@bootleague/domain";
import {
  isValidIsoCalendarDay,
  mapLegacySportToAgendaFilter,
  normalizeCompetitionKey,
  type AgendaDayFilter,
  type AgendaSportGroup,
} from "./agenda-view.ts";
import type { DeskTab, SectionFilter } from "./app-state.ts";
import type { ChannelCategoryFilter } from "./channel-taxonomy.ts";

export type UrlViewState = {
  tab: DeskTab;
  category: ChannelCategoryFilter;
  section: SectionFilter;
  group: string;
  day: AgendaDayFilter;
  sportGroup: AgendaSportGroup;
  competition: string;
  from: string;
  to: string;
  finished: boolean;
};

export const DEFAULT_URL_VIEW_STATE: UrlViewState = {
  tab: "channels",
  category: "all",
  section: "all",
  group: "Todos",
  day: "today",
  sportGroup: "",
  competition: "",
  from: "",
  to: "",
  finished: false,
};

const VALID_SECTIONS: ReadonlySet<string> = new Set(["all", "sports", "tdt", "fast", "other"]);
const VALID_SPORTS: ReadonlySet<string> = new Set(SPORTS);
const VALID_DAYS: ReadonlySet<string> = new Set(["today", "tomorrow", "all"]);
const VALID_SPORT_GROUPS: ReadonlySet<string> = new Set([
  "football",
  "basketball",
  "motor",
  "tennis",
  "nfl",
  "other",
]);
const VALID_CATEGORIES: ReadonlySet<string> = new Set([
  "all",
  "favorites",
  "football",
  "basketball",
  "motor",
  "eurosport",
  "multisport",
  "usa",
  "tdt",
  "other",
]);
const MAX_GROUP_LENGTH = 60;
const MAX_COMPETITION_LENGTH = 80;

function mapLegacyGroupToCategory(rawGroup: string): ChannelCategoryFilter | null {
  const folded = rawGroup
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
  if (!folded || folded === "todos") return null;
  if (folded === "favoritos" || folded === "favorites") return "favorites";
  if (folded === "futbol" || folded === "football" || folded === "liga" || folded === "laliga" || folded === "liga de campeones") {
    return "football";
  }
  if (folded === "baloncesto" || folded === "basketball" || folded === "nba") return "basketball";
  if (folded === "motor" || folded === "f1" || folded === "motogp") return "motor";
  if (folded === "eurosport") return "eurosport";
  if (folded === "usa" || folded === "usa / int." || folded === "internacional") return "usa";
  if (folded === "otros deportes" || folded === "multideporte" || folded === "deportes" || folded === "tenis" || folded === "dazn") {
    return "multisport";
  }
  if (folded === "tdt") return "tdt";
  if (folded === "otros" || folded === "other") return "other";
  return null;
}

export function parseUrlViewState(search: string): UrlViewState {
  const params = new URLSearchParams(search);
  const rawTab = (params.get("tab") ?? "").trim().toLowerCase();
  const tab: DeskTab = rawTab === "agenda" || rawTab === "admin" ? rawTab : "channels";

  const rawSection = (params.get("section") ?? "").trim().toLowerCase();
  const section: SectionFilter = VALID_SECTIONS.has(rawSection)
    ? (rawSection as SectionFilter)
    : "all";

  const rawGroup = (params.get("group") ?? "").trim();
  const group = rawGroup.length > 0 && rawGroup.length <= MAX_GROUP_LENGTH
    ? rawGroup
    : "Todos";

  const rawCategory = (params.get("category") ?? "").trim().toLowerCase();
  let category: ChannelCategoryFilter = rawCategory === "other-sports"
    ? "multisport"
    : (VALID_CATEGORIES.has(rawCategory) ? (rawCategory as ChannelCategoryFilter) : "all");
  let effectiveSection = section;
  let effectiveGroup = group;

  if (category === "all") {
    const rawFav = (params.get("favorite") ?? "").trim().toLowerCase();
    if (rawFav === "1" || rawFav === "true") {
      category = "favorites";
    } else if (group !== "Todos") {
      const mapped = mapLegacyGroupToCategory(group);
      if (mapped) {
        category = mapped;
        effectiveGroup = "Todos";
      }
    } else if (section === "tdt") {
      category = "tdt";
      effectiveSection = "all";
    } else if (section === "other") {
      category = "other";
      effectiveSection = "all";
    }
  } else {
    effectiveSection = "all";
    effectiveGroup = "Todos";
  }

  const rawDay = (params.get("day") ?? "").trim().toLowerCase();
  const day: AgendaDayFilter = VALID_DAYS.has(rawDay) ? (rawDay as AgendaDayFilter) : "today";

  const rawSportGroup = (params.get("sportGroup") ?? "").trim().toLowerCase();
  const rawLegacySport = (params.get("sport") ?? "").trim().toLowerCase();
  const rawComp = (params.get("competition") ?? "").trim();

  let sportGroup: AgendaSportGroup = VALID_SPORT_GROUPS.has(rawSportGroup)
    ? (rawSportGroup as AgendaSportGroup)
    : "";
  let competition = rawComp.length > 0 && rawComp.length <= MAX_COMPETITION_LENGTH
    ? normalizeCompetitionKey(rawComp)
    : "";

  if (!sportGroup && VALID_SPORTS.has(rawLegacySport)) {
    const mapped = mapLegacySportToAgendaFilter(rawLegacySport as Sport);
    sportGroup = mapped.sportGroup;
    if (!competition && mapped.competition) {
      competition = mapped.competition;
    }
  }

  const rawFrom = (params.get("from") ?? "").trim();
  const rawTo = (params.get("to") ?? "").trim();
  const from = isValidIsoCalendarDay(rawFrom) ? rawFrom : "";
  const to = isValidIsoCalendarDay(rawTo) ? rawTo : "";

  const rawFinished = (params.get("finished") ?? "").trim().toLowerCase();
  const finished = rawFinished === "1" || rawFinished === "true";

  return {
    tab,
    category,
    section: effectiveSection,
    group: effectiveGroup,
    day,
    sportGroup,
    competition,
    from,
    to,
    finished,
  };
}

export function buildRelativeUrlWithViewState(
  loc: Pick<Location, "pathname" | "search" | "hash">,
  view: UrlViewState,
): string {
  const params = new URLSearchParams(loc.search);

  // Limpiar siempre claves legacy al serializar estado nuevo para evitar contradicciones.
  params.delete("sport");
  params.delete("favorite");

  if (view.tab === "agenda" || view.tab === "admin") {
    params.set("tab", view.tab);
  } else {
    params.delete("tab");
  }

  if (view.tab === "channels") {
    if (view.category !== "all") {
      params.set("category", view.category);
      params.delete("section");
      params.delete("group");
    } else {
      params.delete("category");
      if (view.section !== "all") {
        params.set("section", view.section);
      } else {
        params.delete("section");
      }
      if (view.group && view.group !== "Todos") {
        params.set("group", view.group);
      } else {
        params.delete("group");
      }
    }
  } else {
    params.delete("category");
    params.delete("section");
    params.delete("group");
  }

  if (view.tab === "agenda") {
    if (view.day !== "today") {
      params.set("day", view.day);
    } else {
      params.delete("day");
    }

    if (view.sportGroup) {
      params.set("sportGroup", view.sportGroup);
    } else {
      params.delete("sportGroup");
    }

    if (view.competition) {
      params.set("competition", normalizeCompetitionKey(view.competition));
    } else {
      params.delete("competition");
    }

    if (isValidIsoCalendarDay(view.from)) {
      params.set("from", view.from.trim());
    } else {
      params.delete("from");
    }

    if (isValidIsoCalendarDay(view.to)) {
      params.set("to", view.to.trim());
    } else {
      params.delete("to");
    }

    if (view.finished) {
      params.set("finished", "1");
    } else {
      params.delete("finished");
    }
  } else {
    params.delete("day");
    params.delete("sportGroup");
    params.delete("competition");
    params.delete("from");
    params.delete("to");
    params.delete("finished");
  }

  const qs = params.toString();
  const pathname = loc.pathname || "/";
  const hash = loc.hash || "";
  return `${pathname}${qs ? `?${qs}` : ""}${hash}`;
}

export function syncUrlViewState(
  view: UrlViewState,
  mode: "push" | "replace" = "push",
  loc: Pick<Location, "pathname" | "search" | "hash"> = window.location,
  hist: Pick<History, "pushState" | "replaceState"> = window.history,
): void {
  const current = `${loc.pathname || "/"}${loc.search || ""}${loc.hash || ""}`;
  const next = buildRelativeUrlWithViewState(loc, view);
  if (next === current) return;
  if (mode === "replace") {
    hist.replaceState(null, "", next);
  } else {
    hist.pushState(null, "", next);
  }
}
