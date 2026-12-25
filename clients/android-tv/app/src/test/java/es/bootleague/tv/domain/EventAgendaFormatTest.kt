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
}