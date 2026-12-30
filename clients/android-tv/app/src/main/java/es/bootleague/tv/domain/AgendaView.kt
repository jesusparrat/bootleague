package es.bootleague.tv.domain

import java.text.Collator
import java.text.Normalizer
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

enum class AgendaDayFilter(val key: String, val label: String) {
    Today("today", "Hoy"),
    Tomorrow("tomorrow", "Mañana"),
    All("all", "Todos"),
}

enum class AgendaSportGroup(val key: String, val label: String) {
    All("", "Todos"),
    Football("football", "Fútbol"),
    Basketball("basketball", "Baloncesto"),
    Motor("motor", "Motor"),
    Tennis("tennis", "Tenis"),
    Nfl("nfl", "NFL"),
    Other("other", "Otros"),
}

data class CanonicalCompetition(
    val key: String,
    val label: String,
)

data class CompetitionOption(
    val key: String,
    val label: String,
    val count: Int,
)

data class AgendaSportOption(
    val group: AgendaSportGroup,
    val label: String,
    val count: Int,
) {
    val chipText: String
        get() = if (group == AgendaSportGroup.All) {
            "Todos · $count"
        } else {
            "$label $count"
        }
}

data class AgendaViewResult(
    val dayScopedEvents: List<AgendaEvent>,
    val visibleEvents: List<AgendaEvent>,
    val effectiveSportGroup: AgendaSportGroup,
    val effectiveCompetition: String,
    val sportOptions: List<AgendaSportOption>,
    val competitionOptions: List<CompetitionOption>,
)

/**
 * Lógica pura de filtrado, agrupación visual por deportes y competiciones de la Agenda,
 * paridad 1:1 con apps/web/src/agenda-view.ts y render-agenda.ts.
 */
object AgendaView {
    val DAY_OPTIONS: List<AgendaDayFilter> = listOf(
        AgendaDayFilter.Today,
        AgendaDayFilter.Tomorrow,
    )

    val SPORT_GROUP_OPTIONS: List<AgendaSportGroup> = AgendaSportGroup.entries

    private val MADRID_ZONE: ZoneId = ZoneId.of("Europe/Madrid")
    private val ES_LOCALE: Locale = Locale("es", "ES")
    private val MADRID_CLOCK_FORMATTER: DateTimeFormatter =
        DateTimeFormatter.ofPattern("HH:mm", ES_LOCALE).withZone(MADRID_ZONE)

    private val COMBINING_MARKS_REGEX = Regex("\\p{M}+")
    private val NON_ALPHANUM_REGEX = Regex("[^a-z0-9]+")
    private val WHITESPACE_REGEX = Regex("\\s+")
    private val ISO_DAY_REGEX = Regex("^(\\d{4})-(\\d{2})-(\\d{2})$")
    private val ROUND_SUFFIX_REGEX = Regex("\\s*(?:·|-)\\s*j(?:ornada)?\\s*\\d+\\s*$", RegexOption.IGNORE_CASE)

    private val BASKETBALL_COMP_REGEX = Regex(
        "\\b(?:nba|wnba|euroliga|euroleague|eurocup|acb|endesa|baloncesto|basketball|fiba)\\b",
    )
    private val MOTOR_COMP_REGEX = Regex(
        "\\b(?:f1|formula\\s*1|formula1|motogp|moto\\s*gp|moto2|moto3|rally|wrc|indycar|nascar|superbikes|wsbk|dakar|le\\s*mans)\\b",
    )
    private val FOOTBALL_COMP_REGEX = Regex(
        "\\b(?:laliga|la\\s*liga|hypermotion|champions|europa\\s*league|conference\\s*league|premier\\s*league|serie\\s*a|bundesliga|ligue\\s*1|copa\\s*del\\s*rey|supercopa|saudi\\s*pro|primera\\s*federacion|futbol|football|soccer)\\b",
    )
    private val TENNIS_COMP_REGEX = Regex(
        "\\b(?:atp|wta|wimbledon|roland\\s*garros|us\\s*open|australian\\s*open|copa\\s*davis|davis\\s*cup|billie\\s*jean|tenis|tennis)\\b",
    )
    private val NFL_COMP_REGEX = Regex("\\b(?:nfl|super\\s*bowl)\\b")

    private data class CanonicalCompetitionSpec(
        val key: String,
        val label: String,
        val aliases: List<String>,
    )

    private val CANONICAL_COMPETITIONS: List<CanonicalCompetitionSpec> = listOf(
        CanonicalCompetitionSpec("laliga", "LaLiga", listOf("laliga", "la liga", "laliga ea sports", "primera division")),
        CanonicalCompetitionSpec(
            "laliga-hypermotion",
            "LaLiga Hypermotion",
            listOf("laliga hypermotion", "la liga hypermotion", "segunda division"),
        ),
        CanonicalCompetitionSpec(
            "champions-league",
            "Champions League",
            listOf("champions", "champions league", "uefa champions league", "liga de campeones"),
        ),
        CanonicalCompetitionSpec("europa-league", "Europa League", listOf("europa league", "uefa europa league")),
        CanonicalCompetitionSpec(
            "conference-league",
            "Conference League",
            listOf("conference league", "uefa conference league"),
        ),
        CanonicalCompetitionSpec("premier-league", "Premier League", listOf("premier", "premier league")),
        CanonicalCompetitionSpec("serie-a", "Serie A", listOf("serie a")),
        CanonicalCompetitionSpec("bundesliga", "Bundesliga", listOf("bundesliga")),
        CanonicalCompetitionSpec("ligue-1", "Ligue 1", listOf("ligue 1")),
        CanonicalCompetitionSpec("copa-del-rey", "Copa del Rey", listOf("copa del rey")),
        CanonicalCompetitionSpec("nba", "NBA", listOf("nba")),
        CanonicalCompetitionSpec("wnba", "WNBA", listOf("wnba")),
        CanonicalCompetitionSpec(
            "euroliga",
            "Euroliga",
            listOf("euroliga", "euroleague", "turkish airlines euroleague"),
        ),
        CanonicalCompetitionSpec(
            "liga-endesa",
            "Liga Endesa",
            listOf("acb", "liga acb", "liga endesa", "liga endesa acb", "endesa"),
        ),
        CanonicalCompetitionSpec("eurocup", "EuroCup", listOf("eurocup", "bkt eurocup")),
        CanonicalCompetitionSpec("f1", "Fórmula 1", listOf("f1", "formula 1", "formula1")),
        CanonicalCompetitionSpec("motogp", "MotoGP", listOf("motogp", "moto gp")),
        CanonicalCompetitionSpec("nfl", "NFL", listOf("nfl")),
    )

    private val COMPETITION_ALIAS_MAP: Map<String, CanonicalCompetition> = buildMap {
        for (spec in CANONICAL_COMPETITIONS) {
            val canonical = CanonicalCompetition(spec.key, spec.label)
            for (alias in spec.aliases) {
                put(alias, canonical)
            }
        }
    }

    fun stripRoundSuffix(raw: String): String {
        val collapsed = WHITESPACE_REGEX.replace(raw.trim(), " ")
        return ROUND_SUFFIX_REGEX.replace(collapsed, "").trim()
    }

    fun isValidIsoCalendarDay(raw: String): Boolean {
        val trimmed = raw.trim()
        if (!ISO_DAY_REGEX.matches(trimmed)) return false
        return runCatching { LocalDate.parse(trimmed) }.isSuccess
    }

    fun shiftIsoCalendarDay(dayKey: String, deltaDays: Long): String {
        val trimmed = dayKey.trim()
        if (!ISO_DAY_REGEX.matches(trimmed)) return dayKey
        val parsed = runCatching { LocalDate.parse(trimmed) }.getOrNull() ?: return dayKey
        return parsed.plusDays(deltaDays).toString()
    }

    fun canonicalCompetitionDisplay(raw: String): CanonicalCompetition {
        val cleaned = stripRoundSuffix(raw)
        val folded = foldText(cleaned)
        if (folded.isEmpty()) return CanonicalCompetition("", "")
        val exact = COMPETITION_ALIAS_MAP[folded]
        if (exact != null) return exact
        return CanonicalCompetition(
            key = WHITESPACE_REGEX.replace(folded, "-"),
            label = cleaned,
        )
    }

    fun normalizeCompetitionKey(raw: String): String = canonicalCompetitionDisplay(raw).key

    fun classifyAgendaSportGroup(event: AgendaEvent): AgendaSportGroup {
        return classifyAgendaSportGroup(sport = event.sport, competition = event.competition)
    }

    fun classifyAgendaSportGroup(sport: String, competition: String): AgendaSportGroup {
        val normalizedSport = sport.trim().lowercase(Locale.ROOT)
        val comp = foldText(stripRoundSuffix(competition))
        return when {
            normalizedSport == "nba" || BASKETBALL_COMP_REGEX.containsMatchIn(comp) -> AgendaSportGroup.Basketball
            normalizedSport == "f1" || normalizedSport == "motogp" || MOTOR_COMP_REGEX.containsMatchIn(comp) ->
                AgendaSportGroup.Motor
            normalizedSport == "football" || FOOTBALL_COMP_REGEX.containsMatchIn(comp) -> AgendaSportGroup.Football
            normalizedSport == "tennis" || TENNIS_COMP_REGEX.containsMatchIn(comp) -> AgendaSportGroup.Tennis
            normalizedSport == "nfl" || NFL_COMP_REGEX.containsMatchIn(comp) -> AgendaSportGroup.Nfl
            else -> AgendaSportGroup.Other
        }
    }

    /**
     * Extrae las sub-píldoras de competición a partir de event.competition (nunca del título)
     * para los eventos filtrados por el grupo deportivo actual.
     */
    fun extractCompetitionOptions(
        events: List<AgendaEvent>,
        sportGroup: AgendaSportGroup,
    ): List<CompetitionOption> {
        val counts = linkedMapOf<String, CompetitionOption>()
        for (event in events) {
            if (sportGroup != AgendaSportGroup.All && classifyAgendaSportGroup(event) != sportGroup) {
                continue
            }
            val comp = canonicalCompetitionDisplay(event.competition)
            if (comp.key.isEmpty()) continue
            val existing = counts[comp.key]
            if (existing != null) {
                counts[comp.key] = existing.copy(count = existing.count + 1)
            } else {
                counts[comp.key] = CompetitionOption(key = comp.key, label = comp.label, count = 1)
            }
        }
        val collator = Collator.getInstance(ES_LOCALE).apply {
            strength = Collator.PRIMARY
        }
        return counts.values.sortedWith { a, b ->
            val countDiff = b.count.compareTo(a.count)
            if (countDiff != 0) countDiff else collator.compare(a.label, b.label)
        }
    }

    fun filterAgendaEventsForDay(
        events: List<AgendaEvent>,
        day: AgendaDayFilter,
        now: Instant = Instant.now(),
        showFinished: Boolean = false,
    ): List<AgendaEvent> {
        val visible = MadridServiceDay.filterVisibleAgendaEvents(
            events = events,
            now = now,
            showFinished = showFinished,
        )
        if (day == AgendaDayFilter.All) return visible
        val todayServiceDay = MadridServiceDay.currentServiceDay(now)
        val targetServiceDay = when (day) {
            AgendaDayFilter.Today -> todayServiceDay
            AgendaDayFilter.Tomorrow -> shiftIsoCalendarDay(todayServiceDay, 1L)
            AgendaDayFilter.All -> return visible
        }
        return visible.filter { event ->
            MadridServiceDay.serviceDayInfo(event).serviceDay == targetServiceDay
        }
    }

    fun buildAgendaView(
        events: List<AgendaEvent>,
        day: AgendaDayFilter = AgendaDayFilter.Today,
        sportGroup: AgendaSportGroup = AgendaSportGroup.All,
        competition: String = "",
        now: Instant = Instant.now(),
        showFinished: Boolean = false,
    ): AgendaViewResult {
        val dayScoped = filterAgendaEventsForDay(
            events = events,
            day = day,
            now = now,
            showFinished = showFinished,
        )

        val sportCounts = mutableMapOf<AgendaSportGroup, Int>()
        for (ev in dayScoped) {
            val group = classifyAgendaSportGroup(ev)
            sportCounts[group] = (sportCounts[group] ?: 0) + 1
        }

        // Resetear a Todos al cambiar de día si el deporte queda vacío
        val effectiveSport = if (
            sportGroup != AgendaSportGroup.All &&
            (sportCounts[sportGroup] ?: 0) == 0
        ) {
            AgendaSportGroup.All
        } else {
            sportGroup
        }

        // Ocultar deportes sin eventos en el día activo (cero botones fantasma)
        val sportOptions = buildList {
            add(AgendaSportOption(AgendaSportGroup.All, AgendaSportGroup.All.label, dayScoped.size))
            for (opt in SPORT_GROUP_OPTIONS) {
                if (opt == AgendaSportGroup.All) continue
                val count = sportCounts[opt] ?: 0
                if (count > 0) {
                    add(AgendaSportOption(opt, opt.label, count))
                }
            }
        }

        // Sub-chips de competición visibles SOLO cuando hay deporte seleccionado y >= 2 competiciones
        val rawCompetitions = if (effectiveSport != AgendaSportGroup.All) {
            extractCompetitionOptions(dayScoped, effectiveSport)
        } else {
            emptyList()
        }
        val competitionOptions = if (rawCompetitions.size >= 2) rawCompetitions else emptyList()

        val trimmedComp = competition.trim()
        val effectiveComp = if (
            trimmedComp.isNotEmpty() &&
            competitionOptions.any { it.key == trimmedComp }
        ) {
            trimmedComp
        } else {
            ""
        }

        val visibleEvents = dayScoped.filter { event ->
            if (effectiveSport != AgendaSportGroup.All && classifyAgendaSportGroup(event) != effectiveSport) {
                return@filter false
            }
            if (effectiveComp.isNotEmpty() && normalizeCompetitionKey(event.competition) != effectiveComp) {
                return@filter false
            }
            true
        }

        return AgendaViewResult(
            dayScopedEvents = dayScoped,
            visibleEvents = visibleEvents,
            effectiveSportGroup = effectiveSport,
            effectiveCompetition = effectiveComp,
            sportOptions = sportOptions,
            competitionOptions = competitionOptions,
        )
    }

    /**
     * Formatea la hora humana en Europe/Madrid (p. ej. "20:30") sin fecha ni "(Madrid)".
     * Los eventos sin hora conocida devuelven "Hora por confirmar".
     */
    fun formatHumanAgendaTime(event: AgendaEvent): String {
        if (!event.timeKnown) return "Hora por confirmar"
        val epochMs = SourceOrdering.parseIsoTimestampMs(event.startsAt) ?: return "Hora por confirmar"
        val formatted = MADRID_CLOCK_FORMATTER.format(Instant.ofEpochMilli(epochMs))
        return if (formatted.startsWith("24:")) "00:${formatted.substring(3)}" else formatted
    }

    private fun foldText(raw: String): String {
        if (raw.isEmpty()) return ""
        val decomposed = Normalizer.normalize(raw, Normalizer.Form.NFD)
        val stripped = COMBINING_MARKS_REGEX.replace(decomposed, "").lowercase(Locale.ROOT)
        return NON_ALPHANUM_REGEX.replace(stripped, " ").trim()
    }
}
