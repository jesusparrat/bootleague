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
  | "other-sports"
  | "tdt"
  | "other";

export type ChannelCategoryFilter = "all" | "favorites" | ChannelCategory;

export const CHANNEL_CATEGORY_ORDER: readonly ChannelCategory[] = [
  "football",
  "basketball",
  "motor",
  "other-sports",
  "tdt",
  "other",
];

export const CHANNEL_CATEGORY_LABELS: Record<ChannelCategory, string> = {
  football: "Fútbol",
  basketball: "Baloncesto",
  motor: "Motor",
  "other-sports": "Otros deportes",
  tdt: "TDT",
  other: "Otros",
};

/**
 * Whitelist positiva de canales TDT españoles reales en abierto (normalizados).
 * Derivada del inventario del catálogo familiar + cadenas TDT en abierto conocidas.
 * Nunca incluye marcas de suscripción (M+, Movistar+, DAZN, Eurosport, Sky, ESPN...).
 */
export const TDT_ALLOWLIST: ReadonlySet<string> = new Set([
  "la 1",
  "la 2",
  "teledeporte",
  "tdp",
  "antena 3",
  "cuatro",
  "telecinco",
  "lasexta",
  "la sexta",
  "mega",
  "neox",
  "nova",
  "atreseries",
  "fdf",
  "energy",
  "divinity",
  "be mad",
  "boing",
  "clan",
  "24h",
  "canal 24h",
  "paramount network",
  "dmax",
  "dkiss",
  "ten",
  "trece",
  "gol play",
  "real madrid tv",
  "esport3",
  "esport 3",
  "la otra",
  "telemadrid",
  "tv3",
  "canal sur",
  "etb 1",
  "etb 2",
  "tvg",
  "a punt",
  "aragon tv",
  "cmm",
  "tpa",
  "rtpa",
  "canal extremadura",
  "7rm",
  "ib3",
  "television canaria",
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
 * Tabla explícita de familias normalizadas para plegar diales secundarios.
 * Modo fail-open: ningún canal desconocido ni sufijo numérico genérico se pliega.
 * DAZN 1 y DAZN 2 son siempre principales; 4K por sí solo nunca marca secundario.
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
    if (/^(?:m\+|movistar\+?)\s+laliga(?:\s*tv)?\s+2$/.test(nameFolded)) return 15;
    if (/^dazn\s+laliga$/.test(nameFolded)) return 20;
    if (/^dazn\s+laliga\s+2$/.test(nameFolded)) return 25;
    if (/^(?:m\+|movistar\+?)\s+liga\s+de\s+campeones$/.test(nameFolded)) return 30;
    if (/^(?:m\+|movistar\+?)\s+liga\s+de\s+campeones\s+2$/.test(nameFolded)) return 35;
    if (/^(?:m\+|movistar\+?)\s+liga\s+de\s+campeones\s+3$/.test(nameFolded)) return 40;
    if (/^dazn\s*1$/.test(nameFolded)) return 45;
    if (/^dazn\s*2$/.test(nameFolded)) return 50;
    if (/^(?:laliga|la liga)\s+(?:tv\s+)?hypermotion$/.test(nameFolded)) return 55;
    if (/^dazn\s*3$/.test(nameFolded)) return 60;
    if (/^dazn\s*4$/.test(nameFolded)) return 65;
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
  if (category === "other-sports") {
    if (/^movistar\s*\+$|^movistar\s+plus\+?$/.test(nameFolded)) return 10;
    if (/^(?:m\+|movistar\+?)\s+#?vamos$/.test(nameFolded)) return 15;
    if (/^(?:m\+|movistar\+?)\s+deportes$/.test(nameFolded)) return 20;
    if (/^(?:m\+|movistar\+?)\s+deportes\s+2$/.test(nameFolded)) return 25;
    if (/^eurosport\s*1$/.test(nameFolded)) return 30;
    if (/^eurosport\s*2$/.test(nameFolded)) return 35;
    if (/^eurosport\s*4k$/.test(nameFolded)) return 40;
    if (/^tennis\s+channel$/.test(nameFolded)) return 45;
    if (/^(?:m\+|movistar\+?)\s+golf$/.test(nameFolded)) return 50;
    return 100;
  }
  if (category === "tdt") {
    if (nameFolded === "la 1") return 10;
    if (nameFolded === "teledeporte" || nameFolded === "tdp") return 15;
    if (nameFolded === "la 2") return 20;
    if (nameFolded === "telecinco") return 30;
    if (nameFolded === "mega") return 40;
    if (nameFolded === "real madrid tv") return 50;
    return 100;
  }
  return 100;
}

/**
 * Clasificación pura y determinista de presentación de un canal sin mutar el catálogo.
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
    // 2. Baloncesto
    sports.includes("nba")
    || /\b(?:baloncesto|basketball|nba|euroliga|euroleague|acb)\b/.test(nameFolded)
    || groupFolded === "baloncesto"
    || groupFolded === "basketball"
    || groupFolded === "nba"
  ) {
    category = "basketball";
  } else if (
    // 3. TDT: whitelist positiva estricta y exclusión explícita de marcas de suscripción
    !isPremium && TDT_ALLOWLIST.has(nameFolded)
  ) {
    category = "tdt";
  } else if (
    // 4. Fútbol
    sports.includes("football")
    || /\b(?:laliga|la\s*liga|hypermotion|liga\s+de\s+campeones|champions|copa\s+del\s+rey|supercopa|rfef|gol\s+tv)\b/.test(nameFolded)
    || /^dazn\s*[1-4](?:\s+italia)?$/.test(nameFolded)
    || (/^bein\s+sports\b/.test(nameFolded) && !/\bxtra\b/.test(nameFolded))
    || groupFolded === "liga"
    || groupFolded === "laliga"
    || groupFolded === "liga de campeones"
    || groupFolded === "champions"
    || groupFolded === "futbol"
    || groupFolded === "football"
  ) {
    category = "football";
  } else if (
    // 5. Otros deportes (incluye M+ #Vamos, M+ Golf, Movistar +, Eurosport, Tenis, NFL, ESPN, Fox Sports...)
    sports.includes("tennis")
    || sports.includes("nfl")
    || /^(?:movistar\s*\+|movistar\s+plus\+?)$/.test(nameFolded)
    || /\b(?:vamos|deportes|golf|eurosport|tennis|tenis|nfl|espn|fox\s+sports|sport\s+tv|direct\s+sport|bein\s+sports\s+xtra|eventual)\b/.test(nameFolded)
    || /\b(?:deportes|eurosport|tenis|tennis|nfl|usa|dazn)\b/.test(groupFolded)
    || (isPremium && /\b(?:deporte|sport|tenis|tennis|golf)\b/.test(aliasesFolded))
  ) {
    category = "other-sports";
  } else {
    // 6. Otros (infantil, entretenimiento, desconocidos no TDT y no deportivos)
    category = "other";
  }

  return {
    category,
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
};

export type ChannelListViewInput = {
  channels: readonly Channel[];
  sourcesForChannel: (channelId: string) => Source[];
  pickPrimarySource: (sources: readonly Source[]) => Source | undefined;
  favoriteChannelIds: ReadonlySet<string>;
  category: ChannelCategoryFilter;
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
};

const CATEGORY_ORDER_INDEX = new Map<ChannelCategory, number>(
  CHANNEL_CATEGORY_ORDER.map((cat, idx) => [cat, idx]),
);

export function buildChannelListView(input: ChannelListViewInput): ChannelListViewResult {
  const categoryCounts: Record<ChannelCategory, number> = {
    football: 0,
    basketball: 0,
    motor: 0,
    "other-sports": 0,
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
    categoryCounts[classification.category] += 1;
    if (isFavorite) favoriteCount += 1;
    playable.push({
      channel,
      primary,
      sources,
      classification,
      isFavorite,
      catalogIndex,
    });
  });

  const effectiveCategory: ChannelCategoryFilter =
    input.category === "favorites" && favoriteCount === 0 ? "all" : input.category;

  let filtered = playable.filter((item) => matchesQuery(item.channel, input.query));

  if (effectiveCategory === "favorites") {
    filtered = filtered.filter((item) => item.isFavorite);
  } else if (effectiveCategory !== "all") {
    filtered = filtered.filter((item) => item.classification.category === effectiveCategory);
  } else if (input.legacySection && input.legacySection !== "all") {
    filtered = filtered.filter((item) => channelSection(item.channel) === input.legacySection);
  }

  if (effectiveCategory === "all" && input.legacyGroup && input.legacyGroup !== "Todos") {
    const targetGroup = normalize(input.legacyGroup);
    filtered = filtered.filter((item) => normalize(item.channel.group) === targetGroup);
  }

  filtered.sort((a, b) => {
    // 1. Favoritos siempre arriba
    if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;
    // 2. Principales antes que diales secundarios
    if (a.classification.isSecondaryDial !== b.classification.isSecondaryDial) {
      return a.classification.isSecondaryDial ? 1 : -1;
    }
    // 3. Orden de categoría cuando están mezcladas ("all" o "favorites")
    if (effectiveCategory === "all" || effectiveCategory === "favorites") {
      const catA = CATEGORY_ORDER_INDEX.get(a.classification.category) ?? 99;
      const catB = CATEGORY_ORDER_INDEX.get(b.classification.category) ?? 99;
      if (catA !== catB) return catA - catB;
    }
    // 4. Prioridad principal explícita
    if (a.classification.priorityRank !== b.classification.priorityRank) {
      return a.classification.priorityRank - b.classification.priorityRank;
    }
    // 5. Orden manual explícito del catálogo (sin mutarlo)
    const orderA = typeof a.channel.order === "number" ? a.channel.order : Number.POSITIVE_INFINITY;
    const orderB = typeof b.channel.order === "number" ? b.channel.order : Number.POSITIVE_INFINITY;
    if (orderA !== orderB) return orderA - orderB;
    // 6. Desempate estable por posición original en el catálogo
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
  };
}
