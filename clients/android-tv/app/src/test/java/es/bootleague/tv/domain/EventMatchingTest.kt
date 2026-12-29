package es.bootleague.tv.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class EventMatchingTest {
    private fun event(
        id: String,
        sport: String = "football",
        broadcasters: List<String> = emptyList(),
    ) = AgendaEvent(
        id = id,
        sport = sport,
        competition = "LaLiga",
        title = "Partido $id",
        startsAt = "2026-12-26T20:00:00Z",
        timeKnown = true,
        broadcasters = broadcasters,
        confidence = "confirmed",
    )

    @Test
    fun preparedChannelsMatchesIdenticallyToDirectMatchingWithDiacriticsAndRanking() {
        val channels = listOf(
            Channel(
                id = "ch-exact",
                name = "M+ LaLiga",
                group = "Deportes",
                broadcaster = "Movistar LaLiga",
                aliases = listOf("MLaLiga", "M+ LaLiga TV"),
                sports = listOf("football"),
            ),
            Channel(
                id = "ch-partial",
                name = "Movistar Plus+ Deportes",
                group = "Deportes",
                broadcaster = "Movistar",
                aliases = listOf("M+"),
                sports = listOf("football", "nba"),
            ),
            Channel(
                id = "ch-sport-only",
                name = "Fútbol Internacional",
                group = "Deportes",
                broadcaster = "DAZN",
                aliases = listOf("Futbol Int"),
                sports = listOf("football"),
            ),
            Channel(
                id = "ch-nba",
                name = "NBA TV",
                group = "Deportes",
                broadcaster = "NBA",
                sports = listOf("nba"),
            ),
        )

        val prepared = EventMatching.prepareChannels(channels)

        val exactEvent = event("e1", sport = "football", broadcasters = listOf("Movistar LaLiga"))
        assertEquals(
            listOf("ch-exact", "ch-partial"),
            prepared.match(exactEvent).map { it.id },
        )
        assertEquals(
            EventMatching.matchChannelsForEvent(exactEvent, channels),
            prepared.match(exactEvent),
        )

        val accentEvent = event("e2", sport = "football", broadcasters = listOf("Fútbol Int"))
        assertEquals(
            listOf("ch-sport-only"),
            prepared.match(accentEvent).map { it.id },
        )

        val fallbackEvent = event("e3", sport = "nba", broadcasters = listOf("Emisora Desconocida"))
        assertEquals(
            listOf("ch-partial", "ch-nba"),
            prepared.match(fallbackEvent).map { it.id },
        )
    }

    @Test
    fun preparedChannelsHandlesLargeFinishedAgendaWithoutRegressions() {
        val channels = (1..80).map { idx ->
            Channel(
                id = "ch-$idx",
                name = "Canal Deportes $idx",
                group = "Deportes",
                broadcaster = "Emisora $idx",
                aliases = listOf("Emisora$idx", "Señal $idx HD", "C$idx"),
                sports = if (idx % 2 == 0) listOf("football", "nba") else listOf("tennis"),
            )
        }
        val events = (1..250).map { idx ->
            event(
                id = "ev-$idx",
                sport = if (idx % 3 == 0) "tennis" else "football",
                broadcasters = listOf("Emisora ${(idx % 80) + 1}"),
            )
        }

        val prepared = EventMatching.prepareChannels(channels)
        val matchedIds = events.map { ev -> prepared.match(ev).firstOrNull()?.id }

        assertEquals(250, matchedIds.size)
        assertTrue(matchedIds.all { it != null })
        assertEquals("ch-2", matchedIds[0])
        assertEquals("ch-80", matchedIds[78])
        assertEquals("ch-1", matchedIds[79])
    }
}
