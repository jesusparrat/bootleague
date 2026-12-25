package es.bootleague.tv

import android.app.Application
import android.content.Context
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
import es.bootleague.tv.update.MainDispatcherRule
import java.util.concurrent.TimeUnit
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
}
