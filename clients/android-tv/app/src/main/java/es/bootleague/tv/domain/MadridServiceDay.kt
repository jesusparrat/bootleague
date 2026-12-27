package es.bootleague.tv.domain

import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

data class MadridServiceDayInfo(
    val serviceDay: String,
    val isMadrugada: Boolean,
    val sortMinutes: Int,
    val epochMillis: Long? = null,
)

data class ServiceDayItem(
    val event: AgendaEvent,
    val info: MadridServiceDayInfo,
)

data class ServiceDayGroup(
    val serviceDay: String,
    val label: String,
    val items: List<ServiceDayItem>,
)

enum class AgendaEventTemporalStatus {
    Upcoming,
    Live,
    Finished,
    Unknown,
}

/**
 * Calcula el día de servicio en Europe/Madrid (08:00 a 07:59 del día siguiente).
 * Equivalente a madridServiceDayInfo en packages/domain/src/time.ts.
 * Usa ZonedDateTime en Europe/Madrid en lugar de restar 8 horas en UTC para respetar DST.
 */
object MadridServiceDay {
    const val SIN_FECHA = "sin-fecha"

    /** Ventana de retención tras el inicio del evento antes de considerarlo terminado (150 min). */
    const val EVENT_RETENTION_AFTER_START_MS: Long = 150L * 60L * 1000L

    private val MADRID: ZoneId = ZoneId.of("Europe/Madrid")
    private val ES_LOCALE: Locale = Locale("es", "ES")
    private val DATE_PREFIX_REGEX = Regex("^(\\d{4}-\\d{2}-\\d{2})")
    private val HEADER_FORMATTER: DateTimeFormatter =
        DateTimeFormatter.ofPattern("EEEE d MMM", ES_LOCALE)

    fun parseInstant(raw: String): Instant? {
        return runCatching { OffsetDateTime.parse(raw.trim()).toInstant() }.getOrNull()
    }

    /**
     * Clasifica el estado temporal de un evento respecto a `now`, paridad 1:1 con
     * agendaEventTemporalStatus en packages/domain/src/time.ts:
     * - Upcoming (Próximo): now < startsAt
     * - Live (En directo): startsAt <= now < startsAt + 150 min
     * - Finished (Terminado): now >= startsAt + 150 min
     * - Unknown: timeKnown == false o startsAt no interpretable (sin inventar hora)
     */
    fun agendaEventTemporalStatus(
        event: AgendaEvent,
        now: Instant = Instant.now(),
    ): AgendaEventTemporalStatus {
        if (!event.timeKnown) return AgendaEventTemporalStatus.Unknown
        val startMs = SourceOrdering.parseIsoTimestampMs(event.startsAt)
            ?: return AgendaEventTemporalStatus.Unknown
        val nowMs = now.toEpochMilli()
        return when {
            nowMs < startMs -> AgendaEventTemporalStatus.Upcoming
            nowMs < startMs + EVENT_RETENTION_AFTER_START_MS -> AgendaEventTemporalStatus.Live
            else -> AgendaEventTemporalStatus.Finished
        }
    }

    /**
     * Filtra los eventos visibles de la Agenda de forma independiente al agrupador actual.
     * Con showFinished == false oculta los eventos terminados (now >= startsAt + 150 min)
     * y conserva siempre los eventos con timeKnown == false.
     */
    fun filterVisibleAgendaEvents(
        events: List<AgendaEvent>,
        now: Instant = Instant.now(),
        showFinished: Boolean = false,
    ): List<AgendaEvent> {
        if (showFinished) return events
        return events.filter { agendaEventTemporalStatus(it, now) != AgendaEventTemporalStatus.Finished }
    }

    fun serviceDayInfo(event: AgendaEvent): MadridServiceDayInfo {
        if (!event.timeKnown) {
            val match = DATE_PREFIX_REGEX.find(event.startsAt.trim())
            val parsedDate = match?.groupValues?.get(1)?.let { candidate ->
                runCatching { LocalDate.parse(candidate) }.getOrNull()
            }
            return MadridServiceDayInfo(
                serviceDay = parsedDate?.toString() ?: SIN_FECHA,
                isMadrugada = false,
                sortMinutes = -1,
                epochMillis = null,
            )
        }
        val instant = parseInstant(event.startsAt)
            ?: return MadridServiceDayInfo(
                serviceDay = SIN_FECHA,
                isMadrugada = false,
                sortMinutes = -1,
                epochMillis = null,
            )
        val zdt = instant.atZone(MADRID)
        val localDate = zdt.toLocalDate()
        val hour = zdt.hour
        val minute = zdt.minute
        val isMadrugada = hour < 8
        val serviceDayDate = if (isMadrugada) localDate.minusDays(1) else localDate
        val sortMinutes = if (isMadrugada) {
            (hour + 16) * 60 + minute
        } else {
            (hour - 8) * 60 + minute
        }
        return MadridServiceDayInfo(
            serviceDay = serviceDayDate.toString(),
            isMadrugada = isMadrugada,
            sortMinutes = sortMinutes,
            epochMillis = instant.toEpochMilli(),
        )
    }

    fun currentServiceDay(now: Instant = Instant.now()): String {
        val zdt = now.atZone(MADRID)
        val date = if (zdt.hour < 8) zdt.toLocalDate().minusDays(1) else zdt.toLocalDate()
        return date.toString()
    }

    fun formatDayHeader(serviceDay: String, todayServiceDay: String? = null): String {
        if (serviceDay == SIN_FECHA) return "Fecha por confirmar"
        val date = runCatching { LocalDate.parse(serviceDay) }.getOrNull() ?: return serviceDay
        if (todayServiceDay != null) {
            val today = runCatching { LocalDate.parse(todayServiceDay) }.getOrNull()
            if (today != null) {
                if (date == today) return "Hoy"
                if (date == today.plusDays(1)) return "Mañana"
                if (date == today.minusDays(1)) return "Ayer"
            }
        }
        val formatted = HEADER_FORMATTER.format(date).trimEnd('.')
        return formatted.replaceFirstChar { ch ->
            if (ch.isLowerCase()) ch.titlecase(ES_LOCALE) else ch.toString()
        }
    }

    fun groupEvents(
        events: List<AgendaEvent>,
        now: Instant = Instant.now(),
    ): List<ServiceDayGroup> {
        if (events.isEmpty()) return emptyList()
        val today = currentServiceDay(now)
        val buckets = linkedMapOf<String, MutableList<ServiceDayItem>>()
        for (event in events) {
            val info = serviceDayInfo(event)
            buckets.getOrPut(info.serviceDay) { mutableListOf() }
                .add(ServiceDayItem(event = event, info = info))
        }
        val sortedKeys = buckets.keys.sortedWith(
            Comparator { a, b ->
                when {
                    a == SIN_FECHA && b == SIN_FECHA -> 0
                    a == SIN_FECHA -> 1
                    b == SIN_FECHA -> -1
                    else -> a.compareTo(b)
                }
            },
        )
        return sortedKeys.map { key ->
            // Alineado con Web: eventos con hora conocida ordenados por instante real
            // (respeta el cambio de hora de octubre), seguidos por los eventos sin hora.
            val items = buckets[key].orEmpty().sortedWith(
                Comparator { a, b ->
                    val aEpoch = a.info.epochMillis
                    val bEpoch = b.info.epochMillis
                    when {
                        aEpoch != null && bEpoch != null -> aEpoch.compareTo(bEpoch)
                        aEpoch != null -> -1
                        bEpoch != null -> 1
                        else -> 0
                    }
                },
            )
            ServiceDayGroup(
                serviceDay = key,
                label = formatDayHeader(key, todayServiceDay = today),
                items = items,
            )
        }
    }
}
