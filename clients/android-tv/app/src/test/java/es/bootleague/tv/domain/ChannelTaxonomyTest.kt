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
    fun clasificaCategoriasSeparaEurosportYUsaSacaMarcasPremiumDeTdtYSoportaMultiCategoria() {
        val cases = listOf(
            Triple(fixture("c1", "M+ LaLigaTV", "LIGA").first, ChannelCategory.Football, listOf(ChannelCategory.Football)),
            Triple(fixture("c2", "M+ Liga De Campeones", "LIGA DE CAMPEONES").first, ChannelCategory.Football, listOf(ChannelCategory.Football)),
            Triple(fixture("c3", "DAZN 1", "DAZN").first, ChannelCategory.Football, listOf(ChannelCategory.Football, ChannelCategory.Multisport)),
            Triple(fixture("c4", "DAZN 2", "DAZN").first, ChannelCategory.Football, listOf(ChannelCategory.Football, ChannelCategory.Multisport)),
            Triple(fixture("c5", "DAZN F1", "DAZN").first, ChannelCategory.Motor, listOf(ChannelCategory.Motor)),
            Triple(fixture("c6", "DAZN MotoGP", "MOTOR").first, ChannelCategory.Motor, listOf(ChannelCategory.Motor)),
            Triple(fixture("c7", "M+ Baloncesto", "BALONCESTO").first, ChannelCategory.Basketball, listOf(ChannelCategory.Basketball)),
            Triple(fixture("c8", "NBA TV", "BALONCESTO").first, ChannelCategory.Basketball, listOf(ChannelCategory.Basketball, ChannelCategory.Usa)),
            Triple(fixture("c8b", "NBA ESPN", "BALONCESTO").first, ChannelCategory.Basketball, listOf(ChannelCategory.Basketball, ChannelCategory.Usa)),
            Triple(fixture("c9", "Eurosport 1", "Eurosport").first, ChannelCategory.Eurosport, listOf(ChannelCategory.Eurosport)),
            Triple(fixture("c10", "Eurosport 4K", "Eurosport").first, ChannelCategory.Eurosport, listOf(ChannelCategory.Eurosport)),
            Triple(fixture("c11", "Tennis Channel", "TENIS").first, ChannelCategory.Multisport, listOf(ChannelCategory.Multisport)),
            Triple(fixture("c12", "M+ #Vamos", "TDT", section = "tdt").first, ChannelCategory.Multisport, listOf(ChannelCategory.Multisport)),
            Triple(fixture("c13", "M+ Golf", "TDT", section = "tdt").first, ChannelCategory.Multisport, listOf(ChannelCategory.Multisport)),
            Triple(fixture("c14", "Movistar +", "TDT", section = "tdt").first, ChannelCategory.Multisport, listOf(ChannelCategory.Multisport)),
            Triple(fixture("c14b", "ESPN 1", "USA").first, ChannelCategory.Usa, listOf(ChannelCategory.Usa)),
            Triple(fixture("c14c", "Fox Sports 1", "USA").first, ChannelCategory.Usa, listOf(ChannelCategory.Usa)),
            Triple(fixture("c14d", "Sport TV 2", "DEPORTES").first, ChannelCategory.Usa, listOf(ChannelCategory.Usa)),
            Triple(fixture("c14e", "DAZN 1 Italia", "ITALIA").first, ChannelCategory.Football, listOf(ChannelCategory.Football, ChannelCategory.Usa)),
            Triple(fixture("c14f", "Sky Sports LaLiga", "UK").first, ChannelCategory.Football, listOf(ChannelCategory.Football, ChannelCategory.Usa)),
            Triple(fixture("c14g", "beIN Sports 1", "INT").first, ChannelCategory.Football, listOf(ChannelCategory.Football, ChannelCategory.Usa)),
            Triple(fixture("c15", "La 1", "TDT", section = "tdt").first, ChannelCategory.Tdt, listOf(ChannelCategory.Tdt)),
            Triple(fixture("c16", "Teledeporte", "TDT", section = "tdt").first, ChannelCategory.Tdt, listOf(ChannelCategory.Tdt)),
            Triple(fixture("c17", "Telecinco", "TDT", section = "tdt").first, ChannelCategory.Tdt, listOf(ChannelCategory.Tdt)),
            Triple(fixture("c18", "Disney Junior", "MOVISTAR").first, ChannelCategory.Other, listOf(ChannelCategory.Other)),
        )

        for ((channel, expectedCategory, expectedCategories) in cases) {
            val cls = ChannelTaxonomy.classifyChannel(channel)
            assertEquals("Categoría inesperada para ${channel.name}", expectedCategory, cls.category)
            assertEquals("Multi-categorías inesperadas para ${channel.name}", expectedCategories, cls.categories)
        }
    }

    @Test
    fun limitaTdtAllowlistExclusivamenteALosSieteCanalesDelInventarioYRechazaMarcasDePago() {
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
            "La 2",
            "TDP",
            "Antena 3",
            "Cuatro",
            "La Sexta",
            "Gol Play",
            "Telemadrid",
            "TV3",
            "Canal Sur",
        )) {
            val ch = fixture("tdt-no-$name", name, "TDT", section = "tdt").first
            assertNotEquals("$name no debe entrar en TDT", ChannelCategory.Tdt, ChannelTaxonomy.classifyChannel(ch).category)
        }

        for (name in listOf(
            "M+ #Vamos",
            "M+ Vamos 2",
            "M+ Vamos 3",
            "M+ Golf",
            "M+ Golf 2",
            "Movistar +",
        )) {
            val ch = fixture("tdt-pay-$name", name, "TDT", section = "tdt").first
            assertEquals("$name debe ir a Multideporte", ChannelCategory.Multisport, ChannelTaxonomy.classifyChannel(ch).category)
        }
    }

    @Test
    fun detectaSecundariosPorLasNueveReglasYMantieneFailOpenEnPrincipalesY4k() {
        assertEquals(9, ChannelTaxonomy.SECONDARY_DIAL_RULES.size)

        for (name in listOf(
            "LaLiga Hypermotion M2",
            "LaLiga Hypermotion 3",
            "LaLiga Hypermotion 10",
            "M+ LaLigaTV 3",
            "M+ LaLiga 4",
            "DAZN LaLiga 3",
            "M+ Liga De Campeones 4",
            "M+ Liga De Campeones 6",
            "M+ Deportes 3",
            "M+ Deportes 8",
            "M+ Vamos 2",
            "M+ Golf 2",
            "DAZN Baloncesto 3",
            "M+ Baloncesto 3",
            "Eurosport 3",
        )) {
            assertTrue("$name debe ser secundario", ChannelTaxonomy.detectSecondaryDial(name).isSecondary)
        }

        for (name in listOf(
            "M+ LaLigaTV",
            "M+ LaLigaTV 2",
            "DAZN LaLiga",
            "DAZN LaLiga 2",
            "LaLiga Hypermotion",
            "M+ Liga De Campeones",
            "M+ Liga De Campeones 2",
            "M+ Liga De Campeones 3",
            "DAZN 1",
            "DAZN 2",
            "M+ Deportes",
            "M+ Deportes 2",
            "DAZN Baloncesto 2",
            "Eurosport 1",
            "Eurosport 2",
            "Eurosport 4K",
            "DAZN F1 4K",
            "Canal Local 2",
            "Canal Deportivo 7",
        )) {
            assertFalse("$name no debe ser secundario", ChannelTaxonomy.detectSecondaryDial(name).isSecondary)
        }
    }

    @Test
    fun ordenaConsecutivoPorMarcaPlegaSecundariosSinDialesYOcultaOtrosMenorDeTres() {
        val entries = listOf(
            fixture("hyp10", "LaLiga Hypermotion 10", "LIGA"),
            fixture("hypm2", "LaLiga Hypermotion M2", "LIGA"),
            fixture("mliga", "M+ LaLigaTV", "LIGA"),
            fixture("dazn2", "DAZN 2", "DAZN"),
            fixture("dazn1", "DAZN 1", "DAZN"),
            fixture("eu4k", "Eurosport 4K", "Eurosport"),
            fixture("eu2", "Eurosport 2", "Eurosport"),
            fixture("eu1", "Eurosport 1", "Eurosport"),
            fixture("mdep4", "M+ Deportes 4", "DEPORTES"),
            fixture("f1", "DAZN F1", "DAZN"),
            fixture("other1", "Disney Junior", "INFANTIL"),
            fixture("other2", "Clan TV", "INFANTIL"),
        )
        val channels = entries.map { it.first }
        val sources = entries.map { it.second }

        val view = ChannelTaxonomy.buildChannelListView(
            channels = channels,
            sourcesForChannel = { id -> sources.filter { it.channelId == id } },
        )

        // 3 secundarios plegados: hyp10, hypm2, mdep4
        assertEquals(3, view.hiddenSecondaryCount)
        assertFalse(view.isAutoExpanded)
        assertEquals(
            listOf("mliga", "dazn1", "dazn2", "f1", "eu1", "eu2", "eu4k", "other1", "other2"),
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
        val withThreeOther = entries + fixture("other3", "Baby TV", "INFANTIL")
        val viewWithOther = ChannelTaxonomy.buildChannelListView(
            channels = withThreeOther.map { it.first },
            sourcesForChannel = { id -> withThreeOther.map { it.second }.filter { it.channelId == id } },
        )
        assertTrue(viewWithOther.categoryChips.any { it.filter == ChannelCategoryFilter.Category(ChannelCategory.Other) })

        // Favorito secundario nunca queda plegado y aparece en su chip Favoritos
        val favView = ChannelTaxonomy.buildChannelListView(
            channels = channels,
            sourcesForChannel = { id -> sources.filter { it.channelId == id } },
            favoriteChannelIds = setOf("mdep4"),
            category = ChannelCategoryFilter.Favorites,
        )
        assertEquals(0, favView.hiddenSecondaryCount)
        assertEquals(listOf("mdep4"), favView.visibleRows.map { it.channel.id })
        assertTrue(favView.categoryChips.any { it.filter == ChannelCategoryFilter.Favorites && it.count == 1 })

        // Canal activo secundario fuerza auto-expansión
        val activeSecondary = ChannelTaxonomy.buildChannelListView(
            channels = channels,
            sourcesForChannel = { id -> sources.filter { it.channelId == id } },
            activeChannelId = "mdep4",
        )
        assertTrue(activeSecondary.isAutoExpanded)
        assertEquals(0, activeSecondary.hiddenSecondaryCount)
        assertTrue(activeSecondary.visibleRows.any { it.channel.id == "mdep4" })

        // Copy del botón sin la palabra "diales"
        assertEquals("Mostrar 1 canal más", ChannelTaxonomy.secondaryToggleLabel(expanded = false, hiddenCount = 1))
        assertEquals("Mostrar 3 canales más", ChannelTaxonomy.secondaryToggleLabel(expanded = false, hiddenCount = 3))
        assertEquals("Mostrar menos canales", ChannelTaxonomy.secondaryToggleLabel(expanded = true, hiddenCount = 0))
    }

    @Test
    fun ordenConsecutivoPorMarcaEnMultideporteNoSeRompePorFavoritosYSubcategoriasSinTodos() {
        val entries = listOf(
            fixture("dazn4", "DAZN 4", "DAZN"),
            fixture("tennis", "Tennis Channel", "TENIS"),
            fixture("mdep2", "M+ Deportes 2", "DEPORTES"),
            fixture("dazn1", "DAZN 1", "DAZN"),
            fixture("golf", "M+ Golf", "DEPORTES"),
            fixture("mplus", "Movistar +", "DEPORTES"),
            fixture("dazn3", "DAZN 3", "DAZN"),
            fixture("vamos", "M+ #Vamos", "DEPORTES"),
            fixture("skytennis", "Sky Sport Tennis", "TENIS"),
            fixture("mdep1", "M+ Deportes", "DEPORTES"),
            fixture("dazn2", "DAZN 2", "DAZN"),
        )
        val channels = entries.map { it.first }
        val sources = entries.map { it.second }

        val brandView = ChannelTaxonomy.buildChannelListView(
            channels = channels,
            sourcesForChannel = { id -> sources.filter { it.channelId == id } },
            favoriteChannelIds = setOf("dazn1"),
            category = ChannelCategoryFilter.Category(ChannelCategory.Multisport),
        )
        assertEquals(
            listOf("mplus", "vamos", "mdep1", "mdep2", "dazn1", "dazn2", "dazn3", "dazn4", "tennis", "skytennis", "golf"),
            brandView.visibleRows.map { it.channel.id },
        )
        assertEquals(
            listOf("movistar", "dazn", "tennis-golf"),
            brandView.subcategoryOptions.map { it.key },
        )
        assertFalse(brandView.subcategoryOptions.any { it.label.equals("Todos", ignoreCase = true) })

        val daznOnly = ChannelTaxonomy.buildChannelListView(
            channels = channels,
            sourcesForChannel = { id -> sources.filter { it.channelId == id } },
            category = ChannelCategoryFilter.Category(ChannelCategory.Multisport),
            subcategory = "dazn",
        )
        assertEquals(listOf("dazn1", "dazn2", "dazn3", "dazn4"), daznOnly.visibleRows.map { it.channel.id })

        // Cero duplicados en Todos aunque DAZN 1-4 pertenezcan a Fútbol y Multideporte
        val allView = ChannelTaxonomy.buildChannelListView(
            channels = channels,
            sourcesForChannel = { id -> sources.filter { it.channelId == id } },
        )
        assertEquals(channels.size, allView.visibleRows.size)
        assertEquals(channels.size, allView.visibleRows.map { it.channel.id }.toSet().size)
    }
}
