package es.bootleague.tv.update

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import java.io.File
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [28])
@OptIn(ExperimentalCoroutinesApi::class)
class UpdateViewModelTest {
    @get:Rule
    val mainDispatcher = MainDispatcherRule()

    private val testRemote = OtaLatest(
        versionCode = 2,
        versionName = "0.2.0-test",
        apkUrl = "https://example.test/bootleague.apk",
        sha256 = "0123456789abcdef".repeat(4),
        notes = "",
        minSdk = 26,
    )

    @Test
    fun dosDescargasSeguidasSoloEjecutanUna() = runTest {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = UpdateViewModel(app)
        val started = CompletableDeferred<Unit>()
        val allowFinish = CompletableDeferred<Unit>()
        val invocations = AtomicInteger(0)
        vm.setPendingRemoteForTest(testRemote)
        vm.downloadApkOverride = { _, _ ->
            invocations.incrementAndGet()
            started.complete(Unit)
            allowFinish.await()
            File.createTempFile("ota-test", ".apk")
        }
        vm.downloadUpdate()
        vm.downloadUpdate()
        started.await()
        assertEquals(1, invocations.get())
        allowFinish.complete(Unit)
        advanceUntilIdle()
        assertTrue(vm.state.value is UpdateUiState.Ready)
    }

    @Test
    fun reintentoTrasFalloPermiteOtraDescarga() = runTest {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = UpdateViewModel(app)
        val invocations = AtomicInteger(0)
        vm.setPendingRemoteForTest(testRemote)
        vm.downloadApkOverride = { _, _ ->
            val n = invocations.incrementAndGet()
            if (n == 1) {
                throw UpdateException("fallo simulado")
            }
            File.createTempFile("ota-test", ".apk")
        }
        vm.downloadUpdate()
        advanceUntilIdle()
        assertEquals(1, invocations.get())
        assertTrue(vm.state.value is UpdateUiState.Error)

        vm.downloadUpdate()
        advanceUntilIdle()
        assertEquals(2, invocations.get())
        assertTrue(vm.state.value is UpdateUiState.Ready)
    }
}