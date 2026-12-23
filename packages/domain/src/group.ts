import { normalize } from "./text.ts";

const RULES: { test: RegExp; group: string }[] = [
  { test: /\b(nfl|super bowl|futbol americano)\b/, group: "Fútbol americano" },
  { test: /\b(formula 1|\bf1\b|gran premio)\b/, group: "Fórmula 1" },
  { test: /\b(motogp|moto gp|worldsbk)\b/, group: "Motociclismo" },
  { test: /\b(nba|baloncesto|acb|euroliga)\b/, group: "Baloncesto" },
  { test: /\b(tenis|atp|wta|roland garros|wimbledon)\b/, group: "Tenis" },
  { test: /\b(laliga|champions|europa league|futbol|liga)\b/, group: "Fútbol" },
  { test: /\b(tdt|teledeporte|la 1|la 2|antena 3|telecinco)\b/, group: "Generalista" },
];

/** El grupo que escribe la persona gana. Si no hay, se sugiere por el nombre. */
export function suggestGroup(name: string, explicit?: string | null): string {
  const given = explicit?.trim();
  if (given) return given;
  const n = normalize(name);
  for (const rule of RULES) {
    if (rule.test.test(n)) return rule.group;
  }
  return "Otros";
}

function isAllUpper(label: string): boolean {
  return label === label.toUpperCase() && label !== label.toLowerCase();
}

function pickGroupLabel(variants: Map<string, number>): string {
  const ordered = [...variants.entries()].sort((a, b) => {
    const aUpper = isAllUpper(a[0]);
    const bUpper = isAllUpper(b[0]);
    if (aUpper !== bUpper) return aUpper ? 1 : -1;
    if (a[1] !== b[1]) return b[1] - a[1];
    return a[0].localeCompare(b[0], "es");
  });
  return ordered[0]?.[0] ?? "";
}

export function groupCounts(channels: { group: string }[]): { name: string; count: number }[] {
  const buckets = new Map<string, { count: number; variants: Map<string, number> }>();
  for (const channel of channels) {
    const label = channel.group.trim();
    const key = normalize(label);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { count: 0, variants: new Map() };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    bucket.variants.set(label, (bucket.variants.get(label) ?? 0) + 1);
  }
  return [...buckets.values()]
    .map((bucket) => ({ name: pickGroupLabel(bucket.variants), count: bucket.count }))
    .sort((a, b) => a.name.localeCompare(b.name, "es"));
}
