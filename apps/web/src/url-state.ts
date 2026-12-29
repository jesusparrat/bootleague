import { SPORTS, type Sport } from "@bootleague/domain";
import type { DeskTab, SectionFilter } from "./app-state.ts";

export type UrlViewState = {
  tab: DeskTab;
  section: SectionFilter;
  group: string;
  sport: Sport | "";
  finished: boolean;
};

export const DEFAULT_URL_VIEW_STATE: UrlViewState = {
  tab: "channels",
  section: "all",
  group: "Todos",
  sport: "",
  finished: false,
};

const VALID_SECTIONS: ReadonlySet<string> = new Set(["all", "sports", "tdt", "fast", "other"]);
const VALID_SPORTS: ReadonlySet<string> = new Set(SPORTS);
const MAX_GROUP_LENGTH = 60;

export function parseUrlViewState(search: string): UrlViewState {
  const params = new URLSearchParams(search);
  const rawTab = params.get("tab");
  const tab: DeskTab = rawTab === "agenda" ? "agenda" : "channels";

  const rawSection = params.get("section") ?? "";
  const section: SectionFilter = VALID_SECTIONS.has(rawSection)
    ? (rawSection as SectionFilter)
    : "all";

  const rawGroup = (params.get("group") ?? "").trim();
  const group = rawGroup.length > 0 && rawGroup.length <= MAX_GROUP_LENGTH
    ? rawGroup
    : "Todos";

  const rawSport = (params.get("sport") ?? "").trim().toLowerCase();
  const sport: Sport | "" = VALID_SPORTS.has(rawSport) ? (rawSport as Sport) : "";

  const rawFinished = (params.get("finished") ?? "").trim().toLowerCase();
  const finished = rawFinished === "1" || rawFinished === "true";

  return { tab, section, group, sport, finished };
}

export function buildRelativeUrlWithViewState(
  loc: Pick<Location, "pathname" | "search" | "hash">,
  view: UrlViewState,
): string {
  const params = new URLSearchParams(loc.search);
  if (view.tab === "agenda") {
    params.set("tab", "agenda");
  } else {
    params.delete("tab");
  }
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
  if (view.sport) {
    params.set("sport", view.sport);
  } else {
    params.delete("sport");
  }
  if (view.finished) {
    params.set("finished", "1");
  } else {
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
