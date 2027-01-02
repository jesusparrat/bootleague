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
        competition = "Liga Nacional",
        title = "Evento $id",
        startsAt = "2026-12-26T20:00:00Z",
        timeKnown = true,
        broadcasters = broadcasters,
        confidence = "confirmed",
    )

    @Test
    fun channelKeyStripsQualitySuffixesAndNormalizesWhitespaceAndDiacritics() {
        assertEquals("circuito f1", EventMatching.channelKey("Circuito F1 4K"))
        assertEquals("red norte liga", EventMatching.channelKey("Red Norte Liga FHD"))
        assertEquals("arena sur 1", EventMatching.channelKey("  Arena   Sur   1   1080p  "))
        assertEquals("canal abierto", EventMatching.channelKey("Canal Abierto HD"))
        assertEquals("futbol internacional", EventMatching.channelKey("Fútbol Internacional UHD 720p"))
    }

    @Test
    fun exactMatchingEliminatesBidirectionalSubstringFalsePositivesAndMatchesQualityVariants() {
        val channels = listOf(
            Channel(
                id = "ch-arena-1",
                name = "Red Arena 1 FHD",
                group = "Deportes",
                broadcaster = "Red Arena",
                aliases = listOf("Red Arena 1"),
                sports = listOf("football"),
            ),
            Channel(
                id = "ch-arena-f1",
                name = "Red Arena F1 4K",
                group = "Motor",
                broadcaster = "Red Arena F1",
                sports = listOf("f1"),
            ),
            Channel(
                id = "ch-norte-liga",
                name = "Red Norte Liga HD",
                group = "Deportes",
                broadcaster = "Red Norte Liga",
                aliases = listOf("RNLiga", "Red Norte Liga TV"),
                sports = listOf("football"),
            ),
            Channel(
                id = "ch-norte-deportes",
                name = "Red Norte Deportes",
                group = "Deportes",
                broadcaster = "Red Norte",
                aliases = listOf("RN"),
                sports = listOf("football", "nba"),
            ),
            Channel(
                id = "ch-sport-only",
                name = "Fútbol Internacional",
                group = "Deportes",
                broadcaster = "Otro",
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

        // "Red Arena" NO debe hacer match con "Red Arena F1" (cero falsos positivos por substring)
        val arenaEvent = event("e-arena", sport = "football", broadcasters = listOf("Red Arena"))
        assertEquals(listOf("ch-arena-1"), prepared.match(arenaEvent).map { it.id })

        // "Red Arena F1" coincide mediante channelKey("Red Arena F1 4K") -> "red arena f1" sin arrastrar "Red Arena 1"
        val f1Event = event("e-f1", sport = "f1", broadcasters = listOf("Red Arena F1"))
        assertEquals(listOf("ch-arena-f1"), prepared.match(f1Event).map { it.id })

        // "Red Norte Liga" coincide solo con ch-norte-liga (no arrastra "Red Norte" por substring)
        val exactEvent = event("e1", sport = "football", broadcasters = listOf("Red Norte Liga"))
        assertEquals(listOf("ch-norte-liga"), prepared.match(exactEvent).map { it.id })
        assertEquals(EventMatching.matchChannelsForEvent(exactEvent, channels), prepared.match(exactEvent))

        // Coincidencia por channelKey sin sufijo de calidad ("Red Norte Liga HD" -> "red norte liga")
        val qualityVariantEvent = event("e-qual", sport = "football", broadcasters = listOf("Red Norte Liga"))
        assertEquals(listOf("ch-norte-liga"), prepared.match(qualityVariantEvent).map { it.id })

        // Coincidencia sin tildes
        val accentEvent = event("e2", sport = "football", broadcasters = listOf("Fútbol Int"))
        assertEquals(listOf("ch-sport-only"), prepared.match(accentEvent).map { it.id })

        // Respaldo por deporte cuando ninguna emisora coincide (ordenado por nombre normalizado)
        val fallbackEvent = event("e3", sport = "nba", broadcasters = listOf("Emisora Desconocida"))
        assertEquals(listOf("ch-nba", "ch-norte-deportes"), prepared.match(fallbackEvent).map { it.id })
    }

    @Test
    fun preparedChannelsHandlesLargeAgendaWithoutRegressions() {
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
