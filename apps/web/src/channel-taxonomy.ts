import {
  channelSection,
  matchesQuery,
  normalize,
  type Channel,
  type Section,
  type Source,
} from "@bootleague/domain";

export type ChannelCategory =
  | "football"
  | "basketball"
  | "motor"
  | "eurosport"
  | "multisport"
  | "usa"
  | "tdt"
  | "other";

export type ChannelCategoryFilter = "all" | "favorites" | ChannelCategory;

export const CHANNEL_CATEGORY_ORDER: readonly ChannelCategory[] = [
  "football",
  "basketball",
  "motor",
  "eurosport",
  "multisport",
  "usa",
  "tdt",
  "other",
];

export const CHANNEL_CATEGORY_LABELS: Record<ChannelCategory, string> = {
  football: "Fútbol",
  basketball: "Baloncesto",
  motor: "Motor",
  eurosport: "Eurosport",
  multisport: "Multideporte",
  usa: "USA / Int.",
  tdt: "TDT",
  other: "Otros",
};

export type ChannelSubcategory = {
  key: string;
  label: string;
};

export type ChannelSubcategoryOption = {
  key: string;
  label: string;
  count: number;
};

/**
 * Lista positiva de canales TDT gratuitos en abierto y sus variantes de escritura.
 * Excluye canales de suscripción de pago.
 */
export const TDT_ALLOWLIST: ReadonlySet<string> = new Set([
  "la 1",
  "la1",
  "teledeporte",
  "telecinco",
  "mega",
  "real madrid tv",
  "esport3",
  "esport 3",
  "la otra",
]);

function foldChannelText(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function foldAlphaNum(raw: string | null | undefined): string {
  return foldChannelText(raw).replace(/[^a-z0-9+#]+/g, " ").replace(/\s+/g, " ").trim();
}

function hasPremiumSubscriptionBrand(nameFolded: string, broadcasterFolded: string): boolean {
  const combined = `${nameFolded} ${broadcasterFolded}`;
  return /(?:^|\s)(?:m\+|movistar|dazn|eurosport|sky\s*sport|espn|fox\s*sport|bein|sport\s*tv|direct\s*sport|tennis\s*channel)(?:\s|$|\+)/.test(combined);
}

export type SecondaryDialRule = {
  familyKey: string;
  pattern: RegExp;
  minSecondaryNumber: number;
};

/**
 * Tabla explícita de familias normalizadas para plegar canales secundarios.
 * Modo fail-open: ningún canal desconocido ni sufijo numérico genérico se pliega.
 * 4K por sí solo nunca marca un canal como secundario.
 */
export const SECONDARY_DIAL_RULES: readonly SecondaryDialRule[] = [
  {
    familyKey: "laliga-hypermotion",
    pattern: /^(?:laliga|la liga)\s+(?:tv\s+)?hypermotion\s+(?:m\s*)?(\d+)$/,
    minSecondaryNumber: 2,
  },
  {
    familyKey: "m-laliga",
    pattern: /^(?:m\+|movistar\+?)\s+laliga(?:\s*tv)?\s+(\d+)$/,
    minSecondaryNumber: 3,
  },
  {
    familyKey: "dazn-laliga",
    pattern: /^dazn\s+laliga\s+(\d+)$/,
    minSecondaryNumber: 3,
  },
  {
    familyKey: "m-champions",
    pattern: /^(?:m\+|movistar\+?)\s+liga\s+de\s+campeones\s+(\d+)$/,
    minSecondaryNumber: 4,
  },
  {
    familyKey: "m-deportes",
    pattern: /^(?:m\+|movistar\+?)\s+deportes\s+(\d+)$/,
    minSecondaryNumber: 3,
  },
  {
    familyKey: "m-vamos",
    pattern: /^(?:m\+|movistar\+?)\s+#?vamos\s+(\d+)$/,
    minSecondaryNumber: 2,
  },
  {
    familyKey: "m-golf",
    pattern: /^(?:m\+|movistar\+?)\s+golf\s+(\d+)$/,
    minSecondaryNumber: 2,
  },
  {
    familyKey: "baloncesto-multidial",
    pattern: /^(?:dazn|m\+|movistar\+?)\s+baloncesto\s+(\d+)$/,
    minSecondaryNumber: 3,
  },
  {
    familyKey: "eurosport-multidial",
    pattern: /^eurosport\s+(\d+)$/,
    minSecondaryNumber: 3,
  },
];

export type SecondaryDialMatch = {
  isSecondary: boolean;
  familyKey: string | null;
  dialNumber: number | null;
};

export function detectSecondaryDial(channelName: string): SecondaryDialMatch {
  const folded = foldAlphaNum(channelName);
  for (const rule of SECONDARY_DIAL_RULES) {
    const match = rule.pattern.exec(folded);
    if (!match) continue;
    const dialNumber = Number(match[1]);
    if (Number.isFinite(dialNumber) && dialNumber >= rule.minSecondaryNumber) {
      return { isSecondary: true, familyKey: rule.familyKey, dialNumber };
    }
    return { isSecondary: false, familyKey: rule.familyKey, dialNumber };
  }
  return { isSecondary: false, familyKey: null, dialNumber: null };
}

export type ChannelClassification = {
  category: ChannelCategory;
  categories: readonly ChannelCategory[];
  subcategories: Partial<Record<ChannelCategory, ChannelSubcategory>>;
  priorityRank: number;
  isSecondaryDial: boolean;
  familyKey: string | null;
};

function computePriorityRank(
  nameFolded: string,
  category: ChannelCategory,
  secondary: SecondaryDialMatch,
): number {
  if (secondary.isSecondary) {
    return 500 + (secondary.dialNumber ?? 99);
  }
  if (category === "football") {
    if (/^(?:m\+|movistar\+?)\s+laliga(?:\s*tv)?$/.test(nameFolded)) return 10;
    if (/^(?:m\+|movistar\+?)\s+laliga(?:\s*tv)?\s+2$/.test(nameFolded)) return 12;
    if (/^dazn\s+laliga$/.test(nameFolded)) return 20;
    if (/^dazn\s+laliga\s+2$/.test(nameFolded)) return 22;
    if (/^(?:laliga|la liga)\s+(?:tv\s+)?hypermotion$/.test(nameFolded)) return 26;
    if (/^(?:m\+|movistar\+?)\s+liga\s+de\s+campeones$/.test(nameFolded)) return 30;
    if (/^(?:m\+|movistar\+?)\s+liga\s+de\s+campeones\s+2$/.test(nameFolded)) return 32;
    if (/^(?:m\+|movistar\+?)\s+liga\s+de\s+campeones\s+3$/.test(nameFolded)) return 34;
    if (/^dazn\s*1$/.test(nameFolded)) return 45;
    if (/^dazn\s*2$/.test(nameFolded)) return 47;
    if (/^dazn\s*3$/.test(nameFolded)) return 49;
    if (/^dazn\s*4$/.test(nameFolded)) return 51;
    if (/^dazn\s*[1-4]\s+italia$/.test(nameFolded)) return 70;
    if (/^sky\s+sports?\s+laliga/.test(nameFolded)) return 75;
    if (/^bein\s+sports?/.test(nameFolded)) return 80;
    return 100;
  }
  if (category === "basketball") {
    if (/^(?:m\+|movistar\+?)\s+baloncesto$/.test(nameFolded)) return 10;
    if (/^(?:m\+|movistar\+?)\s+baloncesto\s+2$/.test(nameFolded)) return 15;
    if (/^dazn\s+baloncesto$/.test(nameFolded)) return 20;
    if (/^dazn\s+baloncesto\s+2$/.test(nameFolded)) return 25;
    if (/^nba\s+tv$/.test(nameFolded)) return 30;
    if (/^nba\s+espn$/.test(nameFolded)) return 35;
    return 100;
  }
  if (category === "motor") {
    if (/^dazn\s+(?:f1|formula\s*1)(?:\b|$)/.test(nameFolded)) return 10;
    if (/^dazn\s+moto\s*gp(?:\b|$)/.test(nameFolded)) return 20;
    if (/^sky\s+sport\s+moto\s*gp(?:\b|$)/.test(nameFolded)) return 30;
    if (/^rally\s+tv$/.test(nameFolded)) return 40;
    return 100;
  }
  if (category === "eurosport") {
    if (/^eurosport\s*1$/.test(nameFolded)) return 10;
    if (/^eurosport\s*2$/.test(nameFolded)) return 20;
    if (/^eurosport\s*4k$/.test(nameFolded)) return 30;
    return 100;
  }
  if (category === "multisport") {
    if (/^movistar\s*\+$|^movistar\s+plus\+?$/.test(nameFolded)) return 10;
    if (/^(?:m\+|movistar\+?)\s+#?vamos$/.test(nameFolded)) return 15;
    if (/^(?:m\+|movistar\+?)\s+deportes$/.test(nameFolded)) return 20;
    if (/^(?:m\+|movistar\+?)\s+deportes\s+2$/.test(nameFolded)) return 25;
    if (/^dazn\s*1$/.test(nameFolded)) return 30;
    if (/^dazn\s*2$/.test(nameFolded)) return 32;
    if (/^dazn\s*3$/.test(nameFolded)) return 34;
    if (/^dazn\s*4$/.test(nameFolded)) return 36;
    if (/^tennis\s+channel$/.test(nameFolded)) return 45;
    if (/^sky\s+sports?\s+tennis$/.test(nameFolded)) return 47;
    if (/^(?:m\+|movistar\+?)\s+golf$/.test(nameFolded)) return 50;
    if (/\beventual\b/.test(nameFolded)) return 900;
    return 100;
  }
  if (category === "usa") {
    if (/^espn\s*1?$|^espn\s+1$/.test(nameFolded)) return 10;
    if (/^espn\s*2$/.test(nameFolded)) return 12;
    if (/^espn\s*3$/.test(nameFolded)) return 14;
    if (/^espn\s*4$/.test(nameFolded)) return 16;
    if (/^fox\s+sports?\s*1?$/.test(nameFolded)) return 20;
    if (/^fox\s+sports?\s*2$/.test(nameFolded)) return 22;
    if (/^nba\s+tv$/.test(nameFolded)) return 30;
    if (/^nba\s+espn$/.test(nameFolded)) return 32;
    if (/^direct\s+sport/.test(nameFolded)) return 45;
    if (/^sport\s+tv/.test(nameFolded)) return 60;
    return 100;
  }
  if (category === "tdt") {
    if (nameFolded === "la 1" || nameFolded === "la1") return 10;
    if (nameFolded === "teledeporte") return 15;
    if (nameFolded === "telecinco") return 20;
    if (nameFolded === "mega") return 30;
    if (nameFolded === "real madrid tv") return 40;
    if (nameFolded === "esport3" || nameFolded === "esport 3") return 50;
    if (nameFolded === "la otra") return 60;
    return 100;
  }
  return 100;
}

function resolveFootballSubcategory(nameFolded: string): ChannelSubcategory {
  if (/\b(?:laliga(?:tv)?|la\s*liga|hypermotion)\b/.test(nameFolded)) {
    return { key: "laliga", label: "LaLiga" };
  }
  if (/\b(?:liga\s+de\s+campeones|champions)\b/.test(nameFolded)) {
    return { key: "champions", label: "Champions" };
  }
  if (/^dazn\b/.test(nameFolded)) {
    return { key: "dazn", label: "DAZN" };
  }
  return { key: "other", label: "Otros" };
}

function resolveMultisportSubcategory(nameFolded: string): ChannelSubcategory {
  if (/^(?:m\+|movistar)/.test(nameFolded) && !/\bgolf\b/.test(nameFolded)) {
    return { key: "movistar", label: "Movistar" };
  }
  if (/^dazn\b/.test(nameFolded)) {
    return { key: "dazn", label: "DAZN" };
  }
  if (/\b(?:tennis|tenis|golf)\b/.test(nameFolded)) {
    return { key: "tennis-golf", label: "Tenis y Golf" };
  }
  return { key: "other", label: "Otros" };
}

function resolveUsaSubcategory(nameFolded: string): ChannelSubcategory {
  if (/\b(?:espn|fox\s+sports?|nfl|nba)\b/.test(nameFolded)) {
    return { key: "usa", label: "USA" };
  }
  if (/\b(?:direct\s+sport|bein\s+sports\s+xtra)\b/.test(nameFolded)) {
    return { key: "latam", label: "Latam" };
  }
  if (/\bsport\s+tv\b/.test(nameFolded)) {
    return { key: "portugal", label: "Portugal" };
  }
  return { key: "int", label: "Internacional" };
}

/**
 * Clasificación pura y determinista de presentación de un canal sin mutar el catálogo.
 * Soporta multi-categoría sin duplicados en "Todos" y subcategorías discretas por categoría.
 */
export function classifyChannel(channel: Channel): ChannelClassification {
  const nameFolded = foldAlphaNum(channel.name);
  const groupFolded = foldAlphaNum(channel.group);
  const broadcasterFolded = foldAlphaNum(channel.broadcaster);
  const sports = channel.sports ?? [];
  const aliasesFolded = (channel.aliases ?? []).map(foldAlphaNum).join(" ");
  const isPremium = hasPremiumSubscriptionBrand(nameFolded, broadcasterFolded);
  const secondary = detectSecondaryDial(channel.name);

  let category: ChannelCategory;
  const extraCategories = new Set<ChannelCategory>();

  const isEurosport = /^eurosport\b/.test(nameFolded) || groupFolded === "eurosport";
  const isUsaOrInt =
    /\b(?:espn|fox\s+sports?|direct\s+sport|sport\s+tv|bein\s+sports\s+xtra)\b/.test(nameFolded)
    || groupFolded === "usa"
    || (sports.includes("nfl") && /\b(?:espn|fox|nfl|cbs|nbc)\b/.test(nameFolded));
  const isDaznGeneric = /^dazn\s*[1-4]$/.test(nameFolded);
  const isForeignFootball =
    /^dazn\s*[1-4]\s+italia$/.test(nameFolded)
    || /^sky\s+sports?\s+laliga/.test(nameFolded)
    || /^bein\s+sports?\s+\d/.test(nameFolded);

  // 1. Motor (precede a DAZN/Fútbol para que DAZN F1 y DAZN MotoGP entren siempre en Motor)
  if (
    sports.includes("f1")
    || sports.includes("motogp")
    || /\b(?:f1|formula\s*1|motogp|moto\s*gp|rally\s*tv|isle\s+of\s+man)\b/.test(nameFolded)
    || groupFolded === "motor"
    || groupFolded === "formula 1"
    || groupFolded === "f1"
    || groupFolded === "motogp"
  ) {
    category = "motor";
  } else if (
    // 2. Baloncesto (NBA TV / NBA ESPN también aparecen en USA / Int.)
    sports.includes("nba")
    || /\b(?:baloncesto|basketball|nba|euroliga|euroleague|acb)\b/.test(nameFolded)
    || groupFolded === "baloncesto"
    || groupFolded === "basketball"
    || groupFolded === "nba"
  ) {
    category = "basketball";
    if (/\b(?:nba\s+tv|nba\s+espn|espn)\b/.test(nameFolded)) {
      extraCategories.add("usa");
    }
  } else if (
    // 3. TDT: lista positiva de canales TDT gratuitos y exclusión de marcas de suscripción
    !isPremium && TDT_ALLOWLIST.has(nameFolded)
  ) {
    category = "tdt";
  } else if (
    // 4. Eurosport dedicado (1, 2, 4K, 3)
    isEurosport
  ) {
    category = "eurosport";
  } else if (
    // 5. Fútbol (DAZN 1-4 viven también en Multideporte; señales extranjeras también en USA / Int.)
    sports.includes("football")
    || /\b(?:laliga|la\s*liga|hypermotion|liga\s+de\s+campeones|champions|copa\s+del\s+rey|supercopa|rfef|gol\s+tv)\b/.test(nameFolded)
    || isDaznGeneric
    || isForeignFootball
    || (/^bein\s+sports\b/.test(nameFolded) && !/\bxtra\b/.test(nameFolded))
    || groupFolded === "liga"
    || groupFolded === "laliga"
    || groupFolded === "liga de campeones"
    || groupFolded === "champions"
    || groupFolded === "futbol"
    || groupFolded === "football"
  ) {
    category = "football";
    if (isDaznGeneric) {
      extraCategories.add("multisport");
    }
    if (isForeignFootball) {
      extraCategories.add("usa");
    }
  } else if (
    // 6. USA / Internacional (ESPN, Fox Sports, Direct Sport, Sport TV, beIN Xtra Ñ...)
    isUsaOrInt
  ) {
    category = "usa";
  } else if (
    // 7. Multideporte (Movistar +, M+ #Vamos, M+ Deportes, Tenis, Golf, NFL local, Eventual)
    sports.includes("tennis")
    || sports.includes("nfl")
    || /^(?:movistar\s*\+|movistar\s+plus\+?)$/.test(nameFolded)
    || /\b(?:vamos|deportes|golf|tennis|tenis|nfl|eventual)\b/.test(nameFolded)
    || /\b(?:deportes|tenis|tennis|nfl|dazn)\b/.test(groupFolded)
    || (isPremium && /\b(?:deporte|sport|tenis|tennis|golf)\b/.test(aliasesFolded))
  ) {
    category = "multisport";
  } else {
    // 8. Otros (infantil, entretenimiento, desconocidos no TDT y no deportivos)
    category = "other";
  }

  const categories: ChannelCategory[] = [category];
  for (const extra of extraCategories) {
    if (extra !== category) categories.push(extra);
  }

  const subcategories: Partial<Record<ChannelCategory, ChannelSubcategory>> = {};
  if (categories.includes("football")) {
    subcategories.football = resolveFootballSubcategory(nameFolded);
  }
  if (categories.includes("multisport")) {
    subcategories.multisport = resolveMultisportSubcategory(nameFolded);
  }
  if (categories.includes("usa")) {
    subcategories.usa = resolveUsaSubcategory(nameFolded);
  }

  return {
    category,
    categories,
    subcategories,
    priorityRank: computePriorityRank(nameFolded, category, secondary),
    isSecondaryDial: secondary.isSecondary,
    familyKey: secondary.familyKey,
  };
}

export type ChannelRowItem = {
  channel: Channel;
  primary: Source;
  sources: Source[];
  classification: ChannelClassification;
  isFavorite: boolean;
  /** Número estable del canal (1-based) en el orden completo del catálogo; no cambia al filtrar ni buscar. */
  channelNumber: number;
};

export type ChannelListViewInput = {
  channels: readonly Channel[];
  sourcesForChannel: (channelId: string) => Source[];
  pickPrimarySource: (sources: readonly Source[]) => Source | undefined;
  favoriteChannelIds: ReadonlySet<string>;
  category: ChannelCategoryFilter;
  subcategory?: string;
  query: string;
  activeChannelId: string | null;
  expandedSecondary: boolean;
  legacySection?: "all" | Section;
  legacyGroup?: string;
};

export type ChannelListViewResult = {
  visibleRows: ChannelRowItem[];
  primaryRows: ChannelRowItem[];
  secondaryRows: ChannelRowItem[];
  hiddenSecondaryCount: number;
  isAutoExpanded: boolean;
  totalPlayableCount: number;
  favoriteCount: number;
  categoryCounts: Record<ChannelCategory, number>;
  subcategoryOptions: ChannelSubcategoryOption[];
};

const CATEGORY_ORDER_INDEX = new Map<ChannelCategory, number>(
  CHANNEL_CATEGORY_ORDER.map((cat, idx) => [cat, idx]),
);

const SUBCATEGORY_ORDER: Record<string, number> = {
  laliga: 1,
  champions: 2,
  dazn: 3,
  movistar: 1,
  "tennis-golf": 3,
  usa: 1,
  latam: 2,
  portugal: 3,
  int: 4,
  other: 9,
};

export function buildChannelListView(input: ChannelListViewInput): ChannelListViewResult {
  const categoryCounts: Record<ChannelCategory, number> = {
    football: 0,
    basketball: 0,
    motor: 0,
    eurosport: 0,
    multisport: 0,
    usa: 0,
    tdt: 0,
    other: 0,
  };

  let favoriteCount = 0;

  type IndexedRow = ChannelRowItem & { catalogIndex: number };
  const playable: IndexedRow[] = [];

  input.channels.forEach((channel, catalogIndex) => {
    const sources = input.sourcesForChannel(channel.id);
    const primary = input.pickPrimarySource(sources) ?? sources[0];
    if (!primary) return;
    const classification = classifyChannel(channel);
    const isFavorite = input.favoriteChannelIds.has(channel.id);
    for (const cat of classification.categories) {
      categoryCounts[cat] += 1;
    }
    if (isFavorite) favoriteCount += 1;
    playable.push({
      channel,
      primary,
      sources,
      classification,
      isFavorite,
      channelNumber: 0,
      catalogIndex,
    });
  });

  // Numeración estable: cada canal conserva su número del orden canónico completo
  // independientemente de la categoría, subcategoría, favoritos o búsqueda activa.
  const canonicalOrder = [...playable].sort((a, b) => {
    if (a.classification.isSecondaryDial !== b.classification.isSecondaryDial) {
      return a.classification.isSecondaryDial ? 1 : -1;
    }
    const catA = CATEGORY_ORDER_INDEX.get(a.classification.category) ?? 99;
    const catB = CATEGORY_ORDER_INDEX.get(b.classification.category) ?? 99;
    if (catA !== catB) return catA - catB;
    if (a.classification.priorityRank !== b.classification.priorityRank) {
      return a.classification.priorityRank - b.classification.priorityRank;
    }
    const orderA = typeof a.channel.order === "number" ? a.channel.order : Number.POSITIVE_INFINITY;
    const orderB = typeof b.channel.order === "number" ? b.channel.order : Number.POSITIVE_INFINITY;
    if (orderA !== orderB) return orderA - orderB;
    return a.catalogIndex - b.catalogIndex;
  });
  canonicalOrder.forEach((item, idx) => {
    item.channelNumber = idx + 1;
  });

  const effectiveCategory: ChannelCategoryFilter =
    input.category === "favorites" && favoriteCount === 0 ? "all" : input.category;

  let filtered = playable.filter((item) => matchesQuery(item.channel, input.query));

  if (effectiveCategory === "favorites") {
    filtered = filtered.filter((item) => item.isFavorite);
  } else if (effectiveCategory !== "all") {
    filtered = filtered.filter((item) => item.classification.categories.includes(effectiveCategory));
  } else if (input.legacySection && input.legacySection !== "all") {
    filtered = filtered.filter((item) => channelSection(item.channel) === input.legacySection);
  }

  if (effectiveCategory === "all" && input.legacyGroup && input.legacyGroup !== "Todos") {
    const targetGroup = normalize(input.legacyGroup);
    filtered = filtered.filter((item) => normalize(item.channel.group) === targetGroup);
  }

  // Subcategorías discretas disponibles dentro de la categoría activa
  const subcategoryOptions: ChannelSubcategoryOption[] = [];
  if (effectiveCategory !== "all" && effectiveCategory !== "favorites") {
    const subMap = new Map<string, ChannelSubcategoryOption>();
    for (const item of filtered) {
      const sub = item.classification.subcategories[effectiveCategory];
      if (!sub) continue;
      const existing = subMap.get(sub.key);
      if (existing) {
        existing.count += 1;
      } else {
        subMap.set(sub.key, { key: sub.key, label: sub.label, count: 1 });
      }
    }
    if (subMap.size >= 2) {
      subcategoryOptions.push(
        ...[...subMap.values()].sort(
          (a, b) => (SUBCATEGORY_ORDER[a.key] ?? 5) - (SUBCATEGORY_ORDER[b.key] ?? 5) || b.count - a.count,
        ),
      );
    }
  }

  const activeSubcategory = (input.subcategory ?? "").trim();
  if (
    activeSubcategory
    && effectiveCategory !== "all"
    && effectiveCategory !== "favorites"
    && subcategoryOptions.some((opt) => opt.key === activeSubcategory)
  ) {
    filtered = filtered.filter(
      (item) => item.classification.subcategories[effectiveCategory]?.key === activeSubcategory,
    );
  }

  filtered.sort((a, b) => {
    // 1. Principales antes que canales secundarios (Favoritos tiene su chip dedicado,
    // así no rompe la agrupación consecutiva por marca/familia en categorías normales).
    if (a.classification.isSecondaryDial !== b.classification.isSecondaryDial) {
      return a.classification.isSecondaryDial ? 1 : -1;
    }
    // 2. Orden de categoría primaria cuando están mezcladas ("all" o "favorites")
    if (effectiveCategory === "all" || effectiveCategory === "favorites") {
      const catA = CATEGORY_ORDER_INDEX.get(a.classification.category) ?? 99;
      const catB = CATEGORY_ORDER_INDEX.get(b.classification.category) ?? 99;
      if (catA !== catB) return catA - catB;
    }
    // 3. Prioridad por marca/familia explícita
    const rankA = effectiveCategory !== "all" && effectiveCategory !== "favorites" && a.classification.category !== effectiveCategory
      ? computePriorityRank(foldAlphaNum(a.channel.name), effectiveCategory, { isSecondary: a.classification.isSecondaryDial, familyKey: a.classification.familyKey, dialNumber: null })
      : a.classification.priorityRank;
    const rankB = effectiveCategory !== "all" && effectiveCategory !== "favorites" && b.classification.category !== effectiveCategory
      ? computePriorityRank(foldAlphaNum(b.channel.name), effectiveCategory, { isSecondary: b.classification.isSecondaryDial, familyKey: b.classification.familyKey, dialNumber: null })
      : b.classification.priorityRank;
    if (rankA !== rankB) {
      return rankA - rankB;
    }
    // 4. Orden manual explícito del catálogo (sin mutarlo)
    const orderA = typeof a.channel.order === "number" ? a.channel.order : Number.POSITIVE_INFINITY;
    const orderB = typeof b.channel.order === "number" ? b.channel.order : Number.POSITIVE_INFINITY;
    if (orderA !== orderB) return orderA - orderB;
    // 5. Desempate estable por posición original en el catálogo
    return a.catalogIndex - b.catalogIndex;
  });

  const primaryRows: ChannelRowItem[] = [];
  const secondaryRows: ChannelRowItem[] = [];
  for (const row of filtered) {
    // Los favoritos nunca quedan plegados como secundarios.
    if (row.classification.isSecondaryDial && !row.isFavorite) {
      secondaryRows.push(row);
    } else {
      primaryRows.push(row);
    }
  }

  const hasQuery = input.query.trim().length > 0;
  const activeIsSecondary = input.activeChannelId !== null
    && secondaryRows.some((row) => row.channel.id === input.activeChannelId);
  const isAutoExpanded = hasQuery || effectiveCategory === "favorites" || activeIsSecondary;
  const showSecondary = isAutoExpanded || input.expandedSecondary;

  const visibleRows = showSecondary ? [...primaryRows, ...secondaryRows] : primaryRows;
  const hiddenSecondaryCount = showSecondary ? 0 : secondaryRows.length;

  return {
    visibleRows,
    primaryRows,
    secondaryRows,
    hiddenSecondaryCount,
    isAutoExpanded,
    totalPlayableCount: playable.length,
    favoriteCount,
    categoryCounts,
    subcategoryOptions,
  };
}
