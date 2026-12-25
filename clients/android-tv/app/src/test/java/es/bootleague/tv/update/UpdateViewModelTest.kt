package es.bootleague.tv.update

import android.app.Application
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
import java.io.File
import java.io.IOException
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
    fun buscarActualizacion_cancelacionNoPintaError() = runTest {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = UpdateViewModel(app)
        vm.fetchRemoteLatestOverride = { throw CancellationException("busqueda cancelada") }
        vm.checkForUpdate()
        advanceUntilIdle()
        assertFalse(vm.state.value is UpdateUiState.Error)
        assertFalse(vm.state.value is UpdateUiState.Checking)
        assertTrue(vm.state.value is UpdateUiState.Idle)
    }

    @Test
    fun buscarActualizacion_cancelacionDuranteCheckingRestauraEstado() = runTest {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = UpdateViewModel(app)
        val hang = CompletableDeferred<OtaLatest>()
        vm.fetchRemoteLatestOverride = { hang.await() }
        vm.checkForUpdate()
        advanceUntilIdle()
        assertTrue(vm.state.value is UpdateUiState.Checking)
        vm.viewModelScope.coroutineContext.cancelChildren()
        advanceUntilIdle()
        assertFalse(vm.state.value is UpdateUiState.Checking)
        assertFalse(vm.state.value is UpdateUiState.Error)
        assertTrue(vm.state.value is UpdateUiState.Idle)
        hang.complete(testRemote)
    }

    @Test
    fun buscarActualizacion_runtimeExceptionMuestraError() = runTest {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = UpdateViewModel(app)
        vm.fetchRemoteLatestOverride = { throw RuntimeException("boom") }
        vm.checkForUpdate()
        advanceUntilIdle()
        val error = vm.state.value as UpdateUiState.Error
        assertEquals("Error al buscar actualización.", error.message)
        assertTrue(error.canRetry)
    }

    @Test
    fun buscarActualizacion_updateExceptionUsaMensaje() = runTest {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = UpdateViewModel(app)
        vm.fetchRemoteLatestOverride = { throw UpdateException("sin release") }
        vm.checkForUpdate()
        advanceUntilIdle()
        val error = vm.state.value as UpdateUiState.Error
        assertEquals("sin release", error.message)
    }

    @Test
    fun descarga_cancelacionReseteaFlagsSinError() = runTest {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = UpdateViewModel(app)
        vm.setPendingRemoteForTest(testRemote)
        vm.downloadApkOverride = { _, _ -> throw CancellationException("descarga cancelada") }
        vm.downloadUpdate()
        advanceUntilIdle()
        assertFalse(vm.state.value is UpdateUiState.Error)
        assertFalse(vm.state.value is UpdateUiState.Downloading)
        assertTrue(vm.state.value is UpdateUiState.Available)
        assertFalse(vm.downloadInProgress.value)
    }

    @Test
    fun descarga_cancelacionDuranteDownloadingVuelveAAvailable() = runTest {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = UpdateViewModel(app)
        val hang = CompletableDeferred<File>()
        vm.setPendingRemoteForTest(testRemote)
        vm.downloadApkOverride = { _, _ -> hang.await() }
        vm.downloadUpdate()
        advanceUntilIdle()
        assertTrue(vm.state.value is UpdateUiState.Downloading)
        assertTrue(vm.downloadInProgress.value)
        vm.viewModelScope.coroutineContext.cancelChildren()
        advanceUntilIdle()
        assertFalse(vm.state.value is UpdateUiState.Downloading)
        assertFalse(vm.state.value is UpdateUiState.Error)
        val available = vm.state.value as UpdateUiState.Available
        assertEquals(testRemote.versionName, available.versionName)
        assertEquals(testRemote.apkUrl, available.apkUrl)
        assertFalse(vm.downloadInProgress.value)
        hang.complete(File.createTempFile("ota-test", ".apk"))
    }

    @Test
    fun descarga_ioExceptionMuestraErrorYReseteaFlags() = runTest {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = UpdateViewModel(app)
        vm.setPendingRemoteForTest(testRemote)
        vm.downloadApkOverride = { _, _ -> throw IOException("sin red") }
        vm.downloadUpdate()
        advanceUntilIdle()
        val error = vm.state.value as UpdateUiState.Error
        assertEquals("Error en la descarga.", error.message)
        assertFalse(vm.downloadInProgress.value)
    }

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

    @Test
    fun cancelDownload_sinDescargaActivaEsNoOp() = runTest {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = UpdateViewModel(app)
        vm.setPendingRemoteForTest(testRemote)
        vm.cancelDownload()
        advanceUntilIdle()
        assertTrue(vm.state.value is UpdateUiState.Idle)
        assertFalse(vm.downloadInProgress.value)
    }

    @Test
    fun cancelDownload_cancelaDescargaVuelveAAvailableYPermiteReintento() = runTest {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = UpdateViewModel(app)
        val hang = CompletableDeferred<File>()
        val invocations = AtomicInteger(0)
        vm.setPendingRemoteForTest(testRemote)
        vm.downloadApkOverride = { _, _ ->
            val n = invocations.incrementAndGet()
            if (n == 1) {
                hang.await()
            } else {
                File.createTempFile("ota-test", ".apk")
            }
        }
        vm.cancelDownload()
        vm.downloadUpdate()
        advanceUntilIdle()
        assertTrue(vm.state.value is UpdateUiState.Downloading)
        assertTrue(vm.downloadInProgress.value)
        assertEquals(1, invocations.get())

        vm.cancelDownload()
        advanceUntilIdle()
        assertFalse(vm.state.value is UpdateUiState.Downloading)
        assertFalse(vm.state.value is UpdateUiState.Error)
        val available = vm.state.value as UpdateUiState.Available
        assertEquals(testRemote.versionName, available.versionName)
        assertEquals(testRemote.apkUrl, available.apkUrl)
        assertFalse(vm.downloadInProgress.value)

        vm.downloadUpdate()
        advanceUntilIdle()
        assertEquals(2, invocations.get())
        assertTrue(vm.state.value is UpdateUiState.Ready)
        assertFalse(vm.downloadInProgress.value)
        hang.complete(File.createTempFile("ota-test", ".apk"))
    }

    @Test
    fun buscarActualizacion_segundaLlamadaNoSolapaLaPrimera() = runTest {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = UpdateViewModel(app)
        val hang = CompletableDeferred<OtaLatest>()
        val invocations = AtomicInteger(0)
        vm.fetchRemoteLatestOverride = {
            invocations.incrementAndGet()
            hang.await()
        }
        vm.checkForUpdate()
        vm.checkForUpdate()
        advanceUntilIdle()
        assertEquals(1, invocations.get())
        assertTrue(vm.state.value is UpdateUiState.Checking)

        hang.complete(testRemote)
        advanceUntilIdle()
        assertEquals(1, invocations.get())
        val available = vm.state.value as UpdateUiState.Available
        assertEquals(testRemote.versionName, available.versionName)

        val secondHang = CompletableDeferred<OtaLatest>()
        vm.fetchRemoteLatestOverride = {
            invocations.incrementAndGet()
            secondHang.await()
        }
        vm.checkForUpdate()
        advanceUntilIdle()
        assertEquals(2, invocations.get())
        assertTrue(vm.state.value is UpdateUiState.Checking)
        secondHang.complete(testRemote)
        advanceUntilIdle()
        assertTrue(vm.state.value is UpdateUiState.Available)
    }

    @Test
    fun buscarActualizacion_duranteDescargaNoPisaElEstado() = runTest {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val vm = UpdateViewModel(app)
        val hang = CompletableDeferred<File>()
        val fetchInvocations = AtomicInteger(0)
        vm.setPendingRemoteForTest(testRemote)
        vm.fetchRemoteLatestOverride = {
            fetchInvocations.incrementAndGet()
            testRemote
        }
        vm.downloadApkOverride = { _, _ -> hang.await() }
        vm.downloadUpdate()
        advanceUntilIdle()
        assertTrue(vm.state.value is UpdateUiState.Downloading)
        assertTrue(vm.downloadInProgress.value)

        vm.checkForUpdate()
        advanceUntilIdle()
        assertEquals(0, fetchInvocations.get())
        assertTrue(vm.state.value is UpdateUiState.Downloading)
        assertTrue(vm.downloadInProgress.value)

        hang.complete(File.createTempFile("ota-test", ".apk"))
        advanceUntilIdle()
        assertTrue(vm.state.value is UpdateUiState.Ready)
        assertFalse(vm.downloadInProgress.value)
    }
}
