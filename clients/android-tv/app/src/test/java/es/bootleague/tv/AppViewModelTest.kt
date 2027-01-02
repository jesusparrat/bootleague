package es.bootleague.tv

import android.app.Application
import android.content.Context
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
import es.bootleague.tv.domain.DeviceFlowStartResponse
import es.bootleague.tv.gateway.DeviceFlowPollOutcome
import es.bootleague.tv.prefs.ConnectionPreferences
import es.bootleague.tv.prefs.SecretCipher
import es.bootleague.tv.prefs.TestTokenCipherRule
import es.bootleague.tv.update.MainDispatcherRule
import java.io.IOException
import java.time.Instant
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestCoroutineScheduler
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [28])
@OptIn(ExperimentalCoroutinesApi::class)
class AppViewModelTest {
    @get:Rule
    val mainDispatcher = MainDispatcherRule()

    @get:Rule
    val tokenCipherRule = TestTokenCipherRule()

    @Before
    fun clearConnectionPrefs() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        app.getSharedPreferences("bootleague_connection", Context.MODE_PRIVATE)
            .edit()
            .clear()
            .commit()
        app.getSharedPreferences("bootleague_favorites", Context.MODE_PRIVATE)
            .edit()
            .clear()
            .commit()
    }

    @Test
    fun saveConnection_cancelacionDejaBusyFalseSinErrorFalso() {
        val mainScheduler = TestCoroutineScheduler()
        val ioScheduler = TestCoroutineScheduler()
        val mainDispatcher = StandardTestDispatcher(mainScheduler)
        val ioDispatcher = StandardTestDispatcher(ioScheduler)
        Dispatchers.setMain(mainDispatcher)
        try {
            val app = ApplicationProvider.getApplicationContext<Application>()
            val vm = AppViewModel(app)
            vm.ioDispatcher = ioDispatcher
            vm.setConnectionAuthMode(ConnectionAuthMode.Token)
            vm.updateGatewayUrl("http://127.0.0.1:8080")
            vm.updateToken("token-de-prueba")
            vm.saveConnection()
            mainScheduler.runCurrent()
            assertTrue(
                "saveConnection tiene que dejar busy mientras valida el token",
                vm.connection.value.busy,
            )
            vm.viewModelScope.coroutineContext.cancelChildren()
            mainScheduler.advanceUntilIdle()
            ioScheduler.advanceUntilIdle()
            mainScheduler.advanceUntilIdle()
            assertFalse(
                "busy=${vm.connection.value.busy} status=${vm.connection.value.status}",
                vm.connection.value.busy,
            )
            assertNull(vm.connection.value.status)
        } finally {
            Dispatchers.resetMain()
            Dispatchers.setMain(UnconfinedTestDispatcher())
        }
    }

    @Test
    fun testConnection_cancelacionDejaBusyFalseSinErrorFalso() = runBlocking {
        val server = MockWebServer()
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
        server.start()
        try {
            val app = ApplicationProvider.getApplicationContext<Application>()
            val vm = AppViewModel(app)
            vm.setConnectionAuthMode(ConnectionAuthMode.Token)
            vm.updateGatewayUrl(server.url("/").toString().trimEnd('/'))
            vm.updateToken("token-de-prueba")
            vm.testConnection()
            withTimeout(5_000) {
                while (!vm.connection.value.busy) {
                    delay(10)
                }
            }
            withContext(Dispatchers.IO) {
                server.takeRequest(5, TimeUnit.SECONDS)
            }
            vm.viewModelScope.coroutineContext.cancelChildren()
            withTimeout(5_000) {
                while (vm.connection.value.busy) {
                    delay(10)
                }
            }
            assertFalse(vm.connection.value.busy)
            assertNull(vm.connection.value.status)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun deviceFlowApproved_falloDeCatalogoConservaTokenYBusyFalse() {
        val mainScheduler = TestCoroutineScheduler()
        val ioScheduler = TestCoroutineScheduler()
        val mainDispatcher = StandardTestDispatcher(mainScheduler)
        val ioDispatcher = StandardTestDispatcher(ioScheduler)
        Dispatchers.setMain(mainDispatcher)
        try {
            val app = ApplicationProvider.getApplicationContext<Application>()
            val vm = AppViewModel(app)
            vm.ioDispatcher = ioDispatcher
            vm.clock = AppViewModel.Clock { Instant.parse("2026-12-29T01:00:00Z").toEpochMilli() }
            vm.deviceFlowPollDelayMsOverride = 0L
            vm.startDeviceFlowOverride = {
                DeviceFlowStartResponse("K7M9-P4X2", "secret-1", "2026-12-29T01:10:00Z", 600, 5)
            }
            vm.pollDeviceFlowOverride = { _, _ ->
                DeviceFlowPollOutcome.Approved("token-de-prueba", "TV Test")
            }
            vm.pairingCatalogCheckOverride = { _, _ -> throw IOException("sin red") }
            vm.updateGatewayUrl("http://127.0.0.1:8080")
            vm.startDeviceFlow()
            repeat(8) {
                mainScheduler.advanceUntilIdle()
                ioScheduler.advanceUntilIdle()
            }

            val stored = app.getSharedPreferences("bootleague_connection", Context.MODE_PRIVATE)
            assertNull("El token no debe guardarse en texto plano", stored.getString("bearer_token", null))
            val encrypted = stored.getString("bearer_token_enc", "")
            assertTrue(encrypted.orEmpty().startsWith("v1:"))
            assertFalse(encrypted.orEmpty().contains("token-de-prueba"))
            assertEquals("token-de-prueba", ConnectionPreferences(app).readToken())
            assertEquals("http://127.0.0.1:8080", stored.getString("gateway_url", ""))
            assertEquals("token-de-prueba", vm.connection.value.token)
            assertFalse(
                "busy=${vm.connection.value.busy} status=${vm.connection.value.status}",
                vm.connection.value.busy,
            )
            val status = vm.connection.value.status.orEmpty()
            assertTrue(status.contains("vinculado"))
            assertTrue(status.contains("guardado"))
            assertTrue(status.contains("catálogo"))
            assertEquals(AppScreen.Settings, vm.screen.value)
        } finally {
            Dispatchers.resetMain()
            Dispatchers.setMain(UnconfinedTestDispatcher())
        }
    }

    @Test
    fun deviceFlowApproved_cancelacionDuranteCatalogoConservaTokenYBusyFalse() {
        val mainScheduler = TestCoroutineScheduler()
        val ioScheduler = TestCoroutineScheduler()
        val mainDispatcher = StandardTestDispatcher(mainScheduler)
        val ioDispatcher = StandardTestDispatcher(ioScheduler)
        Dispatchers.setMain(mainDispatcher)
        try {
            val app = ApplicationProvider.getApplicationContext<Application>()
            val vm = AppViewModel(app)
            vm.ioDispatcher = ioDispatcher
            vm.clock = AppViewModel.Clock { Instant.parse("2026-12-29T01:00:00Z").toEpochMilli() }
            vm.deviceFlowPollDelayMsOverride = 0L
            val catalogHang = CompletableDeferred<Unit>()
            vm.startDeviceFlowOverride = {
                DeviceFlowStartResponse("K7M9-P4X2", "secret-2", "2026-12-29T01:10:00Z", 600, 5)
            }
            vm.pollDeviceFlowOverride = { _, _ ->
                DeviceFlowPollOutcome.Approved("token-de-prueba", "TV Test")
            }
            vm.pairingCatalogCheckOverride = { _, _ -> catalogHang.await() }
            vm.updateGatewayUrl("http://127.0.0.1:8080")
            vm.startDeviceFlow()
            repeat(6) {
                mainScheduler.advanceUntilIdle()
                ioScheduler.advanceUntilIdle()
            }

            val stored = app.getSharedPreferences("bootleague_connection", Context.MODE_PRIVATE)
            assertNull("El token no debe guardarse en texto plano", stored.getString("bearer_token", null))
            assertEquals(
                "el token tiene que persistirse cifrado antes de comprobar el catálogo",
                "token-de-prueba",
                ConnectionPreferences(app).readToken(),
            )
            assertTrue(vm.connection.value.busy)

            vm.viewModelScope.coroutineContext.cancelChildren()
            mainScheduler.advanceUntilIdle()
            ioScheduler.advanceUntilIdle()
            mainScheduler.advanceUntilIdle()

            assertNull(stored.getString("bearer_token", null))
            assertEquals("token-de-prueba", ConnectionPreferences(app).readToken())
            assertEquals("token-de-prueba", vm.connection.value.token)
            assertFalse(
                "busy=${vm.connection.value.busy} status=${vm.connection.value.status}",
                vm.connection.value.busy,
            )
            catalogHang.complete(Unit)
        } finally {
            Dispatchers.resetMain()
            Dispatchers.setMain(UnconfinedTestDispatcher())
        }
    }

    @Test
    fun unlinkDeviceYSaveConnection_invocanOnConnectionInvalidatedAntesDeCambiarCliente() {
        val mainScheduler = TestCoroutineScheduler()
        val ioScheduler = TestCoroutineScheduler()
        val mainDispatcher = StandardTestDispatcher(mainScheduler)
        val ioDispatcher = StandardTestDispatcher(ioScheduler)
        Dispatchers.setMain(mainDispatcher)
        try {
            val app = ApplicationProvider.getApplicationContext<Application>()
            val vm = AppViewModel(app)
            vm.ioDispatcher = ioDispatcher

            var invalidations = 0
            var clientWasPresentDuringUnlink = false
            vm.onConnectionInvalidated = {
                invalidations += 1
                clientWasPresentDuringUnlink = vm.hasSavedConnection()
            }

            vm.setConnectionAuthMode(ConnectionAuthMode.Token)
            vm.updateGatewayUrl("http://127.0.0.1:8080")
            vm.updateToken("token-uno")
            vm.saveConnection()
            mainScheduler.advanceUntilIdle()
            ioScheduler.advanceUntilIdle()
            mainScheduler.advanceUntilIdle()

            assertEquals(1, invalidations)
            assertTrue(vm.hasSavedConnection())

            vm.unlinkDevice()
            assertEquals(2, invalidations)
            assertTrue(
                "onConnectionInvalidated debe ejecutarse antes de borrar la conexion guardada",
                clientWasPresentDuringUnlink,
            )
            assertFalse(vm.hasSavedConnection())
            assertEquals(AppScreen.Settings, vm.screen.value)
        } finally {
            Dispatchers.resetMain()
            Dispatchers.setMain(UnconfinedTestDispatcher())
        }
    }

    @Test
    fun channelsForHome_respetaOrdenYFavoritosEnChipDedicado() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = AppViewModel(app)
        val chArena2 = es.bootleague.tv.domain.Channel(id = "arena2", name = "Arena 2", group = "DEPORTES", order = 2)
        val chTenis = es.bootleague.tv.domain.Channel(id = "tenis", name = "Pista Tenis", group = "TENIS")
        val chArena1 = es.bootleague.tv.domain.Channel(id = "arena1", name = "Arena 1", group = "DEPORTES", order = 1)
        val chMulti3 = es.bootleague.tv.domain.Channel(id = "multi3", name = "Eurosport 3", group = "EUROSPORT")
        val chLa1 = es.bootleague.tv.domain.Channel(id = "la1", name = "La 1", group = "TDT", section = "tdt")
        val sources = listOf(
            es.bootleague.tv.domain.Source(id = "s-a2", channelId = "arena2", acestreamId = "sintetico-a2"),
            es.bootleague.tv.domain.Source(id = "s-t", channelId = "tenis", acestreamId = "sintetico-t"),
            es.bootleague.tv.domain.Source(id = "s-a1", channelId = "arena1", acestreamId = "sintetico-a1"),
            es.bootleague.tv.domain.Source(id = "s-m3", channelId = "multi3", acestreamId = "sintetico-m3"),
            es.bootleague.tv.domain.Source(
                id = "s-la1",
                channelId = "la1",
                acestreamId = "",
                kind = "hls",
                hlsUrl = "https://tdt.ejemplo.test/la1.m3u8",
            ),
        )
        vm.setCatalogForTesting(
            es.bootleague.tv.domain.Catalog(
                channels = listOf(chArena2, chTenis, chArena1, chMulti3, chLa1),
                sources = sources,
            ),
        )

        // En Multideporte: Arena 1 (order 1) -> Arena 2 (order 2) -> Pista Tenis; Eurosport 3 queda plegado en Eurosport
        vm.selectChannelCategory(
            es.bootleague.tv.domain.ChannelCategoryFilter.Category(es.bootleague.tv.domain.ChannelCategory.Multisport),
        )
        assertEquals(listOf("arena1", "arena2", "tenis"), vm.channelsForHome().map { it.channel.id })
        vm.selectChannelCategory(
            es.bootleague.tv.domain.ChannelCategoryFilter.Category(es.bootleague.tv.domain.ChannelCategory.Eurosport),
        )
        assertEquals(1, vm.channelListView().hiddenSecondaryCount)
        vm.selectChannelCategory(
            es.bootleague.tv.domain.ChannelCategoryFilter.Category(es.bootleague.tv.domain.ChannelCategory.Multisport),
        )

        // Marcar Arena 1 como favorito NO rompe el orden consecutivo en Multideporte
        vm.toggleFavoriteChannel("arena1")
        assertEquals(listOf("arena1", "arena2", "tenis"), vm.channelsForHome().map { it.channel.id })

        // Favoritos vive en su chip dedicado
        vm.selectChannelCategory(es.bootleague.tv.domain.ChannelCategoryFilter.Favorites)
        assertEquals(listOf("arena1"), vm.channelsForHome().map { it.channel.id })

        // Al quitar el último favorito vuelve limpiamente a Todos (incluyendo TDT HLS directo)
        vm.toggleFavoriteChannel("arena1")
        assertEquals(es.bootleague.tv.domain.ChannelCategoryFilter.All, vm.home.value.selectedChannelCategory)
        assertTrue(vm.channelsForHome().any { it.channel.id == "la1" })

        // Modo edición de favoritos se apaga al cambiar a Agenda
        vm.toggleEditingFavorites()
        assertTrue(vm.home.value.editingFavorites)
        vm.selectHomeTab(HomeTab.Agenda)
        assertFalse(vm.home.value.editingFavorites)
    }

    @Test
    fun matchedChannels_filtraUnicamenteCanalesConFuenteReproducibleYNoRobaFocoEnFiltros() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = AppViewModel(app)
        val playableHls = es.bootleague.tv.domain.Channel(
            id = "ch-tdp",
            name = "Teledeporte",
            group = "TDT",
            broadcaster = "Teledeporte",
            sports = listOf("tennis"),
        )
        val unplayable = es.bootleague.tv.domain.Channel(
            id = "ch-empty",
            name = "Canal Sin Fuente",
            group = "TENIS",
            broadcaster = "Teledeporte",
            sports = listOf("tennis"),
        )
        val unsafeHls = es.bootleague.tv.domain.Channel(
            id = "ch-unsafe",
            name = "Canal Inseguro",
            group = "TENIS",
            broadcaster = "Teledeporte",
            sports = listOf("tennis"),
        )
        val event = es.bootleague.tv.domain.AgendaEvent(
            id = "ev-1",
            sport = "tennis",
            competition = "ATP",
            title = "Final",
            startsAt = "2026-12-30T18:00:00Z",
            timeKnown = true,
            broadcasters = listOf("Teledeporte"),
            confidence = "confirmed",
        )
        vm.setCatalogForTesting(
            es.bootleague.tv.domain.Catalog(
                channels = listOf(playableHls, unplayable, unsafeHls),
                sources = listOf(
                    es.bootleague.tv.domain.Source(
                        id = "src-tdp",
                        channelId = "ch-tdp",
                        acestreamId = "",
                        kind = "hls",
                        hlsUrl = "https://rtve.ejemplo.test/tdp.m3u8",
                    ),
                    es.bootleague.tv.domain.Source(
                        id = "src-unsafe",
                        channelId = "ch-unsafe",
                        acestreamId = "",
                        kind = "hls",
                        hlsUrl = "http://inseguro.ejemplo.test/live.m3u8",
                    ),
                ),
            ),
        )

        assertEquals(listOf("ch-tdp"), vm.matchedChannels(event).map { it.id })

        // HomeFocusResolver.shouldRestoreChannelFocus: enfoca una vez y no roba foco al pulsar chips
        assertTrue(HomeFocusResolver.shouldRestoreChannelFocus(null, null, didInitialFocus = false))
        assertFalse(HomeFocusResolver.shouldRestoreChannelFocus(null, null, didInitialFocus = true))
        val target = HomeFocusTarget.ChannelCard("ch-tdp")
        assertTrue(HomeFocusResolver.shouldRestoreChannelFocus(target, null, didInitialFocus = true))
        assertFalse(HomeFocusResolver.shouldRestoreChannelFocus(target, target, didInitialFocus = true))
    }

    @Test
    fun onCleared_cierraElCacheHttpCompartido() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = AppViewModel(app)
        val cache = vm.httpCacheForTesting()
        assertTrue("sharedHttpClient debe tener Cache configurado", cache != null)
        cache!!.initialize()
        assertFalse("El Cache HTTP debe estar abierto antes de onCleared()", cache.isClosed)

        vm.clearForTesting()

        assertTrue("El Cache HTTP debe marcarse cerrado tras onCleared()", cache.isClosed)
        var threwOnFlushAfterClose = false
        try {
            cache.flush()
        } catch (_: IllegalStateException) {
            threwOnFlushAfterClose = true
        }
        assertTrue("El Cache HTTP debe rechazar operaciones tras onCleared()", threwOnFlushAfterClose)
    }

    @Test
    fun saveConnection_fallaCerradoSiKeystoreNoPuedeCifrar() {
        val mainScheduler = TestCoroutineScheduler()
        val ioScheduler = TestCoroutineScheduler()
        val mainDispatcher = StandardTestDispatcher(mainScheduler)
        val ioDispatcher = StandardTestDispatcher(ioScheduler)
        Dispatchers.setMain(mainDispatcher)
        ConnectionPreferences.setDefaultCipherFactoryForTesting {
            object : SecretCipher {
                override fun encrypt(plaintext: String): String? = null
                override fun decrypt(ciphertext: String): String? = null
            }
        }
        try {
            val app = ApplicationProvider.getApplicationContext<Application>()
            val vm = AppViewModel(app)
            vm.ioDispatcher = ioDispatcher
            vm.setConnectionAuthMode(ConnectionAuthMode.Token)
            vm.updateGatewayUrl("http://127.0.0.1:8080")
            vm.updateToken("token-secreto-sin-cifrar")
            vm.saveConnection()
            mainScheduler.advanceUntilIdle()
            ioScheduler.advanceUntilIdle()
            mainScheduler.advanceUntilIdle()

            val stored = app.getSharedPreferences("bootleague_connection", Context.MODE_PRIVATE)
            assertFalse(vm.hasSavedConnection())
            assertEquals(AppScreen.Settings, vm.screen.value)
            assertFalse(vm.connection.value.busy)
            assertEquals(AppViewModel.TOKEN_STORAGE_ERROR_MESSAGE, vm.connection.value.status)
            assertNull(stored.getString("bearer_token", null))
            assertNull(stored.getString("bearer_token_enc", null))
        } finally {
            ConnectionPreferences.setDefaultCipherFactoryForTesting { tokenCipherRule.cipher }
            Dispatchers.resetMain()
            Dispatchers.setMain(UnconfinedTestDispatcher())
        }
    }

    @Test
    fun unlinkDevice_llamaLogoutConBearerAntesDeBorrarPrefs() = runBlocking {
        val server = MockWebServer()
        server.enqueue(
            MockResponse()
                .setBody("""{"version":1,"channels":[],"sources":[],"events":[]}""")
                .setHeader("Content-Type", "application/json"),
        )
        server.enqueue(
            MockResponse()
                .setBody("""{"events":[]}""")
                .setHeader("Content-Type", "application/json"),
        )
        server.enqueue(MockResponse().setBody("""{"ok":true}""").setHeader("Content-Type", "application/json"))
        server.start()
        try {
            val app = ApplicationProvider.getApplicationContext<Application>()
            val vm = AppViewModel(app)
            val gatewayUrl = server.url("/").toString().trimEnd('/')
            vm.setConnectionAuthMode(ConnectionAuthMode.Token)
            vm.updateGatewayUrl(gatewayUrl)
            vm.updateToken("token-lector-tv")
            vm.saveConnection()
            withTimeout(5_000) {
                while (!vm.hasSavedConnection()) {
                    delay(10)
                }
            }

            val catalogRequest = withContext(Dispatchers.IO) {
                server.takeRequest(5, TimeUnit.SECONDS)
            }
            assertTrue(catalogRequest != null)
            assertEquals("GET", catalogRequest!!.method)
            assertEquals("/v1/catalog", catalogRequest.path)

            val eventsRequest = withContext(Dispatchers.IO) {
                server.takeRequest(5, TimeUnit.SECONDS)
            }
            assertTrue(eventsRequest != null)
            assertEquals("GET", eventsRequest!!.method)
            assertEquals("/v1/events", eventsRequest.path)

            vm.unlinkDevice()
            assertFalse(vm.hasSavedConnection())
            assertEquals(AppScreen.Settings, vm.screen.value)

            val recorded = withContext(Dispatchers.IO) {
                server.takeRequest(5, TimeUnit.SECONDS)
            }
            assertTrue(recorded != null)
            assertEquals("POST", recorded!!.method)
            assertEquals("/v1/auth/logout", recorded.path)
            assertEquals("Bearer token-lector-tv", recorded.getHeader("Authorization"))
        } finally {
            vmClear(appContext())
            server.shutdown()
        }
    }

    @Test
    fun unlinkDevice_falloDeRedNoImpideElBorradoLocal() = runBlocking {
        val server = MockWebServer()
        server.start()
        val gatewayUrl = server.url("/").toString().trimEnd('/')
        server.shutdown()
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = AppViewModel(app)
        vm.setConnectionAuthMode(ConnectionAuthMode.Token)
        vm.updateGatewayUrl(gatewayUrl)
        vm.updateToken("token-lector-tv")
        vm.saveConnection()
        withTimeout(5_000) {
            while (!vm.hasSavedConnection()) {
                delay(10)
            }
        }

        vm.unlinkDevice()
        assertFalse(vm.hasSavedConnection())
        assertEquals(AppScreen.Settings, vm.screen.value)
        assertEquals("", vm.connection.value.token)
        vmClear(app)
    }

    private fun appContext(): Application = ApplicationProvider.getApplicationContext()

    private fun vmClear(app: Application) {
        app.getSharedPreferences("bootleague_connection", Context.MODE_PRIVATE)
            .edit()
            .clear()
            .commit()
    }
}
