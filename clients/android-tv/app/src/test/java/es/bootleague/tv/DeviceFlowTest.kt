package es.bootleague.tv

import android.app.Application
import android.content.Context
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
import es.bootleague.tv.domain.DeviceFlowStartResponse
import es.bootleague.tv.gateway.DeviceFlowPollOutcome
import es.bootleague.tv.gateway.GatewayClient
import es.bootleague.tv.prefs.TestTokenCipherRule
import es.bootleague.tv.update.MainDispatcherRule
import java.io.IOException
import java.net.InetAddress
import java.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestCoroutineScheduler
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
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
class DeviceFlowTest {
    private val scheduler = TestCoroutineScheduler()
    private val testDispatcher = StandardTestDispatcher(scheduler)

    @get:Rule
    val mainDispatcher = MainDispatcherRule(testDispatcher)

    @get:Rule
    val tokenCipherRule = TestTokenCipherRule()

    private val baseEpochMs = Instant.parse("2026-12-29T01:00:00Z").toEpochMilli()

    private fun testClock(): AppViewModel.Clock {
        val startSchedulerMs = scheduler.currentTime
        return AppViewModel.Clock { baseEpochMs + (scheduler.currentTime - startSchedulerMs) }
    }

    @Before
    fun clearPrefs() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        app.getSharedPreferences("bootleague_connection", Context.MODE_PRIVATE).edit().clear().commit()
        app.getSharedPreferences("bootleague_favorites", Context.MODE_PRIVATE).edit().clear().commit()
    }

    @Test
    fun gatewayClientStartAndPollHandlesPendingSlowDownExpiredAndApproved() = runBlocking {
        // Test de red real contra MockWebServer (callbacks OkHttp fuera de Dispatchers.Main).
        val server = MockWebServer()
        server.enqueue(
            MockResponse()
                .setResponseCode(201)
                .setBody("""{"userCode":"K7M9-P4X2","pollSecret":"secret-256","expiresAt":"2026-12-29T01:10:00Z","expiresInSec":600,"intervalSec":5}"""),
        )
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"status":"pending","expiresAt":"2026-12-29T01:10:00Z","intervalSec":5}"""),
        )
        server.enqueue(
            MockResponse()
                .setResponseCode(429)
                .addHeader("Retry-After", "7")
                .setBody("""{"error":"Espera","code":"slow_down"}"""),
        )
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"status":"approved","token":"tv-token-abc","deviceId":"dev-1","deviceName":"Fire TV","role":"lector","accountId":"acc-1"}"""),
        )
        server.enqueue(
            MockResponse()
                .setResponseCode(410)
                .setBody("""{"error":"Caducado","code":"device_flow_expired"}"""),
        )
        server.start(InetAddress.getLoopbackAddress(), 0)
        try {
            val client = GatewayClient(server.url("/").toString().trimEnd('/'), "")
            val started = client.startDeviceFlow("Fire TV")
            assertEquals("K7M9-P4X2", started.userCode)
            assertEquals("secret-256", started.pollSecret)
            assertEquals(5, started.intervalSec)

            val pending = client.pollDeviceFlow("secret-256")
            assertTrue(pending is DeviceFlowPollOutcome.Pending)
            assertEquals(5, (pending as DeviceFlowPollOutcome.Pending).intervalSec)

            val slow = client.pollDeviceFlow("secret-256")
            assertTrue(slow is DeviceFlowPollOutcome.SlowDown)
            assertEquals(7, (slow as DeviceFlowPollOutcome.SlowDown).retryAfterSec)

            val approved = client.pollDeviceFlow("secret-256")
            assertTrue(approved is DeviceFlowPollOutcome.Approved)
            assertEquals("tv-token-abc", (approved as DeviceFlowPollOutcome.Approved).token)

            val expired = client.pollDeviceFlow("secret-256")
            assertTrue(expired is DeviceFlowPollOutcome.Expired)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun appViewModelStartDeviceFlowPollsUntilApprovedSavesConnectionAndEntersHome() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = AppViewModel(app)
        vm.ioDispatcher = testDispatcher
        vm.clock = testClock()
        vm.updateGatewayUrl("http://127.0.0.1:8080")

        vm.startDeviceFlowOverride = {
            DeviceFlowStartResponse(
                userCode = "K7M9-P4X2",
                pollSecret = "secret-xyz",
                expiresAt = "2026-12-29T01:10:00Z",
                expiresInSec = 600,
                intervalSec = 5,
            )
        }
        var calls = 0
        vm.pollDeviceFlowOverride = { _, secret ->
            assertEquals("secret-xyz", secret)
            calls += 1
            when (calls) {
                1 -> DeviceFlowPollOutcome.Pending("2026-12-29T01:10:00Z", 5)
                2 -> DeviceFlowPollOutcome.SlowDown(6)
                else -> DeviceFlowPollOutcome.Approved("tv-linked-token-123", "TV Salón")
            }
        }
        vm.pairingCatalogCheckOverride = { _, _ -> Unit }

        try {
            vm.startDeviceFlow()
            scheduler.advanceUntilIdle()

            assertTrue(vm.hasSavedConnection())
            assertEquals(3, calls)
            assertEquals(AppScreen.Home, vm.screen.value)
            assertEquals("tv-linked-token-123", vm.connection.value.token)
            assertNull(vm.connection.value.deviceFlow.userCode)
            assertFalse(vm.connection.value.deviceFlow.polling)
        } finally {
            vm.cancelDeviceFlow()
            vm.viewModelScope.cancel()
            scheduler.runCurrent()
        }
    }

    @Test
    fun appViewModelDeviceFlowStopsCleanlyOnExpired() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = AppViewModel(app)
        vm.ioDispatcher = testDispatcher
        vm.clock = testClock()
        vm.updateGatewayUrl("http://127.0.0.1:8080")
        vm.startDeviceFlowOverride = {
            DeviceFlowStartResponse(
                userCode = "M4N8-Q2R6",
                pollSecret = "secret-exp",
                expiresAt = "2026-12-29T01:10:00Z",
                expiresInSec = 600,
                intervalSec = 5,
            )
        }
        vm.pollDeviceFlowOverride = { _, _ ->
            DeviceFlowPollOutcome.Expired("El código de vinculación ha caducado.")
        }

        try {
            vm.startDeviceFlow()
            scheduler.advanceUntilIdle()

            assertTrue(vm.connection.value.deviceFlow.expired)
            assertFalse(vm.hasSavedConnection())
            assertFalse(vm.connection.value.deviceFlow.polling)
            assertNotNull(vm.connection.value.deviceFlow.userCode)
            assertTrue(vm.connection.value.status?.contains("caducado", ignoreCase = true) == true)
        } finally {
            vm.cancelDeviceFlow()
            vm.viewModelScope.cancel()
            scheduler.runCurrent()
        }
    }

    @Test
    fun appViewModelDeviceFlowStopsAtExpiresAtUnderPersistentNetworkFailures() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = AppViewModel(app)
        vm.ioDispatcher = testDispatcher
        val startMs = Instant.parse("2026-12-29T01:00:00Z").toEpochMilli()
        val startSchedulerMs = scheduler.currentTime
        vm.clock = AppViewModel.Clock { startMs + (scheduler.currentTime - startSchedulerMs) }
        vm.updateGatewayUrl("http://127.0.0.1:8080")

        // Ventana de 40 s: intervalos de reintento 5s, 7s, 9s, 11s (total 32s -> 4 intentos),
        // el siguiente se acota a los 8s restantes hasta expiresAt y detiene el bucle sin reintentar mas.
        vm.startDeviceFlowOverride = {
            DeviceFlowStartResponse(
                userCode = "R8T2-V5W9",
                pollSecret = "secret-offline",
                expiresAt = "2026-12-29T01:00:40Z",
                expiresInSec = 40,
                intervalSec = 5,
            )
        }
        var attempts = 0
        vm.pollDeviceFlowOverride = { _, _ ->
            attempts += 1
            throw IOException("sin conectividad")
        }

        try {
            vm.startDeviceFlow()
            scheduler.advanceUntilIdle()

            assertEquals(4, attempts)
            assertTrue(vm.connection.value.deviceFlow.expired)
            assertFalse(vm.connection.value.deviceFlow.polling)
            assertEquals("R8T2-V5W9", vm.connection.value.deviceFlow.userCode)
            assertFalse(vm.hasSavedConnection())
            assertTrue(vm.connection.value.status?.contains("caducado", ignoreCase = true) == true)
            assertEquals(40_000L, scheduler.currentTime - startSchedulerMs)
        } finally {
            vm.cancelDeviceFlow()
            vm.viewModelScope.cancel()
            scheduler.runCurrent()
        }
    }

    @Test
    fun appViewModelRestartingDeviceFlowDoesNotLetCancelledFinallyClobberNewPollingState() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = AppViewModel(app)
        vm.ioDispatcher = testDispatcher
        vm.clock = testClock()
        vm.updateGatewayUrl("http://127.0.0.1:8080")
        vm.deviceFlowPollDelayMsOverride = 0L

        val firstPollGate = CompletableDeferred<DeviceFlowPollOutcome>()
        val secondPollGate = CompletableDeferred<DeviceFlowPollOutcome>()
        var startCount = 0

        vm.startDeviceFlowOverride = {
            startCount += 1
            if (startCount == 1) {
                DeviceFlowStartResponse("AAAA-BBBB", "secret-1", "2026-12-29T01:10:00Z", 600, 5)
            } else {
                DeviceFlowStartResponse("CCCC-DDDD", "secret-2", "2026-12-29T01:10:00Z", 600, 5)
            }
        }
        vm.pollDeviceFlowOverride = { _, secret ->
            if (secret == "secret-1") firstPollGate.await() else secondPollGate.await()
        }

        try {
            // 1. Arranca el primer flujo y queda esperando en su poll
            vm.startDeviceFlow()
            scheduler.runCurrent()
            assertEquals("AAAA-BBBB", vm.connection.value.deviceFlow.userCode)
            assertTrue(vm.connection.value.deviceFlow.polling)

            // 2. Pulsa "Generar nuevo código" mientras el primer flujo sigue activo
            vm.startDeviceFlow()
            scheduler.runCurrent()
            assertEquals("CCCC-DDDD", vm.connection.value.deviceFlow.userCode)
            assertTrue(
                "El finally del flujo cancelado no debe apagar polling del nuevo flujo",
                vm.connection.value.deviceFlow.polling,
            )
            assertFalse(vm.connection.value.busy)

            // 3. Cancelar o cambiar de modo limpia completamente el estado
            vm.setConnectionAuthMode(ConnectionAuthMode.Token)
            scheduler.runCurrent()
            assertFalse(vm.connection.value.deviceFlow.polling)
            assertNull(vm.connection.value.deviceFlow.userCode)
            assertEquals(ConnectionAuthMode.Token, vm.connection.value.authMode)

            // 4. Cancelación directa con cancelDeviceFlow
            vm.setConnectionAuthMode(ConnectionAuthMode.DeviceFlow)
            vm.startDeviceFlow()
            scheduler.runCurrent()
            assertTrue(vm.connection.value.deviceFlow.polling)
            vm.cancelDeviceFlow()
            scheduler.runCurrent()
            assertFalse(vm.connection.value.deviceFlow.polling)
            assertNull(vm.connection.value.deviceFlow.userCode)
        } finally {
            firstPollGate.cancel()
            secondPollGate.cancel()
            vm.cancelDeviceFlow()
            vm.viewModelScope.cancel()
            scheduler.runCurrent()
        }
    }

    @Test
    fun appViewModelChangingGatewayUrlDuringStartCancelsStaleResponseAndPreventsPolling() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = AppViewModel(app)
        vm.ioDispatcher = testDispatcher
        vm.clock = testClock()
        vm.updateGatewayUrl("http://old-server.invalid:8080")
        vm.deviceFlowPollDelayMsOverride = 0L

        val pendingStart = CompletableDeferred<DeviceFlowStartResponse>()
        var pollCalls = 0
        vm.startDeviceFlowOverride = { pendingStart.await() }
        vm.pollDeviceFlowOverride = { _, _ ->
            pollCalls += 1
            DeviceFlowPollOutcome.Pending("2026-12-29T01:10:00Z", 5)
        }

        try {
            // 1. Inicia /start y queda bloqueado antes de recibir respuesta (busy=true, polling=false)
            vm.startDeviceFlow()
            scheduler.runCurrent()
            assertTrue(vm.connection.value.busy)
            assertFalse(vm.connection.value.deviceFlow.polling)
            assertNull(vm.connection.value.deviceFlow.userCode)

            // 2. El usuario cambia la URL del servidor mientras /start sigue en curso
            vm.updateGatewayUrl("http://new-server.invalid:8080")
            scheduler.runCurrent()
            assertEquals("http://new-server.invalid:8080", vm.connection.value.gatewayUrl)
            assertFalse(vm.connection.value.busy)
            assertFalse(vm.connection.value.deviceFlow.polling)
            assertNull(vm.connection.value.deviceFlow.userCode)

            // 3. Llega la respuesta tardía del servidor anterior: no debe mostrar código ni iniciar polling
            pendingStart.complete(
                DeviceFlowStartResponse(
                    userCode = "OLD2-CODE",
                    pollSecret = "stale-secret",
                    expiresAt = "2026-12-29T01:10:00Z",
                    expiresInSec = 600,
                    intervalSec = 5,
                ),
            )
            scheduler.runCurrent()

            assertEquals(0, pollCalls)
            assertEquals("http://new-server.invalid:8080", vm.connection.value.gatewayUrl)
            assertNull(vm.connection.value.deviceFlow.userCode)
            assertFalse(vm.connection.value.deviceFlow.polling)
            assertFalse(vm.connection.value.busy)
        } finally {
            pendingStart.cancel()
            vm.cancelDeviceFlow()
            vm.viewModelScope.cancel()
            scheduler.runCurrent()
        }
    }

    @Test
    fun appViewModelDeviceFlowIsDeterministicAcross20ConsecutiveRuns() {
        repeat(20) {
            clearPrefs()
            appViewModelStartDeviceFlowPollsUntilApprovedSavesConnectionAndEntersHome()
            clearPrefs()
            appViewModelDeviceFlowStopsCleanlyOnExpired()
            clearPrefs()
            appViewModelDeviceFlowStopsAtExpiresAtUnderPersistentNetworkFailures()
            clearPrefs()
            appViewModelRestartingDeviceFlowDoesNotLetCancelledFinallyClobberNewPollingState()
            clearPrefs()
            appViewModelChangingGatewayUrlDuringStartCancelsStaleResponseAndPreventsPolling()
        }
    }
}
