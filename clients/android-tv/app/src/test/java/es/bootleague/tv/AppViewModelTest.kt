package es.bootleague.tv

import android.app.Application
import android.content.Context
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
import es.bootleague.tv.update.MainDispatcherRule
import java.io.IOException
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
    fun redeemPairingAndSave_cancelacionDejaBusyFalseSinErrorFalso() = runBlocking {
        val server = MockWebServer()
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
        server.start()
        try {
            val app = ApplicationProvider.getApplicationContext<Application>()
            val vm = AppViewModel(app)
            vm.setConnectionAuthMode(ConnectionAuthMode.Pairing)
            vm.updateGatewayUrl(server.url("/").toString().trimEnd('/'))
            vm.updatePairingCode("123456")
            vm.redeemPairingAndSave()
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
    fun redeemPairingAndSave_falloDeCatalogoConservaTokenYBusyFalse() {
        val mainScheduler = TestCoroutineScheduler()
        val ioScheduler = TestCoroutineScheduler()
        val mainDispatcher = StandardTestDispatcher(mainScheduler)
        val ioDispatcher = StandardTestDispatcher(ioScheduler)
        Dispatchers.setMain(mainDispatcher)
        try {
            val app = ApplicationProvider.getApplicationContext<Application>()
            val vm = AppViewModel(app)
            vm.ioDispatcher = ioDispatcher
            vm.redeemPairingOverride = { _, _ -> "token-de-prueba" }
            vm.pairingCatalogCheckOverride = { _, _ -> throw IOException("sin red") }
            vm.setConnectionAuthMode(ConnectionAuthMode.Pairing)
            vm.updateGatewayUrl("http://127.0.0.1:8080")
            vm.updatePairingCode("123456")
            vm.redeemPairingAndSave()
            mainScheduler.advanceUntilIdle()
            ioScheduler.advanceUntilIdle()
            mainScheduler.advanceUntilIdle()
            ioScheduler.advanceUntilIdle()
            mainScheduler.advanceUntilIdle()

            val stored = app.getSharedPreferences("bootleague_connection", Context.MODE_PRIVATE)
            assertEquals("token-de-prueba", stored.getString("bearer_token", ""))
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
    fun redeemPairingAndSave_cancelacionDuranteCatalogoConservaTokenYBusyFalse() {
        val mainScheduler = TestCoroutineScheduler()
        val ioScheduler = TestCoroutineScheduler()
        val mainDispatcher = StandardTestDispatcher(mainScheduler)
        val ioDispatcher = StandardTestDispatcher(ioScheduler)
        Dispatchers.setMain(mainDispatcher)
        try {
            val app = ApplicationProvider.getApplicationContext<Application>()
            val vm = AppViewModel(app)
            vm.ioDispatcher = ioDispatcher
            val catalogHang = CompletableDeferred<Unit>()
            vm.redeemPairingOverride = { _, _ -> "token-de-prueba" }
            vm.pairingCatalogCheckOverride = { _, _ -> catalogHang.await() }
            vm.setConnectionAuthMode(ConnectionAuthMode.Pairing)
            vm.updateGatewayUrl("http://127.0.0.1:8080")
            vm.updatePairingCode("123456")
            vm.redeemPairingAndSave()
            mainScheduler.advanceUntilIdle()
            ioScheduler.advanceUntilIdle()
            mainScheduler.advanceUntilIdle()

            val stored = app.getSharedPreferences("bootleague_connection", Context.MODE_PRIVATE)
            assertEquals(
                "el token tiene que persistirse antes de comprobar el catálogo",
                "token-de-prueba",
                stored.getString("bearer_token", ""),
            )
            assertTrue(vm.connection.value.busy)

            vm.viewModelScope.coroutineContext.cancelChildren()
            mainScheduler.advanceUntilIdle()
            ioScheduler.advanceUntilIdle()
            mainScheduler.advanceUntilIdle()

            assertEquals("token-de-prueba", stored.getString("bearer_token", ""))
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
    fun redeemPairingAndSave_conservaUrlValidadaAunqueElInputCambieDuranteCatalogo() {
        val mainScheduler = TestCoroutineScheduler()
        val ioScheduler = TestCoroutineScheduler()
        val mainDispatcher = StandardTestDispatcher(mainScheduler)
        val ioDispatcher = StandardTestDispatcher(ioScheduler)
        Dispatchers.setMain(mainDispatcher)
        try {
            val app = ApplicationProvider.getApplicationContext<Application>()
            val vm = AppViewModel(app)
            vm.ioDispatcher = ioDispatcher
            val catalogHang = CompletableDeferred<Unit>()
            val catalogUrls = mutableListOf<String>()
            vm.redeemPairingOverride = { _, _ -> "token-de-prueba" }
            vm.pairingCatalogCheckOverride = { gatewayUrl, _ ->
                catalogUrls += gatewayUrl
                catalogHang.await()
            }
            vm.setConnectionAuthMode(ConnectionAuthMode.Pairing)
            vm.updateGatewayUrl("http://127.0.0.1:8080")
            vm.updatePairingCode("123456")
            vm.redeemPairingAndSave()
            mainScheduler.advanceUntilIdle()
            ioScheduler.advanceUntilIdle()
            mainScheduler.advanceUntilIdle()
            ioScheduler.advanceUntilIdle()
            mainScheduler.advanceUntilIdle()

            val stored = app.getSharedPreferences("bootleague_connection", Context.MODE_PRIVATE)
            assertEquals("token-de-prueba", stored.getString("bearer_token", ""))
            assertEquals("http://127.0.0.1:8080", stored.getString("gateway_url", ""))
            assertTrue(vm.connection.value.busy)
            assertEquals(listOf("http://127.0.0.1:8080"), catalogUrls)

            vm.updateGatewayUrl("http://192.168.1.50:9090")
            assertEquals("http://192.168.1.50:9090", vm.connection.value.gatewayUrl)

            catalogHang.complete(Unit)
            mainScheduler.advanceUntilIdle()
            ioScheduler.advanceUntilIdle()
            mainScheduler.advanceUntilIdle()
            ioScheduler.advanceUntilIdle()
            mainScheduler.advanceUntilIdle()

            assertEquals("http://127.0.0.1:8080", stored.getString("gateway_url", ""))
            assertEquals("token-de-prueba", stored.getString("bearer_token", ""))
            assertEquals("http://127.0.0.1:8080", vm.connection.value.gatewayUrl)
            assertEquals("token-de-prueba", vm.connection.value.token)
            assertFalse(
                "busy=${vm.connection.value.busy} status=${vm.connection.value.status}",
                vm.connection.value.busy,
            )
            assertEquals(AppScreen.Home, vm.screen.value)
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
    fun channelsForHome_respetaFavoritosOrderYPosicionOriginalDelCatalogo() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = AppViewModel(app)
        val chZ = es.bootleague.tv.domain.Channel(id = "ch-z", name = "Zeta", group = "Deportes")
        val chOrd2 = es.bootleague.tv.domain.Channel(id = "ch-ord2", name = "Canal 2", group = "Deportes", order = 2L)
        val chA = es.bootleague.tv.domain.Channel(id = "ch-a", name = "Alfa", group = "Deportes")
        val chOrd1 = es.bootleague.tv.domain.Channel(id = "ch-ord1", name = "Canal 1", group = "Deportes", order = 1L)
        val sources = listOf(chZ, chOrd2, chA, chOrd1).map { ch ->
            es.bootleague.tv.domain.Source(
                id = "src-${ch.id}",
                channelId = ch.id,
                acestreamId = "sintetico-${ch.id}",
                priority = 0,
            )
        }
        vm.setCatalogForTesting(
            es.bootleague.tv.domain.Catalog(
                channels = listOf(chZ, chOrd2, chA, chOrd1),
                sources = sources,
            ),
        )

        // Sin favoritos: primero order ascendente (1, 2), luego posición original (Zeta antes que Alfa)
        assertEquals(
            listOf("ch-ord1", "ch-ord2", "ch-z", "ch-a"),
            vm.channelsForHome().map { it.channel.id },
        )

        // Marcar Alfa como favorito lo sube al inicio y persiste localmente
        vm.toggleFavoriteChannel("ch-a")
        assertEquals(
            listOf("ch-a", "ch-ord1", "ch-ord2", "ch-z"),
            vm.channelsForHome().map { it.channel.id },
        )

        // Un favorito obsoleto no rompe la ordenación
        vm.toggleFavoriteChannel("canal-inexistente")
        assertEquals(
            listOf("ch-a", "ch-ord1", "ch-ord2", "ch-z"),
            vm.channelsForHome().map { it.channel.id },
        )

        // Modo edición de favoritos se apaga al cambiar a Agenda
        vm.toggleEditingFavorites()
        assertTrue(vm.home.value.editingFavorites)
        vm.selectHomeTab(HomeTab.Agenda)
        assertFalse(vm.home.value.editingFavorites)
    }
}
