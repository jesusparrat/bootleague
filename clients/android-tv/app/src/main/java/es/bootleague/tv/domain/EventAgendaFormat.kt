package es.bootleague.tv.domain

import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

object EventAgendaFormat {
    private val madrid: ZoneId = ZoneId.of("Europe/Madrid")
    private val fmtTime: DateTimeFormatter =
        DateTimeFormatter.ofPattern("HH:mm").withZone(madrid)
    private val fmtDate: DateTimeFormatter =
        DateTimeFormatter.ofPattern("d MMM", Locale("es", "ES")).withZone(madrid)

    fun formatWhenLabel(event: AgendaEvent): String {
        return runCatching {
            if (event.timeKnown) {
                fmtTime.format(OffsetDateTime.parse(event.startsAt.trim()).toInstant())
            } else {
                val dateOnly = LocalDate.parse(event.startsAt.trim().take(10))
                val noonUtc = dateOnly.atTime(12, 0).atZone(ZoneId.of("UTC")).toInstant()
                fmtDate.format(noonUtc)
            }
        }.getOrElse { "Hora no válida" }
    }
}