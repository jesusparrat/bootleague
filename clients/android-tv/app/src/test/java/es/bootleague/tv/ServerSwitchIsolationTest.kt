package es.bootleague.tv

import android.app.Application
import android.content.Context
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
import es.bootleague.tv.domain.DeviceFlowStartResponse
import es.bootleague.tv.gateway.DeviceFlowPollOutcome
import es.bootleague.tv.prefs.TestTokenCipherRule
import es.bootleague.tv.update.MainDispatcherRule
import java.net.InetAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestCoroutineScheduler
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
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
class ServerSwitchIsolationTest {
    @get:Rule
    val mainDispatcher = MainDispatcherRule()

    @get:Rule
    val tokenCipherRule = TestTokenCipherRule()

    @Before
    fun clearPrefs() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        app.getSharedPreferences("bootleague_connection", Context.MODE_PRIVATE).edit().clear().commit()
        app.getSharedPreferences("bootleague_favorites", Context.MODE_PRIVATE).edit().clear().commit()
    }

    @Test
    fun editarUrlAOtroOrigenLimpiaTokenYEvitaFugaEnTestConnection() = runBlocking {
        val serverA = MockWebServer()
        val serverB = MockWebServer()
        serverA.enqueue(MockResponse().setResponseCode(200).setBody("""{"version":1,"channels":[],"sources":[],"events":[]}"""))
        serverA.enqueue(MockResponse().setResponseCode(200).setBody("""{"events":[]}"""))
        serverB.enqueue(MockResponse().setResponseCode(200).setBody("""{"version":1,"channels":[],"sources":[],"events":[]}"""))
        serverA.start(InetAddress.getLoopbackAddress(), 0)
        serverB.start(InetAddress.getLoopbackAddress(), 0)
        val urlA = serverA.url("/").toString().trimEnd('/')
        val urlB = serverB.url("/").toString().trimEnd('/')
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = AppViewModel(app)
        try {
            vm.setConnectionAuthMode(ConnectionAuthMode.Token)
            vm.updateGatewayUrl(urlA)
            vm.updateToken("secret-token-A")
            vm.saveConnection()
            withTimeout(5_000) {
                while (!vm.hasSavedConnection() || vm.screen.value != AppScreen.Home) {
                    delay(10)
                }
            }
            // Cambiar la URL a un servidor distinto borra inmediatamente el token en memoria.
            vm.openSettings()
            vm.updateGatewayUrl(urlB)
            assertEquals("", vm.connection.value.token)

            // Probar conexión contra B no debe enviar ningún request con secret-token-A.
            vm.testConnection()
            withTimeout(5_000) {
                while (vm.connection.value.busy || vm.connection.value.status == null) {
                    delay(10)
                }
            }
            assertEquals(0, serverB.requestCount)
            assertTrue(vm.connection.value.status.orEmpty().contains("clave", ignoreCase = true))
        } finally {
            vm.viewModelScope.cancel()
            serverA.shutdown()
            serverB.shutdown()
        }
    }

    @Test
    fun mismoOrigenNormalizadoConservaTokenYPuertoDistintoLoLimpia() {
        val scheduler = TestCoroutineScheduler()
        val dispatcher = StandardTestDispatcher(scheduler)
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = AppViewModel(app)
        vm.ioDispatcher = dispatcher
        try {
            vm.setConnectionAuthMode(ConnectionAuthMode.Token)
            vm.updateGatewayUrl("https://tv.example.com")
            vm.updateToken("token-origen-a")
            assertEquals("token-origen-a", vm.connection.value.token)

            // Mismo origen: mayúsculas, puerto por defecto :443 y barra final.
            vm.updateGatewayUrl("https://TV.EXAMPLE.COM:443/")
            assertEquals("token-origen-a", vm.connection.value.token)

            // Puerto distinto -> origen distinto -> invalida token en memoria.
            vm.updateGatewayUrl("https://tv.example.com:8443")
            assertEquals("", vm.connection.value.token)
        } finally {
            vm.viewModelScope.cancel()
            scheduler.runCurrent()
        }
    }

    @Test
    fun switchServerInvalidaReproduccionDeviceFlowPrefsYClienteAntesDeLimpiar() {
        val serverA = MockWebServer()
        serverA.enqueue(MockResponse().setResponseCode(200).setBody("""{"version":1,"channels":[],"sources":[],"events":[]}"""))
        serverA.enqueue(MockResponse().setResponseCode(200).setBody("""{"events":[]}"""))
        serverA.start(InetAddress.getLoopbackAddress(), 0)
        val urlA = serverA.url("/").toString().trimEnd('/')
        val scheduler = TestCoroutineScheduler()
        val dispatcher = StandardTestDispatcher(scheduler)
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = AppViewModel(app)
        vm.ioDispatcher = dispatcher
        val pendingStart = CompletableDeferred<DeviceFlowStartResponse>()
        vm.startDeviceFlowOverride = { pendingStart.await() }
        var pollCalls = 0
        vm.pollDeviceFlowOverride = { _, _ ->
            pollCalls += 1
            DeviceFlowPollOutcome.Pending("2026-12-29T01:10:00Z", 5)
        }

        try {
            // Configura primero una conexión guardada contra servidor local de prueba.
            vm.setConnectionAuthMode(ConnectionAuthMode.Token)
            vm.updateGatewayUrl(urlA)
            vm.updateToken("token-viejo")
            vm.saveConnection()
            scheduler.runCurrent()
            assertTrue(vm.hasSavedConnection())

            var invalidations = 0
            var hadSavedConnectionAtInvalidation = false
            var hadClientAtInvalidation = false
            vm.onConnectionInvalidated = {
                invalidations += 1
                hadSavedConnectionAtInvalidation = vm.hasSavedConnection()
                hadClientAtInvalidation = vm.clientOrNull() != null
            }

            vm.openSettings()
            vm.startDeviceFlow()
            scheduler.runCurrent()
            assertTrue(vm.connection.value.busy)

            vm.switchServer("https://nuevo.example.com:8443/")
            scheduler.runCurrent()

            assertEquals(1, invalidations)
            assertTrue("onConnectionInvalidated debe ejecutarse antes de borrar prefs", hadSavedConnectionAtInvalidation)
            assertTrue("onConnectionInvalidated debe ejecutarse antes de anular client", hadClientAtInvalidation)
            assertFalse(vm.hasSavedConnection())
            assertNull(vm.clientOrNull())
            assertNull(vm.home.value.catalog)
            assertEquals("https://nuevo.example.com:8443", vm.connection.value.gatewayUrl)
            assertEquals("", vm.connection.value.token)
            assertEquals(ConnectionAuthMode.DeviceFlow, vm.connection.value.authMode)
            assertEquals(AppScreen.Settings, vm.screen.value)
            assertFalse(vm.connection.value.busy)

            // Respuesta tardía de /start del servidor anterior debe ignorarse.
            pendingStart.complete(
                DeviceFlowStartResponse("OLD1-CODE", "stale", "2026-12-29T01:10:00Z", 600, 5),
            )
            scheduler.runCurrent()
            assertEquals(0, pollCalls)
            assertNull(vm.connection.value.deviceFlow.userCode)
        } finally {
            pendingStart.cancel()
            vm.cancelDeviceFlow()
            vm.viewModelScope.cancel()
            scheduler.runCurrent()
            serverA.shutdown()
        }
    }

    @Test
    fun respuestaTardiaDeReloadHomeDelServidorAnteriorSeIgnoraTrasSwitchServer() = runBlocking {
        val requestArrived = CountDownLatch(1)
        val releaseResponse = CountDownLatch(1)
        val serverA = MockWebServer()
        serverA.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                if (request.path == "/v1/catalog") {
                    requestArrived.countDown()
                    releaseResponse.await(5, TimeUnit.SECONDS)
                    return MockResponse()
                        .setResponseCode(200)
                        .setBody(
                            """
                            {
                              "version": 1,
                              "channels": [{"id": "ch-old", "name": "Canal Servidor A", "group": "Deportes"}],
                              "sources": [],
                              "events": []
                            }
                            """.trimIndent(),
                        )
                }
                return MockResponse().setResponseCode(200).setBody("""{"events":[]}""")
            }
        }
        serverA.start(InetAddress.getLoopbackAddress(), 0)
        val urlA = serverA.url("/").toString().trimEnd('/')
        val app = ApplicationProvider.getApplicationContext<Application>()
        app.getSharedPreferences("bootleague_connection", Context.MODE_PRIVATE)
            .edit()
            .putString("gateway_url", urlA)
            .putString("bearer_token", "token-A")
            .commit()
        val vm = AppViewModel(app)
        try {
            val arrived = withContext(Dispatchers.IO) {
                requestArrived.await(5, TimeUnit.SECONDS)
            }
            assertTrue("reloadHome debía llegar al servidor A", arrived)

            // Cambiamos de servidor mientras /v1/catalog de A sigue en vuelo.
            vm.switchServer("https://servidor-b.example.com")
            releaseResponse.countDown()
            delay(200)

            assertNull(
                "El catálogo tardío del servidor A no debe sobreescribir el estado tras cambiar a B",
                vm.home.value.catalog,
            )
            assertFalse(vm.home.value.loading)
        } finally {
            releaseResponse.countDown()
            vm.viewModelScope.cancel()
            serverA.shutdown()
        }
    }

    @Test
    fun cambiarDeServidorAUnNuevoTokenUsaClienteNuevoYSoloEnviaTokenDeBAlServidorB() = runBlocking {
        val serverA = MockWebServer()
        val serverB = MockWebServer()
        serverA.enqueue(MockResponse().setResponseCode(200).setBody("""{"version":1,"channels":[],"sources":[],"events":[]}"""))
        serverA.enqueue(MockResponse().setResponseCode(200).setBody("""{"events":[]}"""))
        serverB.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"version":1,"channels":[{"id":"ch-b","name":"Canal B","group":"Deportes"}],"sources":[],"events":[]}"""),
        )
        serverB.enqueue(MockResponse().setResponseCode(200).setBody("""{"events":[]}"""))
        serverA.start(InetAddress.getLoopbackAddress(), 0)
        serverB.start(InetAddress.getLoopbackAddress(), 0)
        val urlA = serverA.url("/").toString().trimEnd('/')
        val urlB = serverB.url("/").toString().trimEnd('/')
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = AppViewModel(app)
        try {
            vm.setConnectionAuthMode(ConnectionAuthMode.Token)
            vm.updateGatewayUrl(urlA)
            vm.updateToken("token-solo-A")
            vm.saveConnection()
            withTimeout(5_000) {
                while (vm.screen.value != AppScreen.Home) {
                    delay(10)
                }
            }

            // Cambiar a B y vincular con token-solo-B.
            vm.switchServer(urlB)
            vm.setConnectionAuthMode(ConnectionAuthMode.Token)
            vm.updateToken("token-solo-B")
            vm.saveConnection()
            withTimeout(5_000) {
                while (vm.home.value.catalog?.channels?.firstOrNull()?.id != "ch-b") {
                    delay(10)
                }
            }

            val reqB = withContext(Dispatchers.IO) {
                serverB.takeRequest(5, TimeUnit.SECONDS)
            }
            assertNotNull(reqB)
            assertEquals("Bearer token-solo-B", reqB!!.getHeader("Authorization"))
            assertEquals(urlB, vm.clientOrNull()?.baseUrl)
        } finally {
            vm.viewModelScope.cancel()
            serverA.shutdown()
            serverB.shutdown()
        }
    }

    @Test
    fun respuestaTardiaDeTestConnectionSeIgnoraAlCambiarDeUrl() = runBlocking {
        val requestArrived = CountDownLatch(1)
        val releaseResponse = CountDownLatch(1)
        val serverA = MockWebServer()
        serverA.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requestArrived.countDown()
                releaseResponse.await(5, TimeUnit.SECONDS)
                return MockResponse()
                    .setResponseCode(200)
                    .setBody("""{"version":1,"channels":[],"sources":[],"events":[]}""")
            }
        }
        serverA.start(InetAddress.getLoopbackAddress(), 0)
        val urlA = serverA.url("/").toString().trimEnd('/')
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = AppViewModel(app)
        try {
            vm.setConnectionAuthMode(ConnectionAuthMode.Token)
            vm.updateGatewayUrl(urlA)
            vm.updateToken("token-A")
            vm.testConnection()

            val arrived = withContext(Dispatchers.IO) {
                requestArrived.await(5, TimeUnit.SECONDS)
            }
            assertTrue(arrived)

            vm.updateGatewayUrl("https://otro-servidor.example.com")
            assertEquals("", vm.connection.value.token)
            assertFalse(vm.connection.value.busy)
            assertNull(vm.connection.value.status)

            releaseResponse.countDown()
            delay(200)

            assertNull(
                "El resultado tardío de testConnection sobre A no debe sobreescribir el estado de B",
                vm.connection.value.status,
            )
            assertFalse(vm.connection.value.busy)
        } finally {
            releaseResponse.countDown()
            vm.viewModelScope.cancel()
            serverA.shutdown()
        }
    }

    @Test
    fun edicionManualDeUrlEjecutaInvalidacionCompletaUnaSolaVezLiberaSesionEIgnoraRespuestaTardiaDeA() = runBlocking {
        val catalogArrived = CountDownLatch(1)
        val releaseCatalog = CountDownLatch(1)
        val sessionReleased = CountDownLatch(1)
        var releaseAuthHeader: String? = null
        val serverA = MockWebServer()
        serverA.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                if (request.method == "DELETE" && request.path == "/v1/sessions/sid-a/viewers/pid-a") {
                    releaseAuthHeader = request.getHeader("Authorization")
                    sessionReleased.countDown()
                    return MockResponse().setResponseCode(200).setBody("""{"ok":true}""")
                }
                if (request.path == "/v1/catalog") {
                    catalogArrived.countDown()
                    releaseCatalog.await(5, TimeUnit.SECONDS)
                    return MockResponse()
                        .setResponseCode(200)
                        .setBody(
                            """
                            {
                              "version": 1,
                              "channels": [{"id": "ch-a-late", "name": "Canal Tardío A", "group": "Deportes"}],
                              "sources": [],
                              "events": []
                            }
                            """.trimIndent(),
                        )
                }
                return MockResponse().setResponseCode(200).setBody("""{"events":[]}""")
            }
        }
        val serverB = MockWebServer()
        serverA.start(InetAddress.getLoopbackAddress(), 0)
        serverB.start(InetAddress.getLoopbackAddress(), 0)
        val urlA = serverA.url("/").toString().trimEnd('/')
        val urlB = serverB.url("/").toString().trimEnd('/')
        val app = ApplicationProvider.getApplicationContext<Application>()
        val prefs = app.getSharedPreferences("bootleague_connection", Context.MODE_PRIVATE)
        prefs.edit()
            .putString("gateway_url", urlA)
            .putString("bearer_token", "token-servidor-A")
            .commit()

        val vm = AppViewModel(app)
        var invalidations = 0
        vm.onConnectionInvalidated = {
            invalidations += 1
            // Simula parada de reproducción y liberación de sesión remota usando el cliente activo de A.
            vm.clientOrNull()?.releaseViewerFireAndForget("sid-a", "pid-a")
        }

        try {
            val arrived = withContext(Dispatchers.IO) {
                catalogArrived.await(5, TimeUnit.SECONDS)
            }
            assertTrue("reloadHome inicial sobre A tenía que estar en vuelo", arrived)

            // 1. El usuario abre Ajustes y edita la URL manualmente hacia B.
            vm.openSettings()
            vm.updateGatewayUrl(urlB)

            // 2. Pulsaciones posteriores ya no repiten la invalidación completa.
            vm.updateGatewayUrl("$urlB/")
            vm.updateGatewayUrl("$urlB")

            assertEquals("La invalidación debe ejecutarse una sola vez por cambio de origen", 1, invalidations)
            val released = withContext(Dispatchers.IO) {
                sessionReleased.await(5, TimeUnit.SECONDS)
            }
            assertTrue("La sesión remota de A debía liberarse al cambiar manualmente de URL", released)
            assertEquals("Bearer token-servidor-A", releaseAuthHeader)

            // Credenciales persistidas borradas, cliente anulado y token en memoria vacío.
            assertFalse(vm.hasSavedConnection())
            assertEquals("", prefs.getString("bearer_token", ""))
            assertEquals("", prefs.getString("bearer_token_enc", ""))
            assertEquals("", prefs.getString("gateway_url", ""))
            assertNull(vm.clientOrNull())
            assertEquals("", vm.connection.value.token)
            assertEquals(urlB, vm.connection.value.gatewayUrl)

            // 3. Respuesta tardía de A no altera el estado de B ni envía peticiones a B.
            releaseCatalog.countDown()
            delay(200)
            assertNull(vm.home.value.catalog)
            assertFalse(vm.home.value.loading)
            assertEquals(0, serverB.requestCount)
        } finally {
            releaseCatalog.countDown()
            vm.viewModelScope.cancel()
            serverA.shutdown()
            serverB.shutdown()
        }
    }

    @Test
    fun migracionDeUrlGuardadaHttpNoLoopbackNoConvierteAHttpsEnSilencioYMuestraAvisoEnCambiarServidor() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val prefs = app.getSharedPreferences("bootleague_connection", Context.MODE_PRIVATE)
        prefs.edit()
            .putString("gateway_url", "http://192.168.1.10:8080")
            .putString("bearer_token", "token-antiguo")
            .commit()

        val vm = AppViewModel(app)
        try {
            assertEquals(AppScreen.Settings, vm.screen.value)
            assertFalse(vm.hasSavedConnection())
            assertNull(vm.clientOrNull())
            assertEquals(
                "No debe convertir http:// a https:// en silencio",
                "http://192.168.1.10:8080",
                vm.connection.value.gatewayUrl,
            )
            assertEquals("", vm.connection.value.token)
            assertTrue(vm.connection.value.requiresServerChange)
            val status = vm.connection.value.status.orEmpty()
            assertTrue(status.contains("HTTPS", ignoreCase = true))
            assertTrue(status.contains("Cambiar servidor", ignoreCase = true))
            assertEquals("", prefs.getString("bearer_token", ""))
            assertEquals("", prefs.getString("bearer_token_enc", ""))
        } finally {
            vm.viewModelScope.cancel()
        }
    }
}
