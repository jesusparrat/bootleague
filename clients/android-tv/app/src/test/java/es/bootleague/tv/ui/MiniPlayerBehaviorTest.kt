package es.bootleague.tv.ui

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import es.bootleague.tv.AppScreen
import es.bootleague.tv.AppViewModel
import es.bootleague.tv.HomeFocusTarget
import es.bootleague.tv.domain.AgendaEvent
import es.bootleague.tv.domain.Catalog
import es.bootleague.tv.domain.Channel
import es.bootleague.tv.domain.MadridServiceDay
import es.bootleague.tv.domain.SessionResponse
import es.bootleague.tv.domain.SessionStatResponse
import es.bootleague.tv.domain.Source
import es.bootleague.tv.playback.EngineErrorKind
import es.bootleague.tv.playback.EnginePlaybackState
import es.bootleague.tv.playback.PlaybackController
import es.bootleague.tv.playback.PlaybackEngine
import es.bootleague.tv.playback.PlaybackEngineListener
import es.bootleague.tv.playback.PlaybackGateway
import es.bootleague.tv.playback.PlaybackPhase
import es.bootleague.tv.playback.PlaybackUiState
import es.bootleague.tv.prefs.ConnectionPreferences
import es.bootleague.tv.prefs.UiPreferences
import es.bootleague.tv.update.MainDispatcherRule
import java.io.File
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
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
class MiniPlayerBehaviorTest {
    @get:Rule
    val mainDispatcher = MainDispatcherRule()

    private lateinit var app: Application

    @Before
    fun setup() {
        app = ApplicationProvider.getApplicationContext()
        app.getSharedPreferences(ConnectionPreferences.NAME, Context.MODE_PRIVATE).edit().clear().commit()
        app.getSharedPreferences(UiPreferences.NAME, Context.MODE_PRIVATE).edit().clear().commit()
    }

    private class FakeEngine : PlaybackEngine {
        private var listener: PlaybackEngineListener? = null
        private var _playWhenReady = false
        override val playWhenReady: Boolean get() = _playWhenReady
        override var playbackState: EnginePlaybackState = EnginePlaybackState.Idle

        var prepareCount = 0
        var stopCount = 0
        var currentGen: Long = 0L

        override fun setListener(listener: PlaybackEngineListener?) {
            this.listener = listener
        }

        override fun prepareHls(uri: String, generation: Long, authorizationHeader: String?) {
            prepareCount += 1
            currentGen = generation
            playbackState = EnginePlaybackState.Buffering
            _playWhenReady = true
        }

        override fun setPlayWhenReady(playWhenReady: Boolean) {
            _playWhenReady = playWhenReady
        }

        override fun seekToLiveEdgeAndPrepare() = Unit

        override fun stopAndClear() {
            stopCount += 1
            _playWhenReady = false
            playbackState = EnginePlaybackState.Idle
        }

        override fun release() {
            listener = null
            stopAndClear()
        }

        fun emitFirstFrame() {
            playbackState = EnginePlaybackState.Ready
            listener?.onPlaybackStateChanged(currentGen, EnginePlaybackState.Ready)
            listener?.onRenderedFirstFrame(currentGen)
        }

        fun emitBuffering() {
            playbackState = EnginePlaybackState.Buffering
            listener?.onPlaybackStateChanged(currentGen, EnginePlaybackState.Buffering)
        }

        fun emitFatalError() {
            listener?.onPlayerError(currentGen, EngineErrorKind.Fatal, "error")
        }
    }

    private class FakeGateway : PlaybackGateway {
        var openCount = 0
        val released = mutableListOf<Pair<String, String>>()

        override fun authorizationHeader(): String = "Bearer test"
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
    fun miniPlayerVisibilityMatchesPlaybackPhaseTransitions() {
        val channel = Channel(
            id = "ch-1",
            name = "Red Arena Liga",
            group = "Deportes",
            logoUrl = "/logos/arena.png",
        )
        val source = Source(
            id = "s-1",
            channelId = "ch-1",
            acestreamId = "ace-1",
            label = "Principal",
            quality = "1080p",
        )

        // Idle -> oculto
        val idle = PlaybackUiState()
        assertFalse(idle.isMiniPlayerVisible)
        assertNull(HomeMiniPlayerMapper.fromPlaybackState(idle))

        // Connecting -> visible con estado de carga
        val connecting = PlaybackUiState(
            channel = channel,
            source = source,
            sources = listOf(source),
            phase = PlaybackPhase.Connecting,
            isBuffering = true,
            playWhenReady = true,
        )
        val connectingModel = HomeMiniPlayerMapper.fromPlaybackState(connecting)
        assertNotNull(connectingModel)
        assertEquals("En reproducción: Red Arena Liga", connectingModel!!.title)
        assertEquals(MiniPlayerStatus.Buffering, connectingModel.status)
        assertEquals("Conectando señal", connectingModel.statusLabel)
        assertEquals("/logos/arena.png", connectingModel.logoUrl)
        assertEquals("Principal", connectingModel.sourceLabel)

        // Playing -> visible en directo
        val playing = connecting.copy(
            phase = PlaybackPhase.Playing,
            hasRenderedFirstFrame = true,
            isBuffering = false,
            isPlaying = true,
        )
        val playingModel = HomeMiniPlayerMapper.fromPlaybackState(playing)
        assertNotNull(playingModel)
        assertEquals("En reproducción: Red Arena Liga", playingModel!!.title)
        assertEquals(MiniPlayerStatus.Live, playingModel.status)
        assertEquals("En directo", playingModel.statusLabel)

        // Buffering -> visible cargando señal
        val buffering = playing.copy(
            phase = PlaybackPhase.Buffering,
            isBuffering = true,
            isPlaying = false,
        )
        val bufferingModel = HomeMiniPlayerMapper.fromPlaybackState(buffering)
        assertNotNull(bufferingModel)
        assertEquals("En reproducción: Red Arena Liga", bufferingModel!!.title)
        assertEquals(MiniPlayerStatus.Buffering, bufferingModel.status)
        assertEquals("Cargando señal", bufferingModel.statusLabel)

        // Paused -> visible en pausa (la sesión sigue abierta y debe poder detenerse)
        val paused = playing.copy(
            phase = PlaybackPhase.Paused,
            isPlaying = false,
            playWhenReady = false,
        )
        val pausedModel = HomeMiniPlayerMapper.fromPlaybackState(paused)
        assertNotNull(pausedModel)
        assertEquals("En pausa: Red Arena Liga", pausedModel!!.title)
        assertEquals(MiniPlayerStatus.Paused, pausedModel.status)
        assertEquals("En pausa", pausedModel.statusLabel)

        // Error -> oculto
        val error = playing.copy(
            phase = PlaybackPhase.Error,
            hasTerminalError = true,
            isPlaying = false,
        )
        assertFalse(error.isMiniPlayerVisible)
        assertNull(HomeMiniPlayerMapper.fromPlaybackState(error))
    }

    @Test
    fun minimizeExpandAndStopFromMiniPlayerReuseSessionAndReleaseLeaseOnce() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val mainScope = CoroutineScope(SupervisorJob() + dispatcher)
        val cleanupScope = CoroutineScope(SupervisorJob() + dispatcher)
        val engine = FakeEngine()
        val gateway = FakeGateway()
        val controller = PlaybackController(
            engine = engine,
            mainScope = mainScope,
            ioDispatcher = dispatcher,
            cleanupScope = cleanupScope,
            cleanupDispatcher = dispatcher,
        )

        val ch = Channel(id = "ch-1", name = "Red Norte Liga", group = "Deportes", logoUrl = "/logos/rn.png")
        val src = Source(id = "s-1", channelId = "ch-1", acestreamId = "ace-1", quality = "1080p")

        val vm = AppViewModel(app)
        vm.setCatalogForTesting(Catalog(channels = listOf(ch), sources = listOf(src)))

        // 1. Abrir canal en pantalla completa
        val sources = vm.openPlayerForChannel(ch)
        assertNotNull(sources)
        assertEquals(AppScreen.Player, vm.screen.value)
        controller.playChannel(gateway, ch, sources!!)
        runCurrent()
        engine.emitFirstFrame()

        assertEquals(1, gateway.openCount)
        assertEquals(1, engine.prepareCount)
        assertTrue(controller.uiState.value.isMiniPlayerVisible)

        // 2. Minimizar a Home manteniendo la sesión viva
        vm.minimizePlayer()
        assertEquals(AppScreen.Home, vm.screen.value)
        assertTrue(gateway.released.isEmpty())
        val chip = HomeMiniPlayerMapper.fromPlaybackState(controller.uiState.value)
        assertNotNull(chip)
        assertEquals("En reproducción: Red Norte Liga", chip!!.title)

        // Buffering en segundo plano mientras el usuario está en Home mantiene el chip visible
        engine.emitBuffering()
        val bufferingChip = HomeMiniPlayerMapper.fromPlaybackState(controller.uiState.value)
        assertEquals(MiniPlayerStatus.Buffering, bufferingChip?.status)

        // 3. Pulsar OK en el mini-reproductor vuelve a pantalla completa sin reabrir sesión ni ExoPlayer
        vm.expandMiniPlayer()
        assertEquals(AppScreen.Player, vm.screen.value)
        assertEquals(1, gateway.openCount)
        assertEquals(1, engine.prepareCount)
        assertTrue(gateway.released.isEmpty())

        // 4. Minimizar de nuevo y pulsar "Detener" desde el mini-reproductor
        vm.minimizePlayer()
        assertEquals(AppScreen.Home, vm.screen.value)
        controller.stop()
        controller.stop()
        runCurrent()

        assertFalse(controller.uiState.value.isMiniPlayerVisible)
        assertNull(HomeMiniPlayerMapper.fromPlaybackState(controller.uiState.value))
        assertEquals(listOf("sid-1" to "pid-1"), gateway.released)

        // 5. Si ocurre un error terminal mientras está minimizado, el chip se oculta automáticamente
        controller.playChannel(gateway, ch, sources)
        runCurrent()
        engine.emitFirstFrame()
        assertNotNull(HomeMiniPlayerMapper.fromPlaybackState(controller.uiState.value))
        engine.emitFatalError()
        runCurrent()
        assertNull(HomeMiniPlayerMapper.fromPlaybackState(controller.uiState.value))
        assertEquals(listOf("sid-1" to "pid-1", "sid-2" to "pid-2"), gateway.released)

        mainScope.cancel()
        cleanupScope.cancel()
    }

    @Test
    fun homeDpadFocusSafetyHandlesMiniPlayerAppearanceDisappearanceAndClockTicks() {
        // 1. Aparecer el chip nunca roba el foco
        assertFalse(
            HomeMiniPlayerFocusPolicy.shouldRestoreFallbackFocus(
                wasVisible = false,
                isVisible = true,
                hadFocus = false,
            ),
        )
        assertFalse(
            HomeMiniPlayerFocusPolicy.shouldRestoreFallbackFocus(
                wasVisible = false,
                isVisible = true,
                hadFocus = true,
            ),
        )

        // 2. Desaparecer mientras tenía el foco (pulsar Detener, Stop o error) sí restaura foco en cabecera
        assertTrue(
            HomeMiniPlayerFocusPolicy.shouldRestoreFallbackFocus(
                wasVisible = true,
                isVisible = false,
                hadFocus = true,
            ),
        )

        // 3. Durante el desmontaje del nodo Compose (isVisible ya es false), onFocusChanged(false)
        // no debe borrar el estado previo `hadFocus = true` antes de ejecutar la restauración.
        val trackedDuringDetach = HomeMiniPlayerFocusPolicy.nextTrackedFocus(
            isVisible = false,
            currentHasFocus = false,
            previousHadFocus = true,
        )
        assertTrue(trackedDuringDetach)
        assertTrue(
            HomeMiniPlayerFocusPolicy.shouldRestoreFallbackFocus(
                wasVisible = true,
                isVisible = false,
                hadFocus = trackedDuringDetach,
            ),
        )

        // 4. Si el usuario ya había salido del chip hacia la rejilla mientras seguía visible,
        // `hadFocus` pasa a false y una desaparición posterior no roba el foco de la rejilla.
        val trackedAfterMovingDown = HomeMiniPlayerFocusPolicy.nextTrackedFocus(
            isVisible = true,
            currentHasFocus = false,
            previousHadFocus = true,
        )
        assertFalse(trackedAfterMovingDown)
        assertFalse(
            HomeMiniPlayerFocusPolicy.shouldRestoreFallbackFocus(
                wasVisible = true,
                isVisible = false,
                hadFocus = trackedAfterMovingDown,
            ),
        )

        // 5. Seguir visible (por ejemplo durante ticks de reloj de 60 s en Agenda) nunca roba el foco
        assertFalse(
            HomeMiniPlayerFocusPolicy.shouldRestoreFallbackFocus(
                wasVisible = true,
                isVisible = true,
                hadFocus = true,
            ),
        )
        val c1 = Channel(id = "ch1", name = "Red Arena Liga", group = "Deportes")
        val ev = AgendaEvent(
            id = "ev1",
            sport = "football",
            competition = "Liga Nacional",
            title = "Partido 1",
            startsAt = "2026-12-26T20:00:00Z",
            timeKnown = true,
            confidence = "confirmed",
        )
        val t0 = Instant.parse("2026-12-26T12:00:00Z")
        val rowsT60 = AgendaListModel.buildRows(
            MadridServiceDay.groupEvents(listOf(ev), now = t0.plusSeconds(60)),
        ) { listOf(c1) }
        val origin = HomeFocusTarget.AgendaEventChannel("ev1", "ch1")
        assertNotNull(AgendaListModel.planFocusScroll(rowsT60, origin))
        assertFalse(
            AgendaListModel.shouldRestoreFocus(
                lastFocusTarget = origin,
                restoredTarget = origin,
                didInitialFocus = true,
            ),
        )

        // 6. Verificar cableado en HomeScreen.kt: usa HomeMiniPlayerFocusPolicy y mantiene AgendaTab desacoplado
        val homeScreenFile = listOf(
            File("src/main/java/es/bootleague/tv/ui/HomeScreen.kt"),
            File("app/src/main/java/es/bootleague/tv/ui/HomeScreen.kt"),
        ).firstOrNull { it.exists() }
        assertNotNull("No se encontró HomeScreen.kt", homeScreenFile)
        val source = homeScreenFile!!.readText()
        assertTrue(source.contains("HomeMiniPlayerFocusPolicy.shouldRestoreFallbackFocus"))
        assertTrue(source.contains("HomeMiniPlayerFocusPolicy.nextTrackedFocus"))
        assertTrue(source.contains("LaunchedEffect(lastFocusTarget, hasActionableFocusTarget)"))
    }
}
