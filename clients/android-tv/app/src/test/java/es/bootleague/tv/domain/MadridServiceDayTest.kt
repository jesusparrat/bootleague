package es.bootleague.tv.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class MadridServiceDayTest {
    private fun event(
        id: String,
        startsAt: String,
        timeKnown: Boolean = true,
    ) = AgendaEvent(
        id = id,
        sport = "football",
        competition = "Liga",
        title = "Evento $id",
        startsAt = startsAt,
        timeKnown = timeKnown,
        confidence = "confirmed",
    )

    @Test
    fun madrugadaBetween0000And0759BelongsToPreviousServiceDay() {
        // Invierno (CET = UTC+1): 02:30 Madrid del 27 dic -> día de servicio 26 dic, Madrugada
        val info = MadridServiceDay.serviceDayInfo(event("m1", "2026-12-27T01:30:00Z"))
        assertEquals("2026-12-26", info.serviceDay)
        assertTrue(info.isMadrugada)
        assertEquals((2 + 16) * 60 + 30, info.sortMinutes)
    }

    @Test
    fun boundaryAt0759Versus0800Madrid() {
        // Invierno (CET = UTC+1): 06:59Z = 07:59 Madrid (madrugada del día anterior), 07:00Z = 08:00 Madrid (nuevo día)
        val beforeBoundary = MadridServiceDay.serviceDayInfo(event("b1", "2026-12-27T06:59:00Z"))
        assertEquals("2026-12-26", beforeBoundary.serviceDay)
        assertTrue(beforeBoundary.isMadrugada)
        assertEquals(23 * 60 + 59, beforeBoundary.sortMinutes)

        val atBoundary = MadridServiceDay.serviceDayInfo(event("b2", "2026-12-27T07:00:00Z"))
        assertEquals("2026-12-27", atBoundary.serviceDay)
        assertFalse(atBoundary.isMadrugada)
        assertEquals(0, atBoundary.sortMinutes)
    }

    @Test
    fun unknownTimeIsNeverMadrugadaAndSortsFirst() {
        val info = MadridServiceDay.serviceDayInfo(event("u1", "2026-12-26", timeKnown = false))
        assertEquals("2026-12-26", info.serviceDay)
        assertFalse(info.isMadrugada)
        assertEquals(-1, info.sortMinutes)
    }

    @Test
    fun respectsMarchSpringForwardDstTransition() {
        // En 2026 el cambio a CEST (UTC+2) en Madrid es el domingo 29 de marzo a las 02:00 -> 03:00.
        // 05:59Z son las 07:59 CEST (madrugada del sábado 28), 06:00Z son las 08:00 CEST (domingo 29).
        val before = MadridServiceDay.serviceDayInfo(event("dst_m1", "2026-03-29T05:59:00Z"))
        assertEquals("2026-03-28", before.serviceDay)
        assertTrue(before.isMadrugada)

        val after = MadridServiceDay.serviceDayInfo(event("dst_m2", "2026-03-29T06:00:00Z"))
        assertEquals("2026-03-29", after.serviceDay)
        assertFalse(after.isMadrugada)
        assertEquals(0, after.sortMinutes)
    }

    @Test
    fun respectsOctoberFallBackDstTransition() {
        // En 2026 el cambio a CET (UTC+1) en Madrid es el domingo 25 de octubre a las 03:00 -> 02:00.
        // 06:59Z son las 07:59 CET (madrugada del sábado 24), 07:00Z son las 08:00 CET (domingo 25).
        val before = MadridServiceDay.serviceDayInfo(event("dst_o1", "2026-10-25T06:59:00Z"))
        assertEquals("2026-10-24", before.serviceDay)
        assertTrue(before.isMadrugada)

        val after = MadridServiceDay.serviceDayInfo(event("dst_o2", "2026-10-25T07:00:00Z"))
        assertEquals("2026-10-25", after.serviceDay)
        assertFalse(after.isMadrugada)
        assertEquals(0, after.sortMinutes)
    }

    @Test
    fun groupsAndOrdersEventsWithTimedFirstThenUntimedAndInvalidLast() {
        val now = Instant.parse("2026-12-26T15:00:00Z") // 16:00 Madrid -> service day 2026-12-26
        val events = listOf(
            event("bad", "fecha-rota", timeKnown = true),
            event("madrugada_26", "2026-12-27T01:00:00Z"), // 02:00 Madrid -> service day 26 (Madrugada)
            event("noche_26", "2026-12-26T20:00:00Z"), // 21:00 Madrid -> service day 26
            event("sin_hora_26", "2026-12-26", timeKnown = false),
            event("manana_27", "2026-12-27T17:00:00Z"), // 18:00 Madrid -> service day 27
        )

        val groups = MadridServiceDay.groupEvents(events, now = now)
        assertEquals(3, groups.size)

        assertEquals("2026-12-26", groups[0].serviceDay)
        assertEquals("Hoy", groups[0].label)
        assertEquals(
            listOf("noche_26", "madrugada_26", "sin_hora_26"),
            groups[0].items.map { it.event.id },
        )
        assertFalse(groups[0].items[0].info.isMadrugada)
        assertTrue(groups[0].items[1].info.isMadrugada)
        assertFalse(groups[0].items[2].info.isMadrugada)

        assertEquals("2026-12-27", groups[1].serviceDay)
        assertEquals("Mañana", groups[1].label)
        assertEquals(listOf("manana_27"), groups[1].items.map { it.event.id })

        assertEquals(MadridServiceDay.SIN_FECHA, groups[2].serviceDay)
        assertEquals("Fecha por confirmar", groups[2].label)
        assertEquals(listOf("bad"), groups[2].items.map { it.event.id })
    }

    @Test
    fun aceptaOffsetsIsoYOrdenaCorrectamenteEnCambioDeHoraDeOctubre() {
        // Domingo 25 oct 2026: 02:30+02:00 (00:30Z) ocurre ANTES que 02:15+01:00 (01:15Z).
        val first = event("primero_cest", "2026-10-25T02:30:00+02:00")
        val second = event("segundo_cet", "2026-10-25T02:15:00+01:00")
        val now = Instant.parse("2026-10-24T15:00:00Z")

        val groups = MadridServiceDay.groupEvents(listOf(second, first), now = now)
        assertEquals(1, groups.size)
        assertEquals("2026-10-24", groups[0].serviceDay)
        assertEquals(listOf("primero_cest", "segundo_cet"), groups[0].items.map { it.event.id })
        assertTrue(groups[0].items.all { it.info.isMadrugada })
    }

    @Test
    fun capitalizaElDiaDeLaSemanaEnCabecerasDeFecha() {
        val now = Instant.parse("2026-12-20T12:00:00Z")
        val groups = MadridServiceDay.groupEvents(
            listOf(event("sabado", "2026-12-26T18:00:00+01:00")),
            now = now,
        )
        assertEquals(1, groups.size)
        assertTrue(
            "Cabecera esperada capitalizada, recibida: ${groups[0].label}",
            groups[0].label.first().isUpperCase(),
        )
        assertTrue(groups[0].label.startsWith("Sáb") || groups[0].label.startsWith("Sábado"))
    }
}
