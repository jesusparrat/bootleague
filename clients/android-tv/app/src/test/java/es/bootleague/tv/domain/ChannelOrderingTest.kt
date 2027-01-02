package es.bootleague.tv.domain

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChannelOrderingTest {
    private fun ch(id: String, name: String, order: Long? = null): Channel {
        return Channel(
            id = id,
            name = name,
            group = "Deportes",
            order = order,
        )
    }

    @Test
    fun priorizaFavoritosLuegoOrderAscendenteYConservaPosicionOriginalSinOrder() {
        val channels = listOf(
            ch("c-zeta", "Zeta TV"),
            ch("c-order-20", "Canal 20", 20L),
            ch("c-alfa", "Alfa TV"),
            ch("c-order-10", "Canal 10", 10L),
            ch("c-fav-no-order", "Omega Fav"),
            ch("c-fav-order-2", "Fav Dos", 2L),
            ch("c-fav-order-1", "Fav Uno", 1L),
        )

        val sorted = ChannelOrdering.sortChannelsForDisplay(
            channels,
            setOf("c-fav-no-order", "c-fav-order-2", "c-fav-order-1"),
        )

        assertEquals(
            listOf(
                "c-fav-order-1",
                "c-fav-order-2",
                "c-fav-no-order",
                "c-order-10",
                "c-order-20",
                "c-zeta",
                "c-alfa",
            ),
            sorted.map { it.id },
        )
    }

    @Test
    fun sinFavoritosNiOrderPreservaOrdenDelCatalogoAntesQueAZCiego() {
        val channels = listOf(
            ch("c-1", "Red Norte Liga"),
            ch("c-2", "Circuito Motor F1"),
            ch("c-3", "Canal Uno"),
            ch("c-4", "Canal Tres"),
        )

        val sorted = ChannelOrdering.sortChannelsForDisplay(channels)
        assertEquals(listOf("c-1", "c-2", "c-3", "c-4"), sorted.map { it.id })
    }

    @Test
    fun ignoraFavoritosObsoletosQueYaNoExistenEnElCatalogo() {
        val channels = listOf(
            ch("c-b", "Canal B"),
            ch("c-a", "Canal A"),
        )

        val sorted = ChannelOrdering.sortChannelsForDisplay(
            channels,
            setOf("borrado-1", "c-a", "borrado-2"),
        )
        assertEquals(listOf("c-a", "c-b"), sorted.map { it.id })
    }

    @Test
    fun desempataOrderIgualesPorPosicionOriginalYUsaCollatorEsEsComoDesempateFinal() {
        val sameOrder = listOf(
            ch("c-2", "Zebra", 5L),
            ch("c-1", "Águila", 5L),
        )
        assertEquals(
            listOf("c-2", "c-1"),
            ChannelOrdering.sortChannelsForDisplay(sameOrder).map { it.id },
        )

        assertTrue(ChannelOrdering.compareChannelsForDisplay(ch("a", "Álava"), ch("b", "Beta"), emptySet()) < 0)
        assertTrue(ChannelOrdering.compareChannelsForDisplay(ch("n", "Norte"), ch("ny", "Ñandú"), emptySet()) < 0)
        assertTrue(ChannelOrdering.compareChannelsForDisplay(ch("ny", "Ñandú"), ch("o", "Oeste"), emptySet()) < 0)
    }

    @Test
    fun deserializaCatalogoExistenteSinOrderYConOrderExplicito() {
        val json = Json { ignoreUnknownKeys = true }
        val payload = """
            {
              "version": 1,
              "channels": [
                {"id": "ch-legacy", "name": "Sin Order", "group": "TDT"},
                {"id": "ch-ordered", "name": "Con Order", "group": "Deportes", "order": 0}
              ],
              "sources": [],
              "events": []
            }
        """.trimIndent()
        val catalog = json.decodeFromString<Catalog>(payload)
        assertNull(catalog.channels[0].order)
        assertEquals(0L, catalog.channels[1].order)
    }

    @Test
    fun soportaOrderMayorQueIntMaxValueEnDeserializacionYOrdenacion() {
        val json = Json { ignoreUnknownKeys = true }
        val payload = """
            {
              "version": 1,
              "channels": [
                {"id": "ch-no-order", "name": "Sin Orden", "group": "Deportes"},
                {"id": "ch-max-safe", "name": "Max Safe", "group": "Deportes", "order": 9007199254740991},
                {"id": "ch-3b", "name": "Tres Mil Millones", "group": "Deportes", "order": 3000000000},
                {"id": "ch-small", "name": "Pequeño", "group": "Deportes", "order": 10}
              ],
              "sources": [],
              "events": []
            }
        """.trimIndent()
        val catalog = json.decodeFromString<Catalog>(payload)
        assertEquals(3_000_000_000L, catalog.channels.first { it.id == "ch-3b" }.order)
        assertEquals(9_007_199_254_740_991L, catalog.channels.first { it.id == "ch-max-safe" }.order)

        val sorted = ChannelOrdering.sortChannelsForDisplay(catalog.channels)
        assertEquals(
            listOf("ch-small", "ch-3b", "ch-max-safe", "ch-no-order"),
            sorted.map { it.id },
        )
    }
}
