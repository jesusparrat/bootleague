package es.bootleague.tv.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class EventAgendaFormatTest {
    @Test
    fun formateaInstanteConHora() {
        val event = AgendaEvent(
            id = "e1",
            sport = "football",
            competition = "Liga",
            title = "Partido",
            startsAt = "2026-12-22T20:00:00Z",
            timeKnown = true,
            confidence = "confirmed",
        )
        val label = EventAgendaFormat.formatWhenLabel(event)
        assertEquals("21:00", label)
    }

    @Test
    fun formateaSoloFecha() {
        val event = AgendaEvent(
            id = "e2",
            sport = "f1",
            competition = "GP",
            title = "Carrera",
            startsAt = "2026-12-22",
            timeKnown = false,
            confidence = "tentative",
        )
        val label = EventAgendaFormat.formatWhenLabel(event)
        assertTrue(label.contains("22 dic") || label.contains("22"))
    }

    @Test
    fun formatoInvalidoNoRevienta() {
        val event = AgendaEvent(
            id = "e3",
            sport = "nba",
            competition = "NBA",
            title = "Juego",
            startsAt = "no-es-fecha",
            timeKnown = true,
            confidence = "confirmed",
        )
        assertEquals("Hora no válida", EventAgendaFormat.formatWhenLabel(event))
    }

    @Test
    fun formateaInstantesConOffsetExplicito() {
        val winter = AgendaEvent(
            id = "e4",
            sport = "football",
            competition = "Liga",
            title = "Invierno",
            startsAt = "2026-12-22T21:00:00+01:00",
            timeKnown = true,
            confidence = "confirmed",
        )
        val summer = AgendaEvent(
            id = "e5",
            sport = "f1",
            competition = "GP",
            title = "Verano",
            startsAt = "2026-07-12T15:30:00+02:00",
            timeKnown = true,
            confidence = "confirmed",
        )
        assertEquals("21:00", EventAgendaFormat.formatWhenLabel(winter))
        assertEquals("15:30", EventAgendaFormat.formatWhenLabel(summer))
    }
}