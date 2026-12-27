package es.bootleague.tv.playback

import android.app.Application
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.test.core.app.ApplicationProvider
import es.bootleague.tv.domain.Channel
import es.bootleague.tv.domain.SessionResponse
import es.bootleague.tv.domain.SessionStatResponse
import es.bootleague.tv.domain.Source
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestCoroutineScheduler
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [28])
@OptIn(ExperimentalCoroutinesApi::class)
class PlaybackViewModelTest {

    private class RecordingEngine : PlaybackEngine {
        private var engineListener: PlaybackEngineListener? = null
        private var _playWhenReady: Boolean = false
        override val playWhenReady: Boolean
            get() = _playWhenReady
        override var playbackState: EnginePlaybackState = EnginePlaybackState.Idle
        var stopCount = 0
        var releaseCount = 0
        var prepareCount = 0

        override fun setListener(listener: PlaybackEngineListener?) {
            this.engineListener = listener
        }

        override fun prepareHls(uri: String, generation: Long, authorizationHeader: String?) {
            prepareCount += 1
            playbackState = EnginePlaybackState.Ready
            _playWhenReady = true
            engineListener?.onRenderedFirstFrame(generation)
        }

        override fun setPlayWhenReady(playWhenReady: Boolean) {
            this._playWhenReady = playWhenReady
        }

        override fun seekToLiveEdgeAndPrepare() = Unit

        override fun stopAndClear() {
            stopCount += 1
            _playWhenReady = false
            playbackState = EnginePlaybackState.Idle
        }

        override fun release() {
            releaseCount += 1
            engineListener = null
            stopAndClear()
        }
    }

    private class RecordingGateway : PlaybackGateway {
        var openCount = 0
        val released = mutableListOf<Pair<String, String>>()

        override fun authorizationHeader(): String = "Bearer token"
        override fun resolveManifestUrl(manifestPath: String): String = "http://127.0.0.1:8080$manifestPath"
        override suspend fun openSession(aceId: String): SessionResponse {
            openCount += 1
            return SessionResponse("sid-$openCount", "pid-$openCount", "/v1/hls/sid-$openCount/index.m3u8")
        }
        override suspend fun sessionStat(sessionId: String): SessionStatResponse =
            SessionStatResponse(available = false, stat = null)
        override suspend fun releaseViewer(sessionId: String, playbackId: String) {
            released += (sessionId to playbackId)
        }
        override suspend fun reportSourceHealth(sourceId: String, ok: Boolean) = Unit
    }

    @Test
    fun hostStopOnConfigChangeKeepsSessionAliveWhileBackgroundStopReleasesAndResumes() {
        val scheduler = TestCoroutineScheduler()
        val dispatcher = StandardTestDispatcher(scheduler)
        val cleanupScope = CoroutineScope(SupervisorJob() + dispatcher)
        Dispatchers.setMain(dispatcher)
        try {
            val app = ApplicationProvider.getApplicationContext<Application>()
            val engine = RecordingEngine()
            val gateway = RecordingGateway()
            val vm = PlaybackViewModel(
                application = app,
                engine = engine,
                ioDispatcher = dispatcher,
                cleanupScope = cleanupScope,
                cleanupDispatcher = dispatcher,
            )

            val ch = Channel(id = "ch-1", name = "Canal 1", group = "Deportes")
            val src = Source(id = "s-1", channelId = "ch-1", acestreamId = "ace-1")

            vm.playChannelWithGateway(gateway, ch, listOf(src))
            scheduler.runCurrent()
            assertEquals(PlaybackPhase.Playing, vm.uiState.value.phase)
            assertEquals(1, engine.prepareCount)

            // Cambio de configuracion: NO debe detener ExoPlayer ni liberar la sesion.
            vm.onHostStop(isChangingConfigurations = true)
            scheduler.runCurrent()
            assertEquals(PlaybackPhase.Playing, vm.uiState.value.phase)
            assertTrue(gateway.released.isEmpty())

            // Paso real a segundo plano: SI detiene ExoPlayer y libera la sesion.
            vm.onHostStop(isChangingConfigurations = false)
            scheduler.runCurrent()
            assertEquals(listOf("sid-1" to "pid-1"), gateway.released)
            assertEquals(PlaybackPhase.Paused, vm.uiState.value.phase)

            // Al volver al primer plano reabre la sesion automaticamente.
            vm.onHostStart()
            scheduler.runCurrent()
            assertEquals(2, gateway.openCount)
            assertEquals(PlaybackPhase.Playing, vm.uiState.value.phase)

            vm.stop()
            scheduler.runCurrent()
            assertEquals(listOf("sid-1" to "pid-1", "sid-2" to "pid-2"), gateway.released)
        } finally {
            cleanupScope.cancel()
            Dispatchers.resetMain()
        }
    }

    @Test
    fun viewModelOnClearedReleasesExoPlayerAndDeletesActiveSessionEvenAfterScopeCancel() {
        val scheduler = TestCoroutineScheduler()
        val dispatcher = StandardTestDispatcher(scheduler)
        val cleanupScope = CoroutineScope(SupervisorJob() + dispatcher)
        Dispatchers.setMain(dispatcher)
        try {
            val app = ApplicationProvider.getApplicationContext<Application>()
            val engine = RecordingEngine()
            val gateway = RecordingGateway()

            val store = ViewModelStore()
            val factory = object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T {
                    return PlaybackViewModel(
                        application = app,
                        engine = engine,
                        ioDispatcher = dispatcher,
                        cleanupScope = cleanupScope,
                        cleanupDispatcher = dispatcher,
                    ) as T
                }
            }
            val vm = ViewModelProvider(store, factory)[PlaybackViewModel::class.java]

            val ch = Channel(id = "ch-1", name = "Canal 1", group = "Deportes")
            val src = Source(id = "s-1", channelId = "ch-1", acestreamId = "ace-1")

            vm.playChannelWithGateway(gateway, ch, listOf(src))
            scheduler.runCurrent()
            assertTrue(vm.uiState.value.isActive)

            // Al limpiar el ViewModelStore (Activity destruida), viewModelScope se cancela
            // y onCleared() debe liberar el motor y enviar DELETE mediante cleanupScope.
            store.clear()
            scheduler.runCurrent()

            assertEquals(1, engine.releaseCount)
            assertFalse(vm.uiState.value.isActive)
            assertEquals(listOf("sid-1" to "pid-1"), gateway.released)
        } finally {
            cleanupScope.cancel()
            Dispatchers.resetMain()
        }
    }
}
