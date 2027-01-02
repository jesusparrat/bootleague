package es.bootleague.tv.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class AgendaViewTest {
    private fun event(
        id: String,
        sport: String = "football",
        competition: String = "Liga Nacional",
        title: String = "Evento $id",
        startsAt: String = "2026-12-30T19:30:00Z",
        timeKnown: Boolean = true,
        broadcasters: List<String> = emptyList(),
        confidence: String = "confirmed",
    ) = AgendaEvent(
        id = id,
        sport = sport,
        competition = competition,
        title = title,
        startsAt = startsAt,
        timeKnown = timeKnown,
        broadcasters = broadcasters,
        confidence = confidence,
    )

    @Test
    fun shiftIsoCalendarDayYValidacionCubrenCambioDeMesBisiestoYRechazoDeInvalidas() {
        assertEquals("2027-01-01", AgendaView.shiftIsoCalendarDay("2026-12-31", 1))
        assertEquals("2024-02-29", AgendaView.shiftIsoCalendarDay("2024-02-28", 1))
        assertEquals("2025-03-01", AgendaView.shiftIsoCalendarDay("2025-02-28", 1))
        assertTrue(AgendaView.isValidIsoCalendarDay("2026-12-30"))
        assertFalse(AgendaView.isValidIsoCalendarDay("2026-02-30"))
        assertFalse(AgendaView.isValidIsoCalendarDay("2026-13-01"))
        assertFalse(AgendaView.isValidIsoCalendarDay("no-es-fecha"))
    }

    @Test
    fun clasificaGruposVisualesDeBaloncestoMotorFutbolTenisNflYOtros() {
        assertEquals(AgendaSportGroup.Basketball, AgendaView.classifyAgendaSportGroup("nba", "NBA"))
        assertEquals(AgendaSportGroup.Basketball, AgendaView.classifyAgendaSportGroup("other", "WNBA"))
        assertEquals(AgendaSportGroup.Basketball, AgendaView.classifyAgendaSportGroup("other", "Euroliga · J20"))
        assertEquals(AgendaSportGroup.Basketball, AgendaView.classifyAgendaSportGroup("other", "EuroLeague"))
        assertEquals(AgendaSportGroup.Basketball, AgendaView.classifyAgendaSportGroup("other", "EuroCup"))
        assertEquals(AgendaSportGroup.Basketball, AgendaView.classifyAgendaSportGroup("other", "Liga Endesa"))
        assertEquals(AgendaSportGroup.Basketball, AgendaView.classifyAgendaSportGroup("other", "ACB"))
        assertEquals(AgendaSportGroup.Basketball, AgendaView.classifyAgendaSportGroup("other", "FIBA World Cup"))

        assertEquals(AgendaSportGroup.Motor, AgendaView.classifyAgendaSportGroup("f1", "Fórmula 1"))
        assertEquals(AgendaSportGroup.Motor, AgendaView.classifyAgendaSportGroup("motogp", "MotoGP"))
        assertEquals(AgendaSportGroup.Motor, AgendaView.classifyAgendaSportGroup("other", "Moto2"))
        assertEquals(AgendaSportGroup.Motor, AgendaView.classifyAgendaSportGroup("other", "WRC Rally"))
        assertEquals(AgendaSportGroup.Motor, AgendaView.classifyAgendaSportGroup("other", "IndyCar"))
        assertEquals(AgendaSportGroup.Motor, AgendaView.classifyAgendaSportGroup("other", "NASCAR"))
        assertEquals(AgendaSportGroup.Motor, AgendaView.classifyAgendaSportGroup("other", "WSBK"))
        assertEquals(AgendaSportGroup.Motor, AgendaView.classifyAgendaSportGroup("other", "Rally Dakar"))
        assertEquals(AgendaSportGroup.Motor, AgendaView.classifyAgendaSportGroup("other", "24h Le Mans"))

        assertEquals(AgendaSportGroup.Football, AgendaView.classifyAgendaSportGroup("football", "Liga Nacional"))
        assertEquals(AgendaSportGroup.Tennis, AgendaView.classifyAgendaSportGroup("tennis", "ATP 1000"))
        assertEquals(AgendaSportGroup.Nfl, AgendaView.classifyAgendaSportGroup("nfl", "NFL"))
        assertEquals(AgendaSportGroup.Other, AgendaView.classifyAgendaSportGroup("other", "Saltos de esquí"))
    }

    @Test
    fun normalizaCompeticionesQuitandoSufijosDeJornadaYSoloDesdeCompetition() {
        assertEquals(CanonicalCompetition("liga-endesa", "Liga Endesa"), AgendaView.canonicalCompetitionDisplay("ACB"))
        assertEquals(
            CanonicalCompetition("liga-endesa", "Liga Endesa"),
            AgendaView.canonicalCompetitionDisplay("Liga Endesa · J14"),
        )
        assertEquals(
            CanonicalCompetition("copa-del-rey", "Copa del Rey"),
            AgendaView.canonicalCompetitionDisplay("Copa del Rey - Jornada 5"),
        )
        assertEquals(
            CanonicalCompetition("euroliga", "Euroliga"),
            AgendaView.canonicalCompetitionDisplay("EuroLeague"),
        )
        assertEquals(
            CanonicalCompetition("euroliga", "Euroliga"),
            AgendaView.canonicalCompetitionDisplay("Euroliga · J20"),
        )
        assertEquals(
            CanonicalCompetition("f1", "Fórmula 1"),
            AgendaView.canonicalCompetitionDisplay("Formula 1"),
        )
        assertEquals(
            CanonicalCompetition("premier-league", "Premier League"),
            AgendaView.canonicalCompetitionDisplay("Premier League · J18"),
        )

        val events = listOf(
            event("1", sport = "other", competition = "ACB", title = "Real Madrid - Barça"),
            event("2", sport = "other", competition = "Liga Endesa · J14", title = "Unicaja - Valencia"),
            event("3", sport = "other", competition = "EuroLeague", title = "Baskonia - Efes"),
            event("4", sport = "nba", competition = "NBA", title = "Celtics - Lakers"),
        )
        val comps = AgendaView.extractCompetitionOptions(events, AgendaSportGroup.Basketball)
        assertEquals(
            listOf(
                CompetitionOption("liga-endesa", "Liga Endesa", 2),
                CompetitionOption("euroliga", "Euroliga", 1),
                CompetitionOption("nba", "NBA", 1),
            ),
            comps,
        )
    }

    @Test
    fun filtraHoyYMananaEnDiaDeServicioMadridOcultaTerminadosYReseteaDeporteVacio() {
        // 2026-12-30 15:00Z = 16:00 CET -> Hoy = 2026-12-30, Mañana = 2026-12-31
        val now = Instant.parse("2026-12-30T15:00:00Z")
        val events = listOf(
            // Terminado hace 180 min (>= 150 min) -> oculto por defecto
            event("finished", sport = "football", competition = "Copa del Rey", startsAt = "2026-12-30T12:00:00Z"),
            // Hoy noche (20:30 CET)
            event("today-copa", sport = "football", competition = "Copa del Rey · J12", startsAt = "2026-12-30T19:30:00Z"),
            // Hoy noche (21:00 CET)
            event("today-ucl", sport = "football", competition = "UEFA Champions League", startsAt = "2026-12-30T20:00:00Z"),
            // Madrugada NBA (02:00 CET del 31 dic -> pertenece al día de servicio 2026-12-30)
            event("today-nba", sport = "nba", competition = "NBA", startsAt = "2026-12-31T01:00:00Z"),
            // Mañana tarde (15:00 CET del 31 dic -> día de servicio 2026-12-31)
            event("tomorrow-f1", sport = "f1", competition = "Fórmula 1", startsAt = "2026-12-31T14:00:00Z"),
            // Mañana sin hora conocida
            event("tomorrow-untimed", sport = "tennis", competition = "ATP", startsAt = "2026-12-31", timeKnown = false),
        )

        val todayView = AgendaView.buildAgendaView(
            events = events,
            day = AgendaDayFilter.Today,
            sportGroup = AgendaSportGroup.All,
            now = now,
        )
        assertEquals(listOf("today-copa", "today-ucl", "today-nba"), todayView.visibleEvents.map { it.id })
        // Deportes con 0 eventos en Hoy (Motor, Tenis, NFL, Otros) no aparecen
        assertEquals(
            listOf(AgendaSportGroup.All, AgendaSportGroup.Football, AgendaSportGroup.Basketball),
            todayView.sportOptions.map { it.group },
        )
        assertEquals("Todos · 3", todayView.sportOptions.first().chipText)
        // Sin deporte seleccionado no se muestran sub-chips de competición
        assertTrue(todayView.competitionOptions.isEmpty())

        // Con Fútbol seleccionado en Hoy hay 2 competiciones -> se muestran sub-chips sin "Todas"
        val footballToday = AgendaView.buildAgendaView(
            events = events,
            day = AgendaDayFilter.Today,
            sportGroup = AgendaSportGroup.Football,
            now = now,
        )
        assertEquals(listOf("champions-league", "copa-del-rey"), footballToday.competitionOptions.map { it.key })
        assertFalse(footballToday.competitionOptions.any { it.label.equals("Todas", ignoreCase = true) })

        // Con Baloncesto seleccionado solo hay 1 competición (NBA) -> no muestra barra de sub-chips
        val basketToday = AgendaView.buildAgendaView(
            events = events,
            day = AgendaDayFilter.Today,
            sportGroup = AgendaSportGroup.Basketball,
            now = now,
        )
        assertTrue(basketToday.competitionOptions.isEmpty())

        // Al cambiar a Mañana manteniendo Fútbol (0 eventos en Mañana) -> resetea a Todos automáticamente
        val tomorrowReset = AgendaView.buildAgendaView(
            events = events,
            day = AgendaDayFilter.Tomorrow,
            sportGroup = AgendaSportGroup.Football,
            now = now,
        )
        assertEquals(AgendaSportGroup.All, tomorrowReset.effectiveSportGroup)
        assertEquals(listOf("tomorrow-f1", "tomorrow-untimed"), tomorrowReset.visibleEvents.map { it.id })
        assertEquals(
            listOf(AgendaSportGroup.All, AgendaSportGroup.Motor, AgendaSportGroup.Tennis),
            tomorrowReset.sportOptions.map { it.group },
        )
    }

    @Test
    fun formateaHorasHumanasEnEuropaMadridRespetaDstYMantieneHoraPorConfirmar() {
        assertEquals("20:30", AgendaView.formatHumanAgendaTime(event("w", startsAt = "2026-12-30T19:30:00Z")))
        assertEquals("21:30", AgendaView.formatHumanAgendaTime(event("s", startsAt = "2026-07-15T19:30:00Z")))
        assertEquals("00:00", AgendaView.formatHumanAgendaTime(event("m", startsAt = "2026-12-30T23:00:00Z")))
        assertEquals(
            "Hora por confirmar",
            AgendaView.formatHumanAgendaTime(event("u", startsAt = "2026-12-30", timeKnown = false)),
        )
    }
}
