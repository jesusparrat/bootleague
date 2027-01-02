package es.bootleague.tv.domain

import java.text.Normalizer
import java.util.Locale

enum class ChannelCategory(val key: String, val label: String) {
    Football("football", "Fútbol"),
    Basketball("basketball", "Baloncesto"),
    Motor("motor", "Motor"),
    Eurosport("eurosport", "Eurosport"),
    Multisport("multisport", "Multideporte"),
    Usa("usa", "USA / Int."),
    Tdt("tdt", "TDT"),
    Other("other", "Otros"),
}

sealed interface ChannelCategoryFilter {
    val key: String
    val label: String

    data object All : ChannelCategoryFilter {
        override val key: String = "all"
        override val label: String = "Todos"
    }

    data object Favorites : ChannelCategoryFilter {
        override val key: String = "favorites"
        override val label: String = "Favoritos"
    }

    data class Category(val category: ChannelCategory) : ChannelCategoryFilter {
        override val key: String = category.key
        override val label: String = category.label
    }
}

data class ChannelCategoryChip(
    val filter: ChannelCategoryFilter,
    val label: String,
    val count: Int,
)

data class ChannelSubcategory(
    val key: String,
    val label: String,
)

data class ChannelSubcategoryOption(
    val key: String,
    val label: String,
    val count: Int,
)

data class SecondaryDialRule(
    val familyKey: String,
    val pattern: Regex,
    val minSecondaryNumber: Int,
)

data class SecondaryDialMatch(
    val isSecondary: Boolean,
    val familyKey: String?,
    val dialNumber: Int?,
)

data class ChannelClassification(
    val category: ChannelCategory,
    val categories: List<ChannelCategory>,
    val subcategories: Map<ChannelCategory, ChannelSubcategory>,
    val priorityRank: Int,
    val isSecondaryDial: Boolean,
    val familyKey: String?,
)

data class ChannelTaxonomyRow(
    val channel: Channel,
    val primary: Source,
    val sources: List<Source>,
    val classification: ChannelClassification,
    val isFavorite: Boolean,
)

data class ChannelListViewResult(
    val visibleRows: List<ChannelTaxonomyRow>,
    val primaryRows: List<ChannelTaxonomyRow>,
    val secondaryRows: List<ChannelTaxonomyRow>,
    val hiddenSecondaryCount: Int,
    val isAutoExpanded: Boolean,
    val totalPlayableCount: Int,
    val favoriteCount: Int,
    val categoryCounts: Map<ChannelCategory, Int>,
    val categoryChips: List<ChannelCategoryChip>,
    val subcategoryOptions: List<ChannelSubcategoryOption>,
    val effectiveCategory: ChannelCategoryFilter,
    val effectiveSubcategory: String,
)

/**
 * Clasificación, ordenación consecutiva por marca/familia y plegado fail-open de canales
 * con paridad 1:1 respecto a apps/web/src/channel-taxonomy.ts y render-channels.ts.
 */
object ChannelTaxonomy {
    const val MIN_OTHER_CATEGORY_CHIP_COUNT = 3

    val CHANNEL_CATEGORY_ORDER: List<ChannelCategory> = ChannelCategory.entries

    /**
     * Lista positiva de canales TDT gratuitos en abierto y sus variantes de escritura.
     * Excluye canales de suscripción de pago.
     */
    val TDT_ALLOWLIST: Set<String> = linkedSetOf(
        "la 1",
        "la1",
        "teledeporte",
        "telecinco",
        "mega",
        "real madrid tv",
        "esport3",
        "esport 3",
        "la otra",
    )

    /**
     * Tabla explícita de familias normalizadas para plegar canales secundarios (modo fail-open).
     * 4K por sí solo nunca marca un canal como secundario.
     */
    val SECONDARY_DIAL_RULES: List<SecondaryDialRule> = listOf(
        SecondaryDialRule(
            familyKey = "multicanal",
            pattern = Regex("^multicanal\\s+(\\d+)$"),
            minSecondaryNumber = 3,
        ),
        SecondaryDialRule(
            familyKey = "laliga-hypermotion",
            pattern = Regex("^(?:laliga|la liga)\\s+(?:tv\\s+)?hypermotion\\s+(?:m\\s*)?(\\d+)$"),
            minSecondaryNumber = 2,
        ),
        SecondaryDialRule(
            familyKey = "m-laliga",
            pattern = Regex("^(?:m\\+|movistar\\+?)\\s+laliga(?:\\s*tv)?\\s+(\\d+)$"),
            minSecondaryNumber = 3,
        ),
        SecondaryDialRule(
            familyKey = "dazn-laliga",
            pattern = Regex("^dazn\\s+laliga\\s+(\\d+)$"),
            minSecondaryNumber = 3,
        ),
        SecondaryDialRule(
            familyKey = "m-champions",
            pattern = Regex("^(?:m\\+|movistar\\+?)\\s+liga\\s+de\\s+campeones\\s+(\\d+)$"),
            minSecondaryNumber = 4,
        ),
        SecondaryDialRule(
            familyKey = "m-deportes",
            pattern = Regex("^(?:m\\+|movistar\\+?)\\s+deportes\\s+(\\d+)$"),
            minSecondaryNumber = 3,
        ),
        SecondaryDialRule(
            familyKey = "m-vamos",
            pattern = Regex("^(?:m\\+|movistar\\+?)\\s+#?vamos\\s+(\\d+)$"),
            minSecondaryNumber = 2,
        ),
        SecondaryDialRule(
            familyKey = "m-golf",
            pattern = Regex("^(?:m\\+|movistar\\+?)\\s+golf\\s+(\\d+)$"),
            minSecondaryNumber = 2,
        ),
        SecondaryDialRule(
            familyKey = "baloncesto-multidial",
            pattern = Regex("^(?:dazn|m\\+|movistar\\+?)\\s+baloncesto\\s+(\\d+)$"),
            minSecondaryNumber = 3,
        ),
        SecondaryDialRule(
            familyKey = "eurosport-multidial",
            pattern = Regex("^eurosport\\s+(\\d+)$"),
            minSecondaryNumber = 3,
        ),
    )

    private val COMBINING_MARKS_REGEX = Regex("\\p{M}+")
    private val WHITESPACE_REGEX = Regex("\\s+")
    private val NON_ALPHANUM_PLUS_HASH_REGEX = Regex("[^a-z0-9+#]+")
    private val PREMIUM_BRAND_REGEX = Regex(
        "(?:^|\\s)(?:m\\+|movistar|dazn|eurosport|sky\\s*sport|espn|fox\\s*sport|bein|sport\\s*tv|direct\\s*sport|tennis\\s*channel)(?:\\s|$|\\+)",
    )

    private val RE_EUROSPORT = Regex("^eurosport\\b")
    private val RE_USA_OR_INT = Regex("\\b(?:espn|fox\\s+sports?|direct\\s+sport|sport\\s+tv|bein\\s+sports\\s+xtra)\\b")
    private val RE_USA_NFL = Regex("\\b(?:espn|fox|nfl|cbs|nbc)\\b")
    private val RE_DAZN_GENERIC = Regex("^dazn\\s*[1-4]$")
    private val RE_DAZN_ITALIA = Regex("^dazn\\s*[1-4]\\s+italia$")
    private val RE_SKY_LALIGA = Regex("^sky\\s+sports?\\s+laliga")
    private val RE_BEIN_NUMBERED = Regex("^bein\\s+sports?\\s+\\d")
    private val RE_BEIN_PREFIX = Regex("^bein\\s+sports\\b")
    private val RE_XTRA = Regex("\\bxtra\\b")
    private val RE_MOTOR_NAME = Regex("\\b(?:f1|formula\\s*1|motogp|moto\\s*gp|rally\\s*tv|isle\\s+of\\s+man)\\b")
    private val RE_BASKETBALL_NAME = Regex("\\b(?:baloncesto|basketball|nba|euroliga|euroleague|acb)\\b")
    private val RE_BASKETBALL_USA = Regex("\\b(?:nba\\s+tv|nba\\s+espn|espn)\\b")
    private val RE_FOOTBALL_NAME = Regex(
        "\\b(?:laliga|la\\s*liga|hypermotion|liga\\s+de\\s+campeones|champions|copa\\s+del\\s+rey|supercopa|rfef|gol\\s+tv)\\b",
    )
    private val RE_MOVISTAR_PLUS_ONLY = Regex("^(?:movistar\\s*\\+|movistar\\s+plus\\+?)$")
    private val RE_MULTISPORT_NAME = Regex("\\b(?:vamos|deportes|golf|tennis|tenis|nfl|eventual)\\b")
    private val RE_MULTISPORT_GROUP = Regex("\\b(?:deportes|tenis|tennis|nfl|dazn)\\b")
    private val RE_MULTISPORT_ALIASES = Regex("\\b(?:deporte|sport|tenis|tennis|golf)\\b")

    private val RE_SUB_FOOTBALL_LALIGA = Regex("\\b(?:laliga(?:tv)?|la\\s*liga|hypermotion)\\b")
    private val RE_SUB_FOOTBALL_CHAMPIONS = Regex("\\b(?:liga\\s+de\\s+campeones|champions)\\b")
    private val RE_SUB_DAZN_PREFIX = Regex("^dazn\\b")
    private val RE_SUB_MOVISTAR_PREFIX = Regex("^(?:m\\+|movistar)")
    private val RE_SUB_GOLF = Regex("\\bgolf\\b")
    private val RE_SUB_TENNIS_GOLF = Regex("\\b(?:tennis|tenis|golf)\\b")
    private val RE_SUB_USA = Regex("\\b(?:espn|fox\\s+sports?|nfl|nba)\\b")
    private val RE_SUB_LATAM = Regex("\\b(?:direct\\s+sport|bein\\s+sports\\s+xtra)\\b")
    private val RE_SUB_PORTUGAL = Regex("\\bsport\\s+tv\\b")

    // Priority rank regexes
    private val RE_RANK_M_LALIGA = Regex("^(?:m\\+|movistar\\+?)\\s+laliga(?:\\s*tv)?$")
    private val RE_RANK_M_LALIGA_2 = Regex("^(?:m\\+|movistar\\+?)\\s+laliga(?:\\s*tv)?\\s+2$")
    private val RE_RANK_DAZN_LALIGA = Regex("^dazn\\s+laliga$")
    private val RE_RANK_DAZN_LALIGA_2 = Regex("^dazn\\s+laliga\\s+2$")
    private val RE_RANK_HYPERMOTION = Regex("^(?:laliga|la liga)\\s+(?:tv\\s+)?hypermotion$")
    private val RE_RANK_M_CHAMPIONS = Regex("^(?:m\\+|movistar\\+?)\\s+liga\\s+de\\s+campeones$")
    private val RE_RANK_M_CHAMPIONS_2 = Regex("^(?:m\\+|movistar\\+?)\\s+liga\\s+de\\s+campeones\\s+2$")
    private val RE_RANK_M_CHAMPIONS_3 = Regex("^(?:m\\+|movistar\\+?)\\s+liga\\s+de\\s+campeones\\s+3$")
    private val RE_RANK_DAZN_1 = Regex("^dazn\\s*1$")
    private val RE_RANK_DAZN_2 = Regex("^dazn\\s*2$")
    private val RE_RANK_DAZN_3 = Regex("^dazn\\s*3$")
    private val RE_RANK_DAZN_4 = Regex("^dazn\\s*4$")
    private val RE_RANK_BEIN_ANY = Regex("^bein\\s+sports?")

    private val RE_RANK_M_BASKET = Regex("^(?:m\\+|movistar\\+?)\\s+baloncesto$")
    private val RE_RANK_M_BASKET_2 = Regex("^(?:m\\+|movistar\\+?)\\s+baloncesto\\s+2$")
    private val RE_RANK_DAZN_BASKET = Regex("^dazn\\s+baloncesto$")
    private val RE_RANK_DAZN_BASKET_2 = Regex("^dazn\\s+baloncesto\\s+2$")
    private val RE_RANK_NBA_TV = Regex("^nba\\s+tv$")
    private val RE_RANK_NBA_ESPN = Regex("^nba\\s+espn$")

    private val RE_RANK_DAZN_F1 = Regex("^dazn\\s+(?:f1|formula\\s*1)(?:\\b|$)")
    private val RE_RANK_DAZN_MOTOGP = Regex("^dazn\\s+moto\\s*gp(?:\\b|$)")
    private val RE_RANK_SKY_MOTOGP = Regex("^sky\\s+sport\\s+moto\\s*gp(?:\\b|$)")
    private val RE_RANK_RALLY_TV = Regex("^rally\\s+tv$")

    private val RE_RANK_EUROSPORT_1 = Regex("^eurosport\\s*1$")
    private val RE_RANK_EUROSPORT_2 = Regex("^eurosport\\s*2$")
    private val RE_RANK_EUROSPORT_4K = Regex("^eurosport\\s*4k$")

    private val RE_RANK_M_VAMOS = Regex("^(?:m\\+|movistar\\+?)\\s+#?vamos$")
    private val RE_RANK_M_DEPORTES = Regex("^(?:m\\+|movistar\\+?)\\s+deportes$")
    private val RE_RANK_M_DEPORTES_2 = Regex("^(?:m\\+|movistar\\+?)\\s+deportes\\s+2$")
    private val RE_RANK_TENNIS_CHANNEL = Regex("^tennis\\s+channel$")
    private val RE_RANK_SKY_TENNIS = Regex("^sky\\s+sports?\\s+tennis$")
    private val RE_RANK_M_GOLF = Regex("^(?:m\\+|movistar\\+?)\\s+golf$")
    private val RE_RANK_EVENTUAL = Regex("\\beventual\\b")

    private val RE_RANK_ESPN_1 = Regex("^espn\\s*1?$|^espn\\s+1$")
    private val RE_RANK_ESPN_2 = Regex("^espn\\s*2$")
    private val RE_RANK_ESPN_3 = Regex("^espn\\s*3$")
    private val RE_RANK_ESPN_4 = Regex("^espn\\s*4$")
    private val RE_RANK_FOX_1 = Regex("^fox\\s+sports?\\s*1?$")
    private val RE_RANK_FOX_2 = Regex("^fox\\s+sports?\\s*2$")
    private val RE_RANK_DIRECT_SPORT = Regex("^direct\\s+sport")
    private val RE_RANK_SPORT_TV = Regex("^sport\\s+tv")

    private val CATEGORY_ORDER_INDEX: Map<ChannelCategory, Int> =
        CHANNEL_CATEGORY_ORDER.withIndex().associate { (idx, cat) -> cat to idx }

    private val SUBCATEGORY_ORDER: Map<String, Int> = mapOf(
        "laliga" to 1,
        "champions" to 2,
        "dazn" to 3,
        "movistar" to 1,
        "tennis-golf" to 3,
        "usa" to 1,
        "latam" to 2,
        "portugal" to 3,
        "int" to 4,
        "other" to 9,
    )

    fun secondaryToggleLabel(expanded: Boolean, hiddenCount: Int): String {
        if (expanded) return "Mostrar menos canales"
        return if (hiddenCount == 1) {
            "Mostrar 1 canal más"
        } else {
            "Mostrar $hiddenCount canales más"
        }
    }

    fun detectSecondaryDial(channelName: String): SecondaryDialMatch {
        val folded = foldAlphaNum(channelName)
        for (rule in SECONDARY_DIAL_RULES) {
            val match = rule.pattern.find(folded) ?: continue
            val dialNumber = match.groupValues.getOrNull(1)?.toIntOrNull()
            if (dialNumber != null && dialNumber >= rule.minSecondaryNumber) {
                return SecondaryDialMatch(
                    isSecondary = true,
                    familyKey = rule.familyKey,
                    dialNumber = dialNumber,
                )
            }
            return SecondaryDialMatch(
                isSecondary = false,
                familyKey = rule.familyKey,
                dialNumber = dialNumber,
            )
        }
        return SecondaryDialMatch(isSecondary = false, familyKey = null, dialNumber = null)
    }

    fun classifyChannel(channel: Channel): ChannelClassification {
        val nameFolded = foldAlphaNum(channel.name)
        val groupFolded = foldAlphaNum(channel.group)
        val broadcasterFolded = foldAlphaNum(channel.broadcaster)
        val sports = channel.sports.map { it.trim().lowercase(Locale.ROOT) }
        val aliasesFolded = channel.aliases.joinToString(" ") { foldAlphaNum(it) }
        val isPremium = hasPremiumSubscriptionBrand(nameFolded, broadcasterFolded)
        val secondary = detectSecondaryDial(channel.name)

        val extraCategories = linkedSetOf<ChannelCategory>()

        val isEurosport = RE_EUROSPORT.containsMatchIn(nameFolded) || groupFolded == "eurosport"
        val isUsaOrInt = RE_USA_OR_INT.containsMatchIn(nameFolded) ||
            groupFolded == "usa" ||
            (sports.contains("nfl") && RE_USA_NFL.containsMatchIn(nameFolded))
        val isDaznGeneric = RE_DAZN_GENERIC.containsMatchIn(nameFolded)
        val isForeignFootball = RE_DAZN_ITALIA.containsMatchIn(nameFolded) ||
            RE_SKY_LALIGA.containsMatchIn(nameFolded) ||
            RE_BEIN_NUMBERED.containsMatchIn(nameFolded)

        val category: ChannelCategory = when {
            // 1. Motor (precede a DAZN/Fútbol para que DAZN F1 y DAZN MotoGP entren en Motor)
            sports.contains("f1") ||
                sports.contains("motogp") ||
                RE_MOTOR_NAME.containsMatchIn(nameFolded) ||
                groupFolded == "motor" ||
                groupFolded == "formula 1" ||
                groupFolded == "f1" ||
                groupFolded == "motogp" -> ChannelCategory.Motor

            // 2. Baloncesto (NBA TV / NBA ESPN también aparecen en USA / Int.)
            sports.contains("nba") ||
                RE_BASKETBALL_NAME.containsMatchIn(nameFolded) ||
                groupFolded == "baloncesto" ||
                groupFolded == "basketball" ||
                groupFolded == "nba" -> {
                if (RE_BASKETBALL_USA.containsMatchIn(nameFolded)) {
                    extraCategories.add(ChannelCategory.Usa)
                }
                ChannelCategory.Basketball
            }

            // 3. TDT: lista positiva de canales TDT gratuitos sin marcas premium
            !isPremium && TDT_ALLOWLIST.contains(nameFolded) -> ChannelCategory.Tdt

            // 4. Eurosport dedicado (1, 2, 4K, 3)
            isEurosport -> ChannelCategory.Eurosport

            // 5. Fútbol (DAZN 1-4 viven también en Multideporte; señales extranjeras en USA / Int.)
            sports.contains("football") ||
                RE_FOOTBALL_NAME.containsMatchIn(nameFolded) ||
                isDaznGeneric ||
                isForeignFootball ||
                (RE_BEIN_PREFIX.containsMatchIn(nameFolded) && !RE_XTRA.containsMatchIn(nameFolded)) ||
                groupFolded == "liga" ||
                groupFolded == "laliga" ||
                groupFolded == "liga de campeones" ||
                groupFolded == "champions" ||
                groupFolded == "futbol" ||
                groupFolded == "football" -> {
                if (isDaznGeneric) {
                    extraCategories.add(ChannelCategory.Multisport)
                }
                if (isForeignFootball) {
                    extraCategories.add(ChannelCategory.Usa)
                }
                ChannelCategory.Football
            }

            // 6. USA / Internacional
            isUsaOrInt -> ChannelCategory.Usa

            // 7. Multideporte (Movistar +, M+ #Vamos, M+ Deportes, Tenis, Golf, NFL local, Eventual)
            sports.contains("tennis") ||
                sports.contains("nfl") ||
                RE_MOVISTAR_PLUS_ONLY.containsMatchIn(nameFolded) ||
                RE_MULTISPORT_NAME.containsMatchIn(nameFolded) ||
                RE_MULTISPORT_GROUP.containsMatchIn(groupFolded) ||
                (isPremium && RE_MULTISPORT_ALIASES.containsMatchIn(aliasesFolded)) -> ChannelCategory.Multisport

            // 8. Otros
            else -> ChannelCategory.Other
        }

        val categories = buildList {
            add(category)
            for (extra in extraCategories) {
                if (extra != category) add(extra)
            }
        }

        val subcategories = buildMap {
            if (categories.contains(ChannelCategory.Football)) {
                put(ChannelCategory.Football, resolveFootballSubcategory(nameFolded))
            }
            if (categories.contains(ChannelCategory.Multisport)) {
                put(ChannelCategory.Multisport, resolveMultisportSubcategory(nameFolded))
            }
            if (categories.contains(ChannelCategory.Usa)) {
                put(ChannelCategory.Usa, resolveUsaSubcategory(nameFolded))
            }
        }

        return ChannelClassification(
            category = category,
            categories = categories,
            subcategories = subcategories,
            priorityRank = computePriorityRank(nameFolded, category, secondary),
            isSecondaryDial = secondary.isSecondary,
            familyKey = secondary.familyKey,
        )
    }

    fun buildChannelListView(
        channels: List<Channel>,
        sourcesForChannel: (String) -> List<Source>,
        favoriteChannelIds: Set<String> = emptySet(),
        category: ChannelCategoryFilter = ChannelCategoryFilter.All,
        subcategory: String = "",
        query: String = "",
        activeChannelId: String? = null,
        expandedSecondary: Boolean = false,
    ): ChannelListViewResult {
        val categoryCounts = ChannelCategory.entries.associateWith { 0 }.toMutableMap()
        var favoriteCount = 0

        val playable = mutableListOf<IndexedRow>()
        channels.forEachIndexed { catalogIndex, channel ->
            val sources = sourcesForChannel(channel.id)
            val primary = sources.firstOrNull() ?: return@forEachIndexed
            val classification = classifyChannel(channel)
            val isFavorite = favoriteChannelIds.contains(channel.id)
            for (cat in classification.categories) {
                categoryCounts[cat] = categoryCounts.getValue(cat) + 1
            }
            if (isFavorite) favoriteCount += 1
            playable.add(
                IndexedRow(
                    row = ChannelTaxonomyRow(
                        channel = channel,
                        primary = primary,
                        sources = sources,
                        classification = classification,
                        isFavorite = isFavorite,
                    ),
                    catalogIndex = catalogIndex,
                ),
            )
        }

        val hideResidualOther = categoryCounts.getValue(ChannelCategory.Other) < MIN_OTHER_CATEGORY_CHIP_COUNT
        val effectiveCategory: ChannelCategoryFilter = when {
            category == ChannelCategoryFilter.Favorites && favoriteCount == 0 -> ChannelCategoryFilter.All
            category == ChannelCategoryFilter.Category(ChannelCategory.Other) && hideResidualOther ->
                ChannelCategoryFilter.All
            category is ChannelCategoryFilter.Category && categoryCounts.getValue(category.category) == 0 ->
                ChannelCategoryFilter.All
            else -> category
        }

        val categoryChips = buildList {
            add(ChannelCategoryChip(ChannelCategoryFilter.All, ChannelCategoryFilter.All.label, playable.size))
            if (favoriteCount > 0) {
                add(ChannelCategoryChip(ChannelCategoryFilter.Favorites, ChannelCategoryFilter.Favorites.label, favoriteCount))
            }
            for (cat in CHANNEL_CATEGORY_ORDER) {
                val count = categoryCounts.getValue(cat)
                if (cat == ChannelCategory.Other && count < MIN_OTHER_CATEGORY_CHIP_COUNT) continue
                if (count > 0) {
                    add(ChannelCategoryChip(ChannelCategoryFilter.Category(cat), cat.label, count))
                }
            }
        }

        var filtered = playable.filter { matchesQuery(it.row.channel, query) }
        filtered = when (effectiveCategory) {
            ChannelCategoryFilter.All -> filtered
            ChannelCategoryFilter.Favorites -> filtered.filter { it.row.isFavorite }
            is ChannelCategoryFilter.Category ->
                filtered.filter { it.row.classification.categories.contains(effectiveCategory.category) }
        }

        val subcategoryOptions: List<ChannelSubcategoryOption> = if (effectiveCategory is ChannelCategoryFilter.Category) {
            val subMap = linkedMapOf<String, ChannelSubcategoryOption>()
            for (item in filtered) {
                val sub = item.row.classification.subcategories[effectiveCategory.category] ?: continue
                val existing = subMap[sub.key]
                if (existing != null) {
                    subMap[sub.key] = existing.copy(count = existing.count + 1)
                } else {
                    subMap[sub.key] = ChannelSubcategoryOption(key = sub.key, label = sub.label, count = 1)
                }
            }
            if (subMap.size >= 2) {
                subMap.values.sortedWith(
                    compareBy<ChannelSubcategoryOption> { SUBCATEGORY_ORDER[it.key] ?: 5 }
                        .thenByDescending { it.count },
                )
            } else {
                emptyList()
            }
        } else {
            emptyList()
        }

        val trimmedSub = subcategory.trim()
        val effectiveSubcategory = if (
            trimmedSub.isNotEmpty() &&
            effectiveCategory is ChannelCategoryFilter.Category &&
            subcategoryOptions.any { it.key == trimmedSub }
        ) {
            trimmedSub
        } else {
            ""
        }

        if (effectiveSubcategory.isNotEmpty() && effectiveCategory is ChannelCategoryFilter.Category) {
            filtered = filtered.filter {
                it.row.classification.subcategories[effectiveCategory.category]?.key == effectiveSubcategory
            }
        }

        val sorted = filtered.sortedWith { a, b ->
            // 1. Principales antes que canales secundarios (Favoritos vive en su chip dedicado
            // para no romper la agrupación consecutiva por marca/familia en categorías normales).
            if (a.row.classification.isSecondaryDial != b.row.classification.isSecondaryDial) {
                return@sortedWith if (a.row.classification.isSecondaryDial) 1 else -1
            }

            // 2. Orden de categoría primaria cuando están mezcladas ("all" o "favorites")
            if (effectiveCategory == ChannelCategoryFilter.All || effectiveCategory == ChannelCategoryFilter.Favorites) {
                val catA = CATEGORY_ORDER_INDEX[a.row.classification.category] ?: 99
                val catB = CATEGORY_ORDER_INDEX[b.row.classification.category] ?: 99
                if (catA != catB) return@sortedWith catA.compareTo(catB)
            }

            // 3. Prioridad por marca/familia explícita (recalculada si está en categoría secundaria)
            val rankA = effectivePriorityRank(a.row, effectiveCategory)
            val rankB = effectivePriorityRank(b.row, effectiveCategory)
            if (rankA != rankB) return@sortedWith rankA.compareTo(rankB)

            // 4. Orden manual explícito del catálogo (sin mutarlo)
            val orderA = a.row.channel.order ?: Long.MAX_VALUE
            val orderB = b.row.channel.order ?: Long.MAX_VALUE
            if (orderA != orderB) return@sortedWith orderA.compareTo(orderB)

            // 5. Desempate estable por posición original en el catálogo
            a.catalogIndex.compareTo(b.catalogIndex)
        }

        val primaryRows = mutableListOf<ChannelTaxonomyRow>()
        val secondaryRows = mutableListOf<ChannelTaxonomyRow>()
        for (entry in sorted) {
            // Los favoritos nunca quedan plegados como secundarios.
            if (entry.row.classification.isSecondaryDial && !entry.row.isFavorite) {
                secondaryRows.add(entry.row)
            } else {
                primaryRows.add(entry.row)
            }
        }

        val hasQuery = query.trim().isNotEmpty()
        val activeIsSecondary = activeChannelId != null &&
            secondaryRows.any { it.channel.id == activeChannelId }
        val isAutoExpanded = hasQuery ||
            effectiveCategory == ChannelCategoryFilter.Favorites ||
            activeIsSecondary
        val showSecondary = isAutoExpanded || expandedSecondary

        val visibleRows = if (showSecondary) primaryRows + secondaryRows else primaryRows
        val hiddenSecondaryCount = if (showSecondary) 0 else secondaryRows.size

        return ChannelListViewResult(
            visibleRows = visibleRows,
            primaryRows = primaryRows,
            secondaryRows = secondaryRows,
            hiddenSecondaryCount = hiddenSecondaryCount,
            isAutoExpanded = isAutoExpanded,
            totalPlayableCount = playable.size,
            favoriteCount = favoriteCount,
            categoryCounts = categoryCounts.toMap(),
            categoryChips = categoryChips,
            subcategoryOptions = subcategoryOptions,
            effectiveCategory = effectiveCategory,
            effectiveSubcategory = effectiveSubcategory,
        )
    }

    private fun effectivePriorityRank(
        row: ChannelTaxonomyRow,
        effectiveCategory: ChannelCategoryFilter,
    ): Int {
        if (effectiveCategory is ChannelCategoryFilter.Category &&
            row.classification.category != effectiveCategory.category
        ) {
            return computePriorityRank(
                nameFolded = foldAlphaNum(row.channel.name),
                category = effectiveCategory.category,
                secondary = SecondaryDialMatch(
                    isSecondary = row.classification.isSecondaryDial,
                    familyKey = row.classification.familyKey,
                    dialNumber = null,
                ),
            )
        }
        return row.classification.priorityRank
    }

    private fun computePriorityRank(
        nameFolded: String,
        category: ChannelCategory,
        secondary: SecondaryDialMatch,
    ): Int {
        if (secondary.isSecondary) {
            return 500 + (secondary.dialNumber ?: 99)
        }
        return when (category) {
            ChannelCategory.Football -> when {
                RE_RANK_M_LALIGA.containsMatchIn(nameFolded) -> 10
                RE_RANK_M_LALIGA_2.containsMatchIn(nameFolded) -> 12
                RE_RANK_DAZN_LALIGA.containsMatchIn(nameFolded) -> 20
                RE_RANK_DAZN_LALIGA_2.containsMatchIn(nameFolded) -> 22
                RE_RANK_HYPERMOTION.containsMatchIn(nameFolded) -> 26
                RE_RANK_M_CHAMPIONS.containsMatchIn(nameFolded) -> 30
                RE_RANK_M_CHAMPIONS_2.containsMatchIn(nameFolded) -> 32
                RE_RANK_M_CHAMPIONS_3.containsMatchIn(nameFolded) -> 34
                RE_RANK_DAZN_1.containsMatchIn(nameFolded) -> 45
                RE_RANK_DAZN_2.containsMatchIn(nameFolded) -> 47
                RE_RANK_DAZN_3.containsMatchIn(nameFolded) -> 49
                RE_RANK_DAZN_4.containsMatchIn(nameFolded) -> 51
                RE_DAZN_ITALIA.containsMatchIn(nameFolded) -> 70
                RE_SKY_LALIGA.containsMatchIn(nameFolded) -> 75
                RE_RANK_BEIN_ANY.containsMatchIn(nameFolded) -> 80
                else -> 100
            }

            ChannelCategory.Basketball -> when {
                RE_RANK_M_BASKET.containsMatchIn(nameFolded) -> 10
                RE_RANK_M_BASKET_2.containsMatchIn(nameFolded) -> 15
                RE_RANK_DAZN_BASKET.containsMatchIn(nameFolded) -> 20
                RE_RANK_DAZN_BASKET_2.containsMatchIn(nameFolded) -> 25
                RE_RANK_NBA_TV.containsMatchIn(nameFolded) -> 30
                RE_RANK_NBA_ESPN.containsMatchIn(nameFolded) -> 35
                else -> 100
            }

            ChannelCategory.Motor -> when {
                RE_RANK_DAZN_F1.containsMatchIn(nameFolded) -> 10
                RE_RANK_DAZN_MOTOGP.containsMatchIn(nameFolded) -> 20
                RE_RANK_SKY_MOTOGP.containsMatchIn(nameFolded) -> 30
                RE_RANK_RALLY_TV.containsMatchIn(nameFolded) -> 40
                else -> 100
            }

            ChannelCategory.Eurosport -> when {
                RE_RANK_EUROSPORT_1.containsMatchIn(nameFolded) -> 10
                RE_RANK_EUROSPORT_2.containsMatchIn(nameFolded) -> 20
                RE_RANK_EUROSPORT_4K.containsMatchIn(nameFolded) -> 30
                else -> 100
            }

            ChannelCategory.Multisport -> when {
                RE_MOVISTAR_PLUS_ONLY.containsMatchIn(nameFolded) -> 10
                RE_RANK_M_VAMOS.containsMatchIn(nameFolded) -> 15
                RE_RANK_M_DEPORTES.containsMatchIn(nameFolded) -> 20
                RE_RANK_M_DEPORTES_2.containsMatchIn(nameFolded) -> 25
                RE_RANK_DAZN_1.containsMatchIn(nameFolded) -> 30
                RE_RANK_DAZN_2.containsMatchIn(nameFolded) -> 32
                RE_RANK_DAZN_3.containsMatchIn(nameFolded) -> 34
                RE_RANK_DAZN_4.containsMatchIn(nameFolded) -> 36
                RE_RANK_TENNIS_CHANNEL.containsMatchIn(nameFolded) -> 45
                RE_RANK_SKY_TENNIS.containsMatchIn(nameFolded) -> 47
                RE_RANK_M_GOLF.containsMatchIn(nameFolded) -> 50
                RE_RANK_EVENTUAL.containsMatchIn(nameFolded) -> 900
                else -> 100
            }

            ChannelCategory.Usa -> when {
                RE_RANK_ESPN_1.containsMatchIn(nameFolded) -> 10
                RE_RANK_ESPN_2.containsMatchIn(nameFolded) -> 12
                RE_RANK_ESPN_3.containsMatchIn(nameFolded) -> 14
                RE_RANK_ESPN_4.containsMatchIn(nameFolded) -> 16
                RE_RANK_FOX_1.containsMatchIn(nameFolded) -> 20
                RE_RANK_FOX_2.containsMatchIn(nameFolded) -> 22
                RE_RANK_NBA_TV.containsMatchIn(nameFolded) -> 30
                RE_RANK_NBA_ESPN.containsMatchIn(nameFolded) -> 32
                RE_RANK_DIRECT_SPORT.containsMatchIn(nameFolded) -> 45
                RE_RANK_SPORT_TV.containsMatchIn(nameFolded) -> 60
                else -> 100
            }

            ChannelCategory.Tdt -> when (nameFolded) {
                "la 1", "la1" -> 10
                "teledeporte" -> 15
                "telecinco" -> 20
                "mega" -> 30
                "real madrid tv" -> 40
                "esport3", "esport 3" -> 50
                "la otra" -> 60
                else -> 100
            }

            ChannelCategory.Other -> 100
        }
    }

    private fun resolveFootballSubcategory(nameFolded: String): ChannelSubcategory {
        return when {
            RE_SUB_FOOTBALL_LALIGA.containsMatchIn(nameFolded) -> ChannelSubcategory("laliga", "LaLiga")
            RE_SUB_FOOTBALL_CHAMPIONS.containsMatchIn(nameFolded) -> ChannelSubcategory("champions", "Champions")
            RE_SUB_DAZN_PREFIX.containsMatchIn(nameFolded) -> ChannelSubcategory("dazn", "DAZN")
            else -> ChannelSubcategory("other", "Otros")
        }
    }

    private fun resolveMultisportSubcategory(nameFolded: String): ChannelSubcategory {
        return when {
            RE_SUB_MOVISTAR_PREFIX.containsMatchIn(nameFolded) && !RE_SUB_GOLF.containsMatchIn(nameFolded) ->
                ChannelSubcategory("movistar", "Movistar")
            RE_SUB_DAZN_PREFIX.containsMatchIn(nameFolded) -> ChannelSubcategory("dazn", "DAZN")
            RE_SUB_TENNIS_GOLF.containsMatchIn(nameFolded) -> ChannelSubcategory("tennis-golf", "Tenis y Golf")
            else -> ChannelSubcategory("other", "Otros")
        }
    }

    private fun resolveUsaSubcategory(nameFolded: String): ChannelSubcategory {
        return when {
            RE_SUB_USA.containsMatchIn(nameFolded) -> ChannelSubcategory("usa", "USA")
            RE_SUB_LATAM.containsMatchIn(nameFolded) -> ChannelSubcategory("latam", "Latam")
            RE_SUB_PORTUGAL.containsMatchIn(nameFolded) -> ChannelSubcategory("portugal", "Portugal")
            else -> ChannelSubcategory("int", "Internacional")
        }
    }

    private fun hasPremiumSubscriptionBrand(nameFolded: String, broadcasterFolded: String): Boolean {
        return PREMIUM_BRAND_REGEX.containsMatchIn("$nameFolded $broadcasterFolded")
    }

    private fun matchesQuery(channel: Channel, query: String): Boolean {
        val q = EventMatching.normalize(query)
        if (q.isEmpty()) return true
        val haystack = (listOf(channel.name, channel.group) + channel.aliases)
            .joinToString(" ") { EventMatching.normalize(it) }
        return haystack.contains(q)
    }

    internal fun foldChannelText(raw: String?): String {
        if (raw.isNullOrEmpty()) return ""
        val decomposed = Normalizer.normalize(raw, Normalizer.Form.NFD)
        val stripped = COMBINING_MARKS_REGEX.replace(decomposed, "").lowercase(Locale.ROOT)
        return WHITESPACE_REGEX.replace(stripped, " ").trim()
    }

    internal fun foldAlphaNum(raw: String?): String {
        val folded = foldChannelText(raw)
        if (folded.isEmpty()) return ""
        val cleaned = NON_ALPHANUM_PLUS_HASH_REGEX.replace(folded, " ")
        return WHITESPACE_REGEX.replace(cleaned, " ").trim()
    }

    private data class IndexedRow(
        val row: ChannelTaxonomyRow,
        val catalogIndex: Int,
    )
}
