package es.bootleague.tv.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ChannelTaxonomyTest {
    private fun fixture(
        id: String,
        name: String,
        group: String,
        aliases: List<String> = emptyList(),
        broadcaster: String? = null,
        sports: List<String> = emptyList(),
        section: String? = null,
        order: Long? = null,
        hlsUrl: String? = null,
    ): Pair<Channel, Source> {
        val channel = Channel(
            id = id,
            name = name,
            aliases = aliases,
            group = group,
            broadcaster = broadcaster,
            sports = sports,
            order = order,
            section = section,
        )
        val source = if (hlsUrl != null) {
            Source(
                id = "src-$id",
                channelId = id,
                acestreamId = "",
                kind = "hls",
                hlsUrl = hlsUrl,
                quality = "FHD",
                priority = 0,
            )
        } else {
            Source(
                id = "src-$id",
                channelId = id,
                acestreamId = "sintetico-$id",
                kind = "acestream",
                quality = "FHD",
                priority = 0,
            )
        }
        return channel to source
    }

    @Test
    fun clasificaCategoriasSeparaUsaYTdtYSoportaMultiCategoria() {
        val cases = listOf(
            Triple(fixture("c1", "Estadio Liga", "LIGA").first, ChannelCategory.Football, listOf(ChannelCategory.Football)),
            Triple(fixture("c2", "Copa Campeones", "LIGA DE CAMPEONES").first, ChannelCategory.Football, listOf(ChannelCategory.Football)),
            Triple(fixture("c5", "Circuito F1", "MOTOR").first, ChannelCategory.Motor, listOf(ChannelCategory.Motor)),
            Triple(fixture("c6", "Pista MotoGP", "MOTOR").first, ChannelCategory.Motor, listOf(ChannelCategory.Motor)),
            Triple(fixture("c7", "Cancha Baloncesto", "BALONCESTO").first, ChannelCategory.Basketball, listOf(ChannelCategory.Basketball)),
            Triple(fixture("c8", "NBA TV", "BALONCESTO").first, ChannelCategory.Basketball, listOf(ChannelCategory.Basketball, ChannelCategory.Usa)),
            Triple(fixture("c11", "Tennis Channel", "TENIS").first, ChannelCategory.Multisport, listOf(ChannelCategory.Multisport)),
            Triple(fixture("c12", "Arena Deportes", "DEPORTES").first, ChannelCategory.Multisport, listOf(ChannelCategory.Multisport)),
            Triple(fixture("c13", "Club Golf", "DEPORTES").first, ChannelCategory.Multisport, listOf(ChannelCategory.Multisport)),
            Triple(fixture("c14b", "Red Norte 1", "USA").first, ChannelCategory.Usa, listOf(ChannelCategory.Usa)),
            Triple(fixture("c15", "La 1", "TDT", section = "tdt").first, ChannelCategory.Tdt, listOf(ChannelCategory.Tdt)),
            Triple(fixture("c16", "Teledeporte", "TDT", section = "tdt").first, ChannelCategory.Tdt, listOf(ChannelCategory.Tdt)),
            Triple(fixture("c17", "Telecinco", "TDT", section = "tdt").first, ChannelCategory.Tdt, listOf(ChannelCategory.Tdt)),
            Triple(fixture("c18", "Canal Infantil Norte", "ENTRETENIMIENTO").first, ChannelCategory.Other, listOf(ChannelCategory.Other)),
        )

        for ((channel, expectedCategory, expectedCategories) in cases) {
            val cls = ChannelTaxonomy.classifyChannel(channel)
            assertEquals("Categoría inesperada para ${channel.name}", expectedCategory, cls.category)
            assertEquals("Multi-categorías inesperadas para ${channel.name}", expectedCategories, cls.categories)
        }
    }

    @Test
    fun limitaTdtAllowlistAListaPositivaGratuitaYRechazaCadenasAjenas() {
        assertEquals(
            listOf(
                "esport 3",
                "esport3",
                "la 1",
                "la otra",
                "la1",
                "mega",
                "real madrid tv",
                "telecinco",
                "teledeporte",
            ),
            ChannelTaxonomy.TDT_ALLOWLIST.sorted(),
        )

        for (name in listOf(
            "La 1",
            "La1",
            "Teledeporte",
            "Telecinco",
            "Mega",
            "Real Madrid TV",
            "Esport3",
            "Esport 3",
            "La Otra",
        )) {
            val ch = fixture("tdt-ok-$name", name, "TDT", section = "tdt").first
            assertEquals("$name debe clasificarse como TDT", ChannelCategory.Tdt, ChannelTaxonomy.classifyChannel(ch).category)
        }

        for (name in listOf(
            "Canal Local 2",
            "Canal Autonómico Sur",
            "Canal Noticias 24",
            "Canal Cine Clásico",
            "Canal Juvenil",
        )) {
            val ch = fixture("tdt-no-$name", name, "TDT", section = "tdt").first
            assertNotEquals("$name no debe entrar en TDT", ChannelCategory.Tdt, ChannelTaxonomy.classifyChannel(ch).category)
        }
    }

    @Test
    fun detectaSecundariosPorReglasExplicitasYMantieneFailOpenEnPrincipalesY4k() {
        assertTrue(ChannelTaxonomy.SECONDARY_DIAL_RULES.size >= 1)
        val keys = ChannelTaxonomy.SECONDARY_DIAL_RULES.map { it.familyKey }
        assertEquals(keys.size, keys.toSet().size)

        for (name in listOf("Multicanal 3", "Multicanal 4", "Multicanal 10")) {
            val match = ChannelTaxonomy.detectSecondaryDial(name)
            assertTrue("$name debe ser secundario", match.isSecondary)
            assertEquals("multicanal", match.familyKey)
        }

        for (name in listOf(
            "Multicanal 1",
            "Multicanal 2",
            "Estadio Liga",
            "Estadio Liga 2",
            "Circuito F1 4K",
            "Canal Local 2",
            "Canal Deportivo 7",
        )) {
            assertFalse("$name no debe ser secundario", ChannelTaxonomy.detectSecondaryDial(name).isSecondary)
        }
    }

    @Test
    fun ordenaPrincipalesPlegaSecundariosSinDialesYOcultaOtrosMenorDeTres() {
        val entries = listOf(
            fixture("multi10", "Multicanal 10", "LIGA"),
            fixture("multi3", "Multicanal 3", "LIGA"),
            fixture("liga1", "Estadio Liga", "LIGA", order = 1L),
            fixture("arena2", "Multicanal 2", "DEPORTES", order = 2L),
            fixture("arena1", "Multicanal 1", "DEPORTES", order = 1L),
            fixture("multi4", "Multicanal 4", "DEPORTES"),
            fixture("f1", "Circuito F1", "MOTOR"),
            fixture("other1", "Infantil Norte", "INFANTIL"),
            fixture("other2", "Infantil Sur", "INFANTIL"),
        )
        val channels = entries.map { it.first }
        val sources = entries.map { it.second }

        val view = ChannelTaxonomy.buildChannelListView(
            channels = channels,
            sourcesForChannel = { id -> sources.filter { it.channelId == id } },
        )

        // 3 secundarios plegados: multi10, multi3, multi4
        assertEquals(3, view.hiddenSecondaryCount)
        assertFalse(view.isAutoExpanded)
        assertEquals(
            listOf("liga1", "f1", "arena1", "arena2", "other1", "other2"),
            view.visibleRows.map { it.channel.id },
        )

        // Otros con 2 canales (< 3) queda oculto en chips y hace fallback limpio a Todos
        assertFalse(view.categoryChips.any { it.filter == ChannelCategoryFilter.Category(ChannelCategory.Other) })
        val fallbackOther = ChannelTaxonomy.buildChannelListView(
            channels = channels,
            sourcesForChannel = { id -> sources.filter { it.channelId == id } },
            category = ChannelCategoryFilter.Category(ChannelCategory.Other),
        )
        assertEquals(ChannelCategoryFilter.All, fallbackOther.effectiveCategory)

        // Con 3 canales en Otros sí aparece el chip Otros
        val withThreeOther = entries + fixture("other3", "Infantil Este", "INFANTIL")
        val viewWithOther = ChannelTaxonomy.buildChannelListView(
            channels = withThreeOther.map { it.first },
            sourcesForChannel = { id -> withThreeOther.map { it.second }.filter { it.channelId == id } },
        )
        assertTrue(viewWithOther.categoryChips.any { it.filter == ChannelCategoryFilter.Category(ChannelCategory.Other) })

        // Favorito secundario nunca queda plegado y aparece en su chip Favoritos
        val favView = ChannelTaxonomy.buildChannelListView(
            channels = channels,
            sourcesForChannel = { id -> sources.filter { it.channelId == id } },
            favoriteChannelIds = setOf("multi4"),
            category = ChannelCategoryFilter.Favorites,
        )
        assertEquals(0, favView.hiddenSecondaryCount)
        assertEquals(listOf("multi4"), favView.visibleRows.map { it.channel.id })
        assertTrue(favView.categoryChips.any { it.filter == ChannelCategoryFilter.Favorites && it.count == 1 })

        // Canal activo secundario fuerza auto-expansión
        val activeSecondary = ChannelTaxonomy.buildChannelListView(
            channels = channels,
            sourcesForChannel = { id -> sources.filter { it.channelId == id } },
            activeChannelId = "multi4",
        )
        assertTrue(activeSecondary.isAutoExpanded)
        assertEquals(0, activeSecondary.hiddenSecondaryCount)
        assertTrue(activeSecondary.visibleRows.any { it.channel.id == "multi4" })

        // Copy del botón sin la palabra "diales"
        assertEquals("Mostrar 1 canal más", ChannelTaxonomy.secondaryToggleLabel(expanded = false, hiddenCount = 1))
        assertEquals("Mostrar 3 canales más", ChannelTaxonomy.secondaryToggleLabel(expanded = false, hiddenCount = 3))
        assertEquals("Mostrar menos canales", ChannelTaxonomy.secondaryToggleLabel(expanded = true, hiddenCount = 0))
    }

    @Test
    fun ordenEnMultideporteNoSeRompePorFavoritosYSubcategoriasSinTodos() {
        val entries = listOf(
            fixture("deporte2", "Arena Deportes 2", "DEPORTES", order = 2L),
            fixture("tennis", "Tennis Channel", "TENIS"),
            fixture("deporte1", "Arena Deportes 1", "DEPORTES", order = 1L),
            fixture("golf", "Club Golf", "DEPORTES", order = 3L),
            fixture("nbatv", "NBA TV", "BALONCESTO"),
            fixture("usa1", "Red Norte 1", "USA"),
        )
        val channels = entries.map { it.first }
        val sources = entries.map { it.second }

        val multiView = ChannelTaxonomy.buildChannelListView(
            channels = channels,
            sourcesForChannel = { id -> sources.filter { it.channelId == id } },
            favoriteChannelIds = setOf("deporte2"),
            category = ChannelCategoryFilter.Category(ChannelCategory.Multisport),
        )
        assertEquals(
            listOf("tennis", "deporte1", "deporte2", "golf"),
            multiView.visibleRows.map { it.channel.id },
        )
        assertEquals(
            listOf("tennis-golf", "other"),
            multiView.subcategoryOptions.map { it.key },
        )
        assertFalse(multiView.subcategoryOptions.any { it.label.equals("Todos", ignoreCase = true) })

        val tennisGolfOnly = ChannelTaxonomy.buildChannelListView(
            channels = channels,
            sourcesForChannel = { id -> sources.filter { it.channelId == id } },
            category = ChannelCategoryFilter.Category(ChannelCategory.Multisport),
            subcategory = "tennis-golf",
        )
        assertEquals(listOf("tennis", "golf"), tennisGolfOnly.visibleRows.map { it.channel.id })

        // Cero duplicados en Todos aunque NBA TV pertenezca a Baloncesto y USA
        val allView = ChannelTaxonomy.buildChannelListView(
            channels = channels,
            sourcesForChannel = { id -> sources.filter { it.channelId == id } },
        )
        assertEquals(channels.size, allView.visibleRows.size)
        assertEquals(channels.size, allView.visibleRows.map { it.channel.id }.toSet().size)
    }
}
