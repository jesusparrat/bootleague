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
    fun channelKeyStripsQualitySuffixesAndNormalizesWhitespaceAndDiacritics() {
        assertEquals("dazn f1", EventMatching.channelKey("DAZN F1 4K"))
        assertEquals("m+ laliga", EventMatching.channelKey("M+ LaLiga FHD"))
        assertEquals("eurosport 1", EventMatching.channelKey("  Eurosport   1   1080p  "))
        assertEquals("teledeporte", EventMatching.channelKey("Teledeporte HD"))
        assertEquals("futbol internacional", EventMatching.channelKey("Fútbol Internacional UHD 720p"))
    }

    @Test
    fun exactMatchingEliminatesBidirectionalSubstringFalsePositivesAndMatchesQualityVariants() {
        val channels = listOf(
            Channel(
                id = "ch-dazn-1",
                name = "DAZN 1 FHD",
                group = "DAZN",
                broadcaster = "DAZN",
                aliases = listOf("DAZN 1"),
                sports = listOf("football"),
            ),
            Channel(
                id = "ch-dazn-f1",
                name = "DAZN F1 4K",
                group = "Motor",
                broadcaster = "DAZN F1",
                sports = listOf("f1"),
            ),
            Channel(
                id = "ch-mlaliga",
                name = "M+ LaLiga HD",
                group = "Deportes",
                broadcaster = "Movistar LaLiga",
                aliases = listOf("MLaLiga", "M+ LaLiga TV"),
                sports = listOf("football"),
            ),
            Channel(
                id = "ch-movistar-deportes",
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

        // "DAZN" NO debe hacer match con "DAZN F1" (cero falsos positivos por substring)
        val daznEvent = event("e-dazn", sport = "football", broadcasters = listOf("DAZN"))
        assertEquals(listOf("ch-dazn-1"), prepared.match(daznEvent).map { it.id })

        // "DAZN F1" coincide mediante channelKey("DAZN F1 4K") -> "dazn f1" sin arrastrar "DAZN 1"
        val f1Event = event("e-f1", sport = "f1", broadcasters = listOf("DAZN F1"))
        assertEquals(listOf("ch-dazn-f1"), prepared.match(f1Event).map { it.id })

        // "Movistar LaLiga" coincide solo con ch-mlaliga (no arrastra "Movistar" por substring)
        val exactEvent = event("e1", sport = "football", broadcasters = listOf("Movistar LaLiga"))
        assertEquals(listOf("ch-mlaliga"), prepared.match(exactEvent).map { it.id })
        assertEquals(EventMatching.matchChannelsForEvent(exactEvent, channels), prepared.match(exactEvent))

        // Coincidencia por channelKey sin sufijo de calidad ("M+ LaLiga HD" -> "m+ laliga")
        val qualityVariantEvent = event("e-qual", sport = "football", broadcasters = listOf("M+ LaLiga"))
        assertEquals(listOf("ch-mlaliga"), prepared.match(qualityVariantEvent).map { it.id })

        // Coincidencia sin tildes
        val accentEvent = event("e2", sport = "football", broadcasters = listOf("Fútbol Int"))
        assertEquals(listOf("ch-sport-only"), prepared.match(accentEvent).map { it.id })

        // Respaldo por deporte cuando ninguna emisora coincide
        val fallbackEvent = event("e3", sport = "nba", broadcasters = listOf("Emisora Desconocida"))
        assertEquals(listOf("ch-movistar-deportes", "ch-nba"), prepared.match(fallbackEvent).map { it.id })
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
