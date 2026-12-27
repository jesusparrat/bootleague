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

    @Test
    fun retencionDe150MinutosCoincideConTsEnLimitesYToggle() {
        assertEquals(150L * 60L * 1000L, MadridServiceDay.EVENT_RETENTION_AFTER_START_MS)

        // 2026-11-10 en invierno (CET = UTC+1): 13:00 Madrid = 12:00Z
        val match1300 = event("m-1300", "2026-11-10T12:00:00.000Z")
        val untimed = event("sin-hora", "2026-11-01", timeKnown = false)
        val list = listOf(match1300, untimed)

        val at1259 = Instant.parse("2026-11-10T11:59:00.000Z")
        val at1300 = Instant.parse("2026-11-10T12:00:00.000Z")
        val at1330 = Instant.parse("2026-11-10T12:30:00.000Z")
        val at1529 = Instant.parse("2026-11-10T14:29:00.000Z")
        val at1530 = Instant.parse("2026-11-10T14:30:00.000Z")
        val at2300 = Instant.parse("2026-11-10T22:00:00.000Z")

        assertEquals(AgendaEventTemporalStatus.Upcoming, MadridServiceDay.agendaEventTemporalStatus(match1300, at1259))
        assertEquals(AgendaEventTemporalStatus.Live, MadridServiceDay.agendaEventTemporalStatus(match1300, at1300))
        assertEquals(AgendaEventTemporalStatus.Live, MadridServiceDay.agendaEventTemporalStatus(match1300, at1330))
        assertEquals(AgendaEventTemporalStatus.Live, MadridServiceDay.agendaEventTemporalStatus(match1300, at1529))
        assertEquals(AgendaEventTemporalStatus.Finished, MadridServiceDay.agendaEventTemporalStatus(match1300, at1530))
        assertEquals(AgendaEventTemporalStatus.Finished, MadridServiceDay.agendaEventTemporalStatus(match1300, at2300))
        assertEquals(AgendaEventTemporalStatus.Unknown, MadridServiceDay.agendaEventTemporalStatus(untimed, at2300))

        assertEquals(
            listOf("m-1300", "sin-hora"),
            MadridServiceDay.filterVisibleAgendaEvents(list, at1259, showFinished = false).map { it.id },
        )
        assertEquals(
            listOf("m-1300", "sin-hora"),
            MadridServiceDay.filterVisibleAgendaEvents(list, at1330, showFinished = false).map { it.id },
        )
        assertEquals(
            listOf("m-1300", "sin-hora"),
            MadridServiceDay.filterVisibleAgendaEvents(list, at1529, showFinished = false).map { it.id },
        )
        assertEquals(
            listOf("sin-hora"),
            MadridServiceDay.filterVisibleAgendaEvents(list, at1530, showFinished = false).map { it.id },
        )
        assertEquals(
            listOf("sin-hora"),
            MadridServiceDay.filterVisibleAgendaEvents(list, at2300, showFinished = false).map { it.id },
        )
        assertEquals(
            listOf("m-1300", "sin-hora"),
            MadridServiceDay.filterVisibleAgendaEvents(list, at1530, showFinished = true).map { it.id },
        )
        assertEquals(
            listOf("m-1300", "sin-hora"),
            MadridServiceDay.filterVisibleAgendaEvents(list, at2300, showFinished = true).map { it.id },
        )
    }

    @Test
    fun retencionDe150MinutosRespetaMadrugadaYCambiosDstVeranoEInvierno() {
        // Madrugada CET: 01:00 Madrid del 11 nov = 00:00Z -> termina a las 03:30 Madrid (02:30Z)
        val madrugada = event("mad", "2026-11-11T00:00:00.000Z")
        assertEquals(
            AgendaEventTemporalStatus.Live,
            MadridServiceDay.agendaEventTemporalStatus(madrugada, Instant.parse("2026-11-11T02:29:00.000Z")),
        )
        assertEquals(
            AgendaEventTemporalStatus.Finished,
            MadridServiceDay.agendaEventTemporalStatus(madrugada, Instant.parse("2026-11-11T02:30:00.000Z")),
        )
        assertEquals(
            listOf("mad"),
            MadridServiceDay.filterVisibleAgendaEvents(listOf(madrugada), Instant.parse("2026-11-11T02:29:00.000Z"), false).map { it.id },
        )
        assertEquals(
            emptyList<String>(),
            MadridServiceDay.filterVisibleAgendaEvents(listOf(madrugada), Instant.parse("2026-11-11T02:30:00.000Z"), false).map { it.id },
        )

        // DST verano (2026-03-29): inicio 01:00 CET (00:00Z), 150 min reales = 02:30Z (04:30 CEST)
        val springDst = event("dst-verano", "2026-03-29T00:00:00.000Z")
        assertEquals(
            AgendaEventTemporalStatus.Live,
            MadridServiceDay.agendaEventTemporalStatus(springDst, Instant.parse("2026-03-29T02:29:00.000Z")),
        )
        assertEquals(
            AgendaEventTemporalStatus.Finished,
            MadridServiceDay.agendaEventTemporalStatus(springDst, Instant.parse("2026-03-29T02:30:00.000Z")),
        )
        assertEquals(
            listOf("dst-verano"),
            MadridServiceDay.filterVisibleAgendaEvents(listOf(springDst), Instant.parse("2026-03-29T02:29:00.000Z"), false).map { it.id },
        )
        assertEquals(
            emptyList<String>(),
            MadridServiceDay.filterVisibleAgendaEvents(listOf(springDst), Instant.parse("2026-03-29T02:30:00.000Z"), false).map { it.id },
        )

        // DST invierno (2026-10-25): inicio 02:00 CEST (00:00Z), 150 min reales = 02:30Z (03:30 CET)
        val autumnDst = event("dst-invierno", "2026-10-25T00:00:00.000Z")
        assertEquals(
            AgendaEventTemporalStatus.Live,
            MadridServiceDay.agendaEventTemporalStatus(autumnDst, Instant.parse("2026-10-25T02:29:00.000Z")),
        )
        assertEquals(
            AgendaEventTemporalStatus.Finished,
            MadridServiceDay.agendaEventTemporalStatus(autumnDst, Instant.parse("2026-10-25T02:30:00.000Z")),
        )
        assertEquals(
            listOf("dst-invierno"),
            MadridServiceDay.filterVisibleAgendaEvents(listOf(autumnDst), Instant.parse("2026-10-25T02:29:00.000Z"), false).map { it.id },
        )
        assertEquals(
            emptyList<String>(),
            MadridServiceDay.filterVisibleAgendaEvents(listOf(autumnDst), Instant.parse("2026-10-25T02:30:00.000Z"), false).map { it.id },
        )
    }
}
