package es.bootleague.tv.playback

import es.bootleague.tv.domain.Channel
import es.bootleague.tv.domain.SessionResponse
import es.bootleague.tv.domain.SessionStatResponse
import es.bootleague.tv.domain.SessionTelemetry
import es.bootleague.tv.domain.Source
import es.bootleague.tv.gateway.GatewayException
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class PlaybackControllerTest {

    private data class PreparedCall(
        val uri: String,
        val generation: Long,
        val authorizationHeader: String?,
    )

    private class FakePlaybackEngine : PlaybackEngine {
        private var engineListener: PlaybackEngineListener? = null
        private var _playWhenReady: Boolean = false
        override val playWhenReady: Boolean
            get() = _playWhenReady
        override var playbackState: EnginePlaybackState = EnginePlaybackState.Idle

        val preparedCalls = mutableListOf<PreparedCall>()
        var stopAndClearCount = 0
        var seekToLiveEdgeCount = 0
        var releaseCount = 0
        var currentGeneration: Long? = null

        override fun setListener(listener: PlaybackEngineListener?) {
            this.engineListener = listener
        }

        override fun prepareHls(
            uri: String,
            generation: Long,
            authorizationHeader: String?,
        ) {
            preparedCalls += PreparedCall(uri, generation, authorizationHeader)
            currentGeneration = generation
            playbackState = EnginePlaybackState.Buffering
            _playWhenReady = true
        }

        override fun setPlayWhenReady(playWhenReady: Boolean) {
            this._playWhenReady = playWhenReady
        }

        override fun seekToLiveEdgeAndPrepare() {
            seekToLiveEdgeCount += 1
            playbackState = EnginePlaybackState.Buffering
            _playWhenReady = true
        }

        override fun stopAndClear() {
            stopAndClearCount += 1
            _playWhenReady = false
            playbackState = EnginePlaybackState.Idle
            currentGeneration = null
        }

        override fun release() {
            releaseCount += 1
            engineListener = null
            stopAndClear()
        }

        fun emitFirstFrame(generation: Long = currentGeneration!!) {
            playbackState = EnginePlaybackState.Ready
            engineListener?.onPlaybackStateChanged(generation, EnginePlaybackState.Ready)
            engineListener?.onRenderedFirstFrame(generation)
        }

        fun emitBuffering(generation: Long = currentGeneration!!) {
            playbackState = EnginePlaybackState.Buffering
            engineListener?.onPlaybackStateChanged(generation, EnginePlaybackState.Buffering)
        }

        fun emitError(
            kind: EngineErrorKind,
            generation: Long = currentGeneration!!,
            message: String = "error",
        ) {
            engineListener?.onPlayerError(generation, kind, message)
        }
    }

    private class FakePlaybackGateway(
        private val onOpenSession: suspend (String) -> SessionResponse = { aceId ->
            SessionResponse(
                sessionId = "sid-$aceId",
                playbackId = "pid-$aceId",
                manifestUrl = "/v1/hls/sid-$aceId/index.m3u8",
            )
        },
        private val onReleaseViewer: suspend (String, String) -> Unit = { _, _ -> },
        private val onSessionStat: suspend (String) -> SessionStatResponse = {
            SessionStatResponse(available = true, stat = SessionTelemetry(status = "dl", peers = 12))
        },
    ) : PlaybackGateway {
        val openedAceIds = mutableListOf<String>()
        val releasedViewers = mutableListOf<Pair<String, String>>()
        val healthReports = mutableListOf<Pair<String, Boolean>>()
        val statPolls = mutableListOf<String>()

        override fun authorizationHeader(): String = "Bearer test-token"

        override fun resolveManifestUrl(manifestPath: String): String =
            "http://127.0.0.1:8080$manifestPath"

        override suspend fun openSession(aceId: String): SessionResponse {
            openedAceIds += aceId
            return onOpenSession(aceId)
        }

        override suspend fun sessionStat(sessionId: String): SessionStatResponse {
            statPolls += sessionId
            return onSessionStat(sessionId)
        }

        override suspend fun releaseViewer(sessionId: String, playbackId: String) {
            releasedViewers += (sessionId to playbackId)
            onReleaseViewer(sessionId, playbackId)
        }

        override suspend fun reportSourceHealth(sourceId: String, ok: Boolean) {
            healthReports += (sourceId to ok)
        }
    }

    private fun testChannel(id: String, name: String = "Canal $id") = Channel(
        id = id,
        name = name,
        group = "Deportes",
    )

    private fun aceSource(id: String, channelId: String, aceId: String, priority: Int = 0) = Source(
        id = id,
        channelId = channelId,
        acestreamId = aceId,
        priority = priority,
    )

    private fun hlsSource(id: String, channelId: String, url: String) = Source(
        id = id,
        channelId = channelId,
        kind = "hls",
        url = url,
    )

    @Test
    fun channelSwitchDuringInFlightOpen_generationPreventsTakeoverAndReleasesStaleSessionUnderNonCancellable() =
        runTest {
            val dispatcher = StandardTestDispatcher(testScheduler)
            val mainScope = CoroutineScope(SupervisorJob() + dispatcher)
            val cleanupScope = CoroutineScope(SupervisorJob() + dispatcher)
            val engine = FakePlaybackEngine()

            val deferredA = CompletableDeferred<SessionResponse>()
            val deferredB = CompletableDeferred<SessionResponse>()
            val gateway = FakePlaybackGateway(
                onOpenSession = { aceId ->
                    // Simula que el servidor respondio justo cuando la corrutina se cancela.
                    when (aceId) {
                        "ace-a" -> withContext(NonCancellable) { deferredA.await() }
                        "ace-b" -> deferredB.await()
                        else -> error("unexpected $aceId")
                    }
                },
            )

            val controller = PlaybackController(
                engine = engine,
                mainScope = mainScope,
                ioDispatcher = dispatcher,
                cleanupScope = cleanupScope,
                cleanupDispatcher = dispatcher,
            )

            val chA = testChannel("a")
            val srcA = aceSource("s-a", "a", "ace-a")
            val chB = testChannel("b")
            val srcB = aceSource("s-b", "b", "ace-b")

            controller.playChannel(gateway, chA, listOf(srcA))
            runCurrent()
            assertEquals(1L, controller.uiState.value.generation)
            assertEquals("a", controller.uiState.value.channel?.id)

            // Cambiamos a B mientras A sigue abierto en vuelo.
            controller.playChannel(gateway, chB, listOf(srcB))
            runCurrent()
            assertEquals(2L, controller.uiState.value.generation)
            assertEquals("b", controller.uiState.value.channel?.id)

            // A termina tarde con una sesion valida tras ser cancelado.
            deferredA.complete(SessionResponse("sid-a", "pid-a", "/v1/hls/sid-a/index.m3u8"))
            runCurrent()

            // La sesion huerfana de A debe haberse liberado con DELETE bajo NonCancellable
            // y NUNCA haber preparado el motor.
            assertEquals(listOf("sid-a" to "pid-a"), gateway.releasedViewers)
            assertTrue(engine.preparedCalls.isEmpty())
            assertEquals("b", controller.uiState.value.channel?.id)
            assertEquals(2L, controller.uiState.value.generation)

            // Ahora completa B y toma el control limpiamente.
            deferredB.complete(SessionResponse("sid-b", "pid-b", "/v1/hls/sid-b/index.m3u8"))
            runCurrent()

            assertEquals(1, engine.preparedCalls.size)
            assertEquals("http://127.0.0.1:8080/v1/hls/sid-b/index.m3u8", engine.preparedCalls.single().uri)
            assertEquals(2L, engine.preparedCalls.single().generation)
            assertEquals(listOf("sid-a" to "pid-a"), gateway.releasedViewers)

            controller.release()
            runCurrent()
            assertEquals(listOf("sid-a" to "pid-a", "sid-b" to "pid-b"), gateway.releasedViewers)
            mainScope.cancel()
            cleanupScope.cancel()
        }

    @Test
    fun channelSwitch_stopsOldEngineSynchronouslyWithoutBlockingOnSlowDelete() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val mainScope = CoroutineScope(SupervisorJob() + dispatcher)
        val cleanupScope = CoroutineScope(SupervisorJob() + dispatcher)
        val engine = FakePlaybackEngine()

        val slowDeleteGate = CompletableDeferred<Unit>()
        val gateway = FakePlaybackGateway(
            onReleaseViewer = { sid, _ ->
                if (sid == "sid-ace-a") slowDeleteGate.await()
            },
        )
        val controller = PlaybackController(
            engine = engine,
            mainScope = mainScope,
            ioDispatcher = dispatcher,
            cleanupScope = cleanupScope,
            cleanupDispatcher = dispatcher,
        )

        val chA = testChannel("a")
        val srcA = aceSource("s-a", "a", "ace-a")
        val chB = testChannel("b")
        val srcB = aceSource("s-b", "b", "ace-b")

        controller.playChannel(gateway, chA, listOf(srcA))
        runCurrent()
        engine.emitFirstFrame(1L)
        assertEquals(PlaybackPhase.Playing, controller.uiState.value.phase)
        val stopsBeforeSwitch = engine.stopAndClearCount

        // Al cambiar a B, el motor debe detenerse sincronamente antes de terminar el DELETE lento de A.
        controller.playChannel(gateway, chB, listOf(srcB))
        assertEquals(stopsBeforeSwitch + 1, engine.stopAndClearCount)
        assertEquals(EnginePlaybackState.Idle, engine.playbackState)

        // B debe abrir y preparar sin quedar bloqueado por el DELETE de A.
        runCurrent()
        assertEquals(2, engine.preparedCalls.size)
        assertEquals("http://127.0.0.1:8080/v1/hls/sid-ace-b/index.m3u8", engine.preparedCalls.last().uri)
        assertEquals(listOf("sid-ace-a" to "pid-ace-a"), gateway.releasedViewers)

        slowDeleteGate.complete(Unit)
        controller.stop()
        runCurrent()
        assertEquals(
            listOf("sid-ace-a" to "pid-ace-a", "sid-ace-b" to "pid-ace-b"),
            gateway.releasedViewers,
        )
        mainScope.cancel()
        cleanupScope.cancel()
    }

    @Test
    fun rapidTripleZap_outOfOrderResponsesOnlyPlayLatestAndReleaseAllStaleOnce() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val mainScope = CoroutineScope(SupervisorJob() + dispatcher)
        val cleanupScope = CoroutineScope(SupervisorJob() + dispatcher)
        val engine = FakePlaybackEngine()

        val deferreds = mapOf(
            "ace-1" to CompletableDeferred<SessionResponse>(),
            "ace-2" to CompletableDeferred<SessionResponse>(),
            "ace-3" to CompletableDeferred<SessionResponse>(),
        )
        val gateway = FakePlaybackGateway(
            onOpenSession = { aceId ->
                withContext(NonCancellable) { deferreds.getValue(aceId).await() }
            },
        )
        val controller = PlaybackController(
            engine = engine,
            mainScope = mainScope,
            ioDispatcher = dispatcher,
            cleanupScope = cleanupScope,
            cleanupDispatcher = dispatcher,
        )

        controller.playChannel(gateway, testChannel("1"), listOf(aceSource("s1", "1", "ace-1")))
        runCurrent()
        controller.playChannel(gateway, testChannel("2"), listOf(aceSource("s2", "2", "ace-2")))
        runCurrent()
        controller.playChannel(gateway, testChannel("3"), listOf(aceSource("s3", "3", "ace-3")))
        runCurrent()

        // Resuelven fuera de orden: primero 2, luego 3, luego 1.
        deferreds.getValue("ace-2").complete(SessionResponse("sid-2", "pid-2", "/v1/hls/sid-2/index.m3u8"))
        runCurrent()
        deferreds.getValue("ace-3").complete(SessionResponse("sid-3", "pid-3", "/v1/hls/sid-3/index.m3u8"))
        runCurrent()
        deferreds.getValue("ace-1").complete(SessionResponse("sid-1", "pid-1", "/v1/hls/sid-1/index.m3u8"))
        runCurrent()

        assertEquals(1, engine.preparedCalls.size)
        assertEquals(3L, engine.preparedCalls.single().generation)
        assertEquals("3", controller.uiState.value.channel?.id)
        assertEquals(
            setOf("sid-1" to "pid-1", "sid-2" to "pid-2"),
            gateway.releasedViewers.toSet(),
        )
        assertEquals(2, gateway.releasedViewers.size)

        controller.stop()
        runCurrent()
        assertEquals(3, gateway.releasedViewers.size)
        assertTrue(gateway.releasedViewers.contains("sid-3" to "pid-3"))
        mainScope.cancel()
        cleanupScope.cancel()
    }

    @Test
    fun staleEngineCallbacksFromPreviousGenerationAreIgnored() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val mainScope = CoroutineScope(SupervisorJob() + dispatcher)
        val cleanupScope = CoroutineScope(SupervisorJob() + dispatcher)
        val engine = FakePlaybackEngine()
        val deferredB = CompletableDeferred<SessionResponse>()
        val gateway = FakePlaybackGateway(
            onOpenSession = { aceId ->
                if (aceId == "ace-b") deferredB.await()
                else SessionResponse("sid-a", "pid-a", "/v1/hls/sid-a/index.m3u8")
            },
        )
        val controller = PlaybackController(
            engine = engine,
            mainScope = mainScope,
            ioDispatcher = dispatcher,
            cleanupScope = cleanupScope,
            cleanupDispatcher = dispatcher,
        )

        val chA = testChannel("a")
        val srcA = aceSource("s-a", "a", "ace-a")
        val chB = testChannel("b")
        val srcB1 = aceSource("s-b1", "b", "ace-b", priority = 1)
        val srcB2 = aceSource("s-b2", "b", "ace-b2", priority = 2)

        controller.playChannel(gateway, chA, listOf(srcA))
        runCurrent()

        controller.playChannel(gateway, chB, listOf(srcB1, srcB2))
        runCurrent()

        // Llegan callbacks tardios de la generacion 1 (canal A).
        controller.onRenderedFirstFrame(generation = 1L)
        controller.onPlaybackStateChanged(generation = 1L, state = EnginePlaybackState.Ready)
        controller.onPlayerError(generation = 1L, kind = EngineErrorKind.Fatal, message = "stale error")
        runCurrent()

        // El canal B no debe haberse visto afectado ni haber saltado a s-b2.
        assertEquals("b", controller.uiState.value.channel?.id)
        assertEquals("s-b1", controller.uiState.value.source?.id)
        assertEquals(PlaybackPhase.Connecting, controller.uiState.value.phase)
        assertFalse(controller.uiState.value.hasRenderedFirstFrame)
        assertTrue(gateway.healthReports.isEmpty())

        deferredB.complete(SessionResponse("sid-b", "pid-b", "/v1/hls/sid-b/index.m3u8"))
        controller.release()
        runCurrent()
        mainScope.cancel()
        cleanupScope.cancel()
    }

    @Test
    fun stopAndReleaseClearStateAndDeleteSessionExactlyOnce() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val mainScope = CoroutineScope(SupervisorJob() + dispatcher)
        val cleanupScope = CoroutineScope(SupervisorJob() + dispatcher)
        val engine = FakePlaybackEngine()
        val gateway = FakePlaybackGateway()
        val controller = PlaybackController(
            engine = engine,
            mainScope = mainScope,
            ioDispatcher = dispatcher,
            cleanupScope = cleanupScope,
            cleanupDispatcher = dispatcher,
        )

        controller.playChannel(gateway, testChannel("a"), listOf(aceSource("s-a", "a", "ace-a")))
        runCurrent()
        engine.emitFirstFrame(1L)

        // Llamadas repetidas a stop() y despues release() solo deben lanzar un DELETE.
        controller.stop()
        controller.stop()
        controller.release()
        controller.release()
        runCurrent()

        val state = controller.uiState.value
        assertFalse(state.isActive)
        assertEquals(PlaybackPhase.Idle, state.phase)
        assertNull(state.channel)
        assertNull(state.source)
        assertEquals(listOf("sid-ace-a" to "pid-ace-a"), gateway.releasedViewers)
        assertEquals(1, engine.releaseCount)

        mainScope.cancel()
        cleanupScope.cancel()
    }

    @Test
    fun stopDuringInFlightOpen_releasesLateSessionAndDoesNotPrepareEngine() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val mainScope = CoroutineScope(SupervisorJob() + dispatcher)
        val cleanupScope = CoroutineScope(SupervisorJob() + dispatcher)
        val engine = FakePlaybackEngine()
        val openGate = CompletableDeferred<SessionResponse>()
        val gateway = FakePlaybackGateway(
            onOpenSession = { withContext(NonCancellable) { openGate.await() } },
        )
        val controller = PlaybackController(
            engine = engine,
            mainScope = mainScope,
            ioDispatcher = dispatcher,
            cleanupScope = cleanupScope,
            cleanupDispatcher = dispatcher,
        )

        controller.playChannel(gateway, testChannel("a"), listOf(aceSource("s-a", "a", "ace-a")))
        runCurrent()

        controller.stop()
        runCurrent()
        assertEquals(PlaybackPhase.Idle, controller.uiState.value.phase)

        openGate.complete(SessionResponse("sid-late", "pid-late", "/v1/hls/sid-late/index.m3u8"))
        runCurrent()

        assertTrue(engine.preparedCalls.isEmpty())
        assertEquals(listOf("sid-late" to "pid-late"), gateway.releasedViewers)
        assertEquals(PlaybackPhase.Idle, controller.uiState.value.phase)

        mainScope.cancel()
        cleanupScope.cancel()
    }

    @Test
    fun releaseAfterMainScopeCancellation_stillDeletesSessionOnCleanupScope() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val mainScope = CoroutineScope(SupervisorJob() + dispatcher)
        val cleanupScope = CoroutineScope(SupervisorJob() + dispatcher)
        val engine = FakePlaybackEngine()
        val gateway = FakePlaybackGateway()
        val controller = PlaybackController(
            engine = engine,
            mainScope = mainScope,
            ioDispatcher = dispatcher,
            cleanupScope = cleanupScope,
            cleanupDispatcher = dispatcher,
        )

        controller.playChannel(gateway, testChannel("a"), listOf(aceSource("s-a", "a", "ace-a")))
        runCurrent()
        engine.emitFirstFrame(1L)

        // Simula ViewModel.onCleared(): primero se cancela viewModelScope y se llama release().
        mainScope.cancel()
        controller.release()
        runCurrent()

        assertEquals(listOf("sid-ace-a" to "pid-ace-a"), gateway.releasedViewers)
        assertEquals(1, engine.releaseCount)
        cleanupScope.cancel()
    }

    @Test
    fun behindLiveWindowError_recoversLiveEdgeWithoutFailover() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val mainScope = CoroutineScope(SupervisorJob() + dispatcher)
        val cleanupScope = CoroutineScope(SupervisorJob() + dispatcher)
        val engine = FakePlaybackEngine()
        val gateway = FakePlaybackGateway()
        val controller = PlaybackController(
            engine = engine,
            mainScope = mainScope,
            ioDispatcher = dispatcher,
            cleanupScope = cleanupScope,
            cleanupDispatcher = dispatcher,
        )

        val ch = testChannel("a")
        val s1 = aceSource("s1", "a", "ace-1", priority = 1)
        val s2 = aceSource("s2", "a", "ace-2", priority = 2)

        controller.playChannel(gateway, ch, listOf(s1, s2))
        runCurrent()
        engine.emitFirstFrame(1L)

        engine.emitError(EngineErrorKind.BehindLiveWindow, generation = 1L)
        runCurrent()

        assertEquals(1, engine.seekToLiveEdgeCount)
        assertEquals("s1", controller.uiState.value.source?.id)
        assertEquals(1L, controller.uiState.value.generation)
        assertEquals(PlaybackPhase.Buffering, controller.uiState.value.phase)
        assertFalse(controller.uiState.value.hasTerminalError)
        assertEquals(PlaybackController.STATUS_RECONNECTING_LIVE, controller.uiState.value.statusMessage)
        assertTrue(gateway.releasedViewers.isEmpty())

        controller.release()
        runCurrent()
        mainScope.cancel()
        cleanupScope.cancel()
    }

    @Test
    fun fatalErrorTriggersAutomaticFailoverAndReportsHealth() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val mainScope = CoroutineScope(SupervisorJob() + dispatcher)
        val cleanupScope = CoroutineScope(SupervisorJob() + dispatcher)
        val engine = FakePlaybackEngine()
        val gateway = FakePlaybackGateway()
        val controller = PlaybackController(
            engine = engine,
            mainScope = mainScope,
            ioDispatcher = dispatcher,
            cleanupScope = cleanupScope,
            cleanupDispatcher = dispatcher,
        )

        val ch = testChannel("a")
        val s1 = aceSource("s1", "a", "ace-1", priority = 1)
        val s2 = aceSource("s2", "a", "ace-2", priority = 2)

        controller.playChannel(gateway, ch, listOf(s1, s2))
        runCurrent()
        assertEquals("s1", controller.uiState.value.source?.id)

        // Falla s1 en el motor -> debe reportar salud false, liberar sid-ace-1 y saltar a s2.
        engine.emitError(EngineErrorKind.Fatal, generation = 1L)
        runCurrent()

        assertEquals("s2", controller.uiState.value.source?.id)
        assertEquals(2L, controller.uiState.value.generation)
        assertEquals(listOf("sid-ace-1" to "pid-ace-1"), gateway.releasedViewers)
        assertEquals(listOf("s1" to false), gateway.healthReports)

        // s2 renderiza primer frame -> reporta salud true una sola vez.
        engine.emitFirstFrame(2L)
        engine.emitFirstFrame(2L)
        runCurrent()

        assertEquals(PlaybackPhase.Playing, controller.uiState.value.phase)
        assertTrue(controller.uiState.value.hasRenderedFirstFrame)
        assertEquals(listOf("s1" to false, "s2" to true), gateway.healthReports)

        controller.release()
        runCurrent()
        mainScope.cancel()
        cleanupScope.cancel()
    }

    @Test
    fun gatewayAuthAndRateLimitErrors_enterTerminalErrorWithoutFailover() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val mainScope = CoroutineScope(SupervisorJob() + dispatcher)
        val cleanupScope = CoroutineScope(SupervisorJob() + dispatcher)
        val engine = FakePlaybackEngine()

        var nextCode = 401
        val gateway = FakePlaybackGateway(
            onOpenSession = { throw GatewayException("denegado", statusCode = nextCode) },
        )
        val controller = PlaybackController(
            engine = engine,
            mainScope = mainScope,
            ioDispatcher = dispatcher,
            cleanupScope = cleanupScope,
            cleanupDispatcher = dispatcher,
        )

        val ch = testChannel("a")
        val sources = listOf(
            aceSource("s1", "a", "ace-1", priority = 1),
            aceSource("s2", "a", "ace-2", priority = 2),
        )

        for (code in listOf(401, 403, 429)) {
            nextCode = code
            gateway.openedAceIds.clear()
            controller.playChannel(gateway, ch, sources)
            runCurrent()

            assertEquals("HTTP $code no debe hacer failover", listOf("ace-1"), gateway.openedAceIds)
            assertEquals(PlaybackPhase.Error, controller.uiState.value.phase)
            assertTrue(controller.uiState.value.hasTerminalError)
        }

        controller.release()
        runCurrent()
        mainScope.cancel()
        cleanupScope.cancel()
    }

    @Test
    fun manualSourcePick_doesNotAutoFailoverAndTryNextAlternativeAvoidsPingPong() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val mainScope = CoroutineScope(SupervisorJob() + dispatcher)
        val cleanupScope = CoroutineScope(SupervisorJob() + dispatcher)
        val engine = FakePlaybackEngine()
        val gateway = FakePlaybackGateway()
        val controller = PlaybackController(
            engine = engine,
            mainScope = mainScope,
            ioDispatcher = dispatcher,
            cleanupScope = cleanupScope,
            cleanupDispatcher = dispatcher,
        )

        val ch = testChannel("a")
        val s1 = aceSource("s1", "a", "ace-1", priority = 1)
        val s2 = aceSource("s2", "a", "ace-2", priority = 2)

        controller.playChannel(gateway, ch, listOf(s1, s2))
        runCurrent()
        engine.emitFirstFrame(1L)

        // Elegimos s2 manualmente -> si falla, entra en error terminal sin volver a s1.
        controller.selectSource(s2)
        runCurrent()
        assertEquals("s2", controller.uiState.value.source?.id)

        engine.emitError(EngineErrorKind.Fatal, generation = 2L)
        runCurrent()
        assertEquals(PlaybackPhase.Error, controller.uiState.value.phase)
        assertTrue(controller.uiState.value.hasTerminalError)
        assertEquals(PlaybackController.STATUS_MANUAL_SOURCE_FAILED, controller.uiState.value.statusMessage)

        // Reiniciamos en automatico y probamos "Probar siguiente fuente" sin ping-pong.
        controller.playChannel(gateway, ch, listOf(s1, s2))
        runCurrent()
        assertEquals("s1", controller.uiState.value.source?.id)

        assertTrue(controller.tryNextAlternativeSource())
        runCurrent()
        assertEquals("s2", controller.uiState.value.source?.id)

        // Ya fallaron s1 y s2: no debe volver a s1.
        assertFalse(controller.tryNextAlternativeSource())
        assertFalse(controller.uiState.value.hasAlternativeSource)

        controller.release()
        runCurrent()
        mainScope.cancel()
        cleanupScope.cancel()
    }

    @Test
    fun directHlsSource_preparesDirectlyWithoutAuthOrRemoteSession() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val mainScope = CoroutineScope(SupervisorJob() + dispatcher)
        val cleanupScope = CoroutineScope(SupervisorJob() + dispatcher)
        val engine = FakePlaybackEngine()
        val gateway = FakePlaybackGateway()
        val controller = PlaybackController(
            engine = engine,
            mainScope = mainScope,
            ioDispatcher = dispatcher,
            cleanupScope = cleanupScope,
            cleanupDispatcher = dispatcher,
        )

        val ch = testChannel("tdt")
        val src = Source(
            id = "s-hls",
            channelId = "tdt",
            acestreamId = "",
            kind = "hls",
            hlsUrl = "https://stream.ejemplo.test/live.m3u8",
        )

        controller.playChannel(gateway, ch, listOf(src))
        runCurrent()

        assertTrue(gateway.openedAceIds.isEmpty())
        assertEquals(1, engine.preparedCalls.size)
        assertEquals("https://stream.ejemplo.test/live.m3u8", engine.preparedCalls.single().uri)
        assertNull(engine.preparedCalls.single().authorizationHeader)

        // Una fuente HLS con URL HTTP no loopback entra en error limpio sin preparar el motor
        val unsafeSrc = Source(
            id = "s-hls-unsafe",
            channelId = "tdt",
            acestreamId = "",
            kind = "hls",
            hlsUrl = "http://inseguro.ejemplo.test/live.m3u8",
        )
        controller.playChannel(gateway, ch, listOf(unsafeSrc), manualSourceId = "s-hls-unsafe", manual = true)
        runCurrent()
        assertEquals(1, engine.preparedCalls.size)
        assertEquals(PlaybackPhase.Error, controller.uiState.value.phase)
        assertTrue(controller.uiState.value.hasTerminalError)

        controller.stop()
        runCurrent()
        assertTrue(gateway.releasedViewers.isEmpty())
        mainScope.cancel()
        cleanupScope.cancel()
    }

    @Test
    fun backgroundSuspendAndForegroundResume_releasesAndReopensSessionCleanly() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val mainScope = CoroutineScope(SupervisorJob() + dispatcher)
        val cleanupScope = CoroutineScope(SupervisorJob() + dispatcher)
        val engine = FakePlaybackEngine()
        var openCount = 0
        val gateway = FakePlaybackGateway(
            onOpenSession = {
                openCount += 1
                SessionResponse("sid-$openCount", "pid-$openCount", "/v1/hls/sid-$openCount/index.m3u8")
            },
        )
        val controller = PlaybackController(
            engine = engine,
            mainScope = mainScope,
            ioDispatcher = dispatcher,
            cleanupScope = cleanupScope,
            cleanupDispatcher = dispatcher,
        )

        // ON_START inicial sin suspension previa debe ser no-op.
        controller.resumeFromBackground()
        assertTrue(gateway.openedAceIds.isEmpty())

        controller.playChannel(gateway, testChannel("a"), listOf(aceSource("s1", "a", "ace-1")))
        runCurrent()
        engine.emitFirstFrame(1L)
        assertEquals(PlaybackPhase.Playing, controller.uiState.value.phase)

        // App pasa a segundo plano -> para motor y libera sid-1.
        controller.suspendForBackground()
        runCurrent()
        assertEquals(listOf("sid-1" to "pid-1"), gateway.releasedViewers)
        assertEquals(PlaybackPhase.Paused, controller.uiState.value.phase)
        assertEquals(EnginePlaybackState.Idle, engine.playbackState)

        // App vuelve a primer plano -> reabre nueva sesion sid-2.
        controller.resumeFromBackground()
        runCurrent()
        assertEquals(2, openCount)
        assertEquals("http://127.0.0.1:8080/v1/hls/sid-2/index.m3u8", engine.preparedCalls.last().uri)

        controller.release()
        runCurrent()
        assertEquals(listOf("sid-1" to "pid-1", "sid-2" to "pid-2"), gateway.releasedViewers)
        mainScope.cancel()
        cleanupScope.cancel()
    }

    @Test
    fun togglePlayPauseAndStatPollingUpdateUiStateAndStopOnSwitch() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val mainScope = CoroutineScope(SupervisorJob() + dispatcher)
        val cleanupScope = CoroutineScope(SupervisorJob() + dispatcher)
        val engine = FakePlaybackEngine()
        val gateway = FakePlaybackGateway(
            onSessionStat = {
                SessionStatResponse(
                    available = true,
                    stat = SessionTelemetry(status = "dl", peers = 19, speedDown = 420.0),
                )
            },
        )
        val controller = PlaybackController(
            engine = engine,
            mainScope = mainScope,
            ioDispatcher = dispatcher,
            cleanupScope = cleanupScope,
            cleanupDispatcher = dispatcher,
        )

        controller.playChannel(gateway, testChannel("a"), listOf(aceSource("s1", "a", "ace-1")))
        runCurrent()
        engine.emitFirstFrame(1L)
        assertEquals(PlaybackPhase.Playing, controller.uiState.value.phase)

        // Avanza el reloj para disparar un poll de telemetria.
        advanceTimeBy(StatPoll.FAST_MS + 10L)
        runCurrent()
        assertEquals(19, controller.uiState.value.telemetry?.peers)
        assertEquals(listOf("sid-ace-1"), gateway.statPolls)

        // Pausa y reanudacion via togglePlayPause / setPlayWhenReady.
        controller.togglePlayPause()
        assertFalse(controller.uiState.value.playWhenReady)
        assertEquals(PlaybackPhase.Paused, controller.uiState.value.phase)

        controller.setPlayWhenReady(true)
        assertTrue(controller.uiState.value.playWhenReady)
        assertEquals(PlaybackPhase.Playing, controller.uiState.value.phase)

        // Al detener no deben llegar mas polls.
        controller.stop()
        runCurrent()
        advanceTimeBy(StatPoll.SLOW_MS * 2)
        runCurrent()
        assertEquals(1, gateway.statPolls.size)
        assertNull(controller.uiState.value.telemetry)

        mainScope.cancel()
        cleanupScope.cancel()
    }

    @Test
    fun networkExceptionOnSingleSourceChannel_entersTerminalErrorCleanly() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val mainScope = CoroutineScope(SupervisorJob() + dispatcher)
        val cleanupScope = CoroutineScope(SupervisorJob() + dispatcher)
        val engine = FakePlaybackEngine()
        val gateway = FakePlaybackGateway(
            onOpenSession = { throw IOException("sin conexion") },
        )
        val controller = PlaybackController(
            engine = engine,
            mainScope = mainScope,
            ioDispatcher = dispatcher,
            cleanupScope = cleanupScope,
            cleanupDispatcher = dispatcher,
        )

        controller.playChannel(gateway, testChannel("a"), listOf(aceSource("s1", "a", "ace-1")))
        runCurrent()

        assertEquals(PlaybackPhase.Error, controller.uiState.value.phase)
        assertTrue(controller.uiState.value.hasTerminalError)
        assertEquals(listOf("s1" to false), gateway.healthReports)
        assertTrue(gateway.releasedViewers.isEmpty())

        controller.release()
        runCurrent()
        mainScope.cancel()
        cleanupScope.cancel()
    }

    @Test
    fun playSameActiveChannelAfterFailover_reusesActiveSessionWithoutReopening() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val mainScope = CoroutineScope(SupervisorJob() + dispatcher)
        val cleanupScope = CoroutineScope(SupervisorJob() + dispatcher)
        val engine = FakePlaybackEngine()
        val gateway = FakePlaybackGateway()
        val controller = PlaybackController(
            engine = engine,
            mainScope = mainScope,
            ioDispatcher = dispatcher,
            cleanupScope = cleanupScope,
            cleanupDispatcher = dispatcher,
        )

        val ch = testChannel("a", "Red Arena Liga")
        val s1 = aceSource("s1", "a", "ace-1", priority = 1)
        val s2 = aceSource("s2", "a", "ace-2", priority = 2)

        controller.playChannel(gateway, ch, listOf(s1, s2))
        runCurrent()
        engine.emitError(EngineErrorKind.Fatal, generation = 1L)
        runCurrent()
        engine.emitFirstFrame(2L)
        assertEquals("s2", controller.uiState.value.source?.id)
        assertEquals(PlaybackPhase.Playing, controller.uiState.value.phase)

        val opensBeforeReturn = gateway.openedAceIds.size
        val preparesBeforeReturn = engine.preparedCalls.size
        val stopsBeforeReturn = engine.stopAndClearCount
        val releasesBeforeReturn = gateway.releasedViewers.size

        // Al volver desde Home pulsando el mismo canal, no debe reabrir s1 ni recrear la sesion.
        controller.playChannel(gateway, ch, listOf(s1, s2))
        runCurrent()

        assertEquals("s2", controller.uiState.value.source?.id)
        assertEquals(2L, controller.uiState.value.generation)
        assertEquals(opensBeforeReturn, gateway.openedAceIds.size)
        assertEquals(preparesBeforeReturn, engine.preparedCalls.size)
        assertEquals(stopsBeforeReturn, engine.stopAndClearCount)
        assertEquals(releasesBeforeReturn, gateway.releasedViewers.size)

        // Detener desde el mini-reproductor libera s2 exactamente una vez.
        controller.stop()
        controller.stop()
        runCurrent()
        assertFalse(controller.uiState.value.isMiniPlayerVisible)
        assertEquals(listOf("sid-ace-1" to "pid-ace-1", "sid-ace-2" to "pid-ace-2"), gateway.releasedViewers)

        mainScope.cancel()
        cleanupScope.cancel()
    }
}
