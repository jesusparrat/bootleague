package es.bootleague.tv.playback

import es.bootleague.tv.domain.Channel
import es.bootleague.tv.domain.Source
import es.bootleague.tv.gateway.GatewayException
import es.bootleague.tv.runSuspendCatchingSuspend
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Controlador de reproduccion confinado al hilo principal (sin Mutex ni actor).
 *
 * Invariantes:
 * - Cada apertura, cambio de fuente, parada o suspension incrementa `generation`,
 *   invalidando cualquier respuesta de red o callback de ExoPlayer anterior.
 * - Antes de abrir una sesion nueva se detiene el motor de forma sincrona y se libera
 *   el [SessionLease] previo sin bloquear el zapping.
 * - Si una apertura se cancela justo cuando el gateway devuelve sesion, o al cerrar la app,
 *   la liberacion (`DELETE`) corre en [cleanupScope] con [NonCancellable] para no filtrar sesiones.
 */
class PlaybackController(
    private val engine: PlaybackEngine,
    private val mainScope: CoroutineScope,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val cleanupScope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
    private val cleanupDispatcher: CoroutineDispatcher = Dispatchers.IO,
) : PlaybackEngineListener {

    private val _uiState = MutableStateFlow(PlaybackUiState())
    val uiState: StateFlow<PlaybackUiState> = _uiState.asStateFlow()

    private var generation: Long = 0L
    private var openingJob: Job? = null
    private var statPollJob: Job? = null
    private var activeLease: SessionLease? = null

    private var currentGateway: PlaybackGateway? = null
    private var activeChannel: Channel? = null
    private var activeSource: Source? = null
    private var activeSources: List<Source> = emptyList()
    private val round = PlaybackRoundState()

    private var suspendedForBackground: Boolean = false
    private var released: Boolean = false

    init {
        engine.setListener(this)
    }

    fun playChannel(
        gateway: PlaybackGateway,
        channel: Channel,
        sources: List<Source>,
        manualSourceId: String? = null,
        manual: Boolean = false,
    ) {
        if (released) return
        val source = sources.firstOrNull { it.id == manualSourceId } ?: sources.firstOrNull() ?: return

        val current = _uiState.value
        val sameActiveChannel = activeChannel?.id == channel.id &&
            currentGateway == gateway &&
            manualSourceId == null &&
            !suspendedForBackground &&
            current.phase != PlaybackPhase.Idle &&
            current.phase != PlaybackPhase.Error
        if (sameActiveChannel) {
            return
        }

        round.reset(manual = manual)
        startSourceAttempt(
            gateway = gateway,
            channel = channel,
            source = source,
            sources = sources,
            statusMessage = STATUS_CONNECTING,
        )
    }

    fun selectSource(source: Source) {
        if (released) return
        val gateway = currentGateway ?: return
        val channel = activeChannel ?: return
        if (activeSources.none { it.id == source.id }) return

        val current = _uiState.value
        if (activeSource?.id == source.id &&
            !suspendedForBackground &&
            current.phase != PlaybackPhase.Idle &&
            current.phase != PlaybackPhase.Error
        ) {
            return
        }

        round.reset(manual = true)
        startSourceAttempt(
            gateway = gateway,
            channel = channel,
            source = source,
            sources = activeSources,
            statusMessage = STATUS_CONNECTING,
        )
    }

    fun tryNextAlternativeSource(): Boolean {
        if (released) return false
        val gateway = currentGateway ?: return false
        val channel = activeChannel ?: return false
        val current = activeSource ?: return false

        round.markFailed(current.id)
        val next = round.pickNextAlternative(activeSources, current.id) ?: run {
            _uiState.value = _uiState.value.copy(hasAlternativeSource = false)
            return false
        }
        startSourceAttempt(
            gateway = gateway,
            channel = channel,
            source = next,
            sources = activeSources,
            statusMessage = STATUS_SWITCHING_SOURCE,
        )
        return true
    }

    fun togglePlayPause() {
        if (released) return
        val current = _uiState.value
        if (!current.isActive || current.hasTerminalError) return
        setPlayWhenReady(!engine.playWhenReady)
    }

    fun setPlayWhenReady(play: Boolean) {
        if (released) return
        val current = _uiState.value
        if (!current.isActive || current.hasTerminalError) return
        engine.setPlayWhenReady(play)
        val ready = engine.playbackState == EnginePlaybackState.Ready
        val nextPhase = when {
            ready && play -> PlaybackPhase.Playing
            ready && !play -> PlaybackPhase.Paused
            !play && current.hasRenderedFirstFrame -> PlaybackPhase.Paused
            else -> current.phase
        }
        _uiState.value = current.copy(
            playWhenReady = play,
            isPlaying = ready && play,
            phase = nextPhase,
        )
    }

    fun stop() {
        if (released) return
        generation += 1L
        cancelJobs()
        engine.stopAndClear()
        releaseActiveLease()
        clearPlaybackTarget()
        _uiState.value = PlaybackUiState(generation = generation)
    }

    /**
     * Llamado desde `MainActivity` en `ON_STOP` cuando NO es cambio de configuracion.
     * Detiene ExoPlayer y libera la sesion remota para no filtrar espectadores en segundo plano.
     */
    fun suspendForBackground() {
        if (released) return
        if (activeChannel == null || activeSource == null) return
        generation += 1L
        cancelJobs()
        engine.stopAndClear()
        releaseActiveLease()
        suspendedForBackground = true

        val current = _uiState.value
        _uiState.value = current.copy(
            phase = if (current.hasTerminalError) PlaybackPhase.Error else PlaybackPhase.Paused,
            isBuffering = false,
            isPlaying = false,
            playWhenReady = false,
            generation = generation,
        )
    }

    /**
     * Llamado desde `MainActivity` en `ON_START`.
     * Solo reabre si previamente se suspendio por segundo plano; el `ON_START` inicial es no-op.
     */
    fun resumeFromBackground() {
        if (released) return
        if (!suspendedForBackground) return
        suspendedForBackground = false

        val gateway = currentGateway
        val channel = activeChannel
        val source = activeSource
        if (gateway == null || channel == null || source == null) return

        round.clearFailures()
        startSourceAttempt(
            gateway = gateway,
            channel = channel,
            source = source,
            sources = activeSources,
            statusMessage = STATUS_CONNECTING,
        )
    }

    fun release() {
        if (released) return
        released = true
        generation += 1L
        cancelJobs()
        releaseActiveLease()
        clearPlaybackTarget()
        engine.release()
        _uiState.value = PlaybackUiState(generation = generation)
    }

    override fun onRenderedFirstFrame(generation: Long) {
        if (generation != this.generation || released) return
        val play = engine.playWhenReady
        _uiState.value = _uiState.value.copy(
            phase = if (play) PlaybackPhase.Playing else PlaybackPhase.Paused,
            statusMessage = STATUS_PLAYING,
            hasRenderedFirstFrame = true,
            isBuffering = false,
            isPlaying = play,
            playWhenReady = play,
            hasTerminalError = false,
        )
        val gateway = currentGateway
        val source = activeSource
        if (gateway != null && source != null && !round.healthReportedForAttempt) {
            round.healthReportedForAttempt = true
            reportHealthBestEffort(gateway, source.id, ok = true)
        }
    }

    override fun onPlaybackStateChanged(generation: Long, state: EnginePlaybackState) {
        if (generation != this.generation || released) return
        val current = _uiState.value
        if (current.phase == PlaybackPhase.Error || current.phase == PlaybackPhase.Idle) return

        val play = engine.playWhenReady
        val buffering = state == EnginePlaybackState.Buffering
        val playing = state == EnginePlaybackState.Ready && play
        val nextPhase = when (state) {
            EnginePlaybackState.Buffering -> {
                if (current.hasRenderedFirstFrame) PlaybackPhase.Buffering else PlaybackPhase.Connecting
            }
            EnginePlaybackState.Ready -> {
                if (play) PlaybackPhase.Playing else PlaybackPhase.Paused
            }
            EnginePlaybackState.Ended -> PlaybackPhase.Buffering
            EnginePlaybackState.Idle -> current.phase
        }

        _uiState.value = current.copy(
            phase = nextPhase,
            isBuffering = buffering,
            isPlaying = playing,
            playWhenReady = play,
        )
    }

    override fun onPlayWhenReadyChanged(generation: Long, playWhenReady: Boolean) {
        if (generation != this.generation || released) return
        val current = _uiState.value
        if (current.phase == PlaybackPhase.Error || current.phase == PlaybackPhase.Idle) return

        val ready = engine.playbackState == EnginePlaybackState.Ready
        val nextPhase = when {
            ready && playWhenReady -> PlaybackPhase.Playing
            ready && !playWhenReady -> PlaybackPhase.Paused
            !playWhenReady && current.hasRenderedFirstFrame -> PlaybackPhase.Paused
            else -> current.phase
        }

        _uiState.value = current.copy(
            phase = nextPhase,
            playWhenReady = playWhenReady,
            isPlaying = ready && playWhenReady,
        )
    }

    override fun onPlayerError(generation: Long, kind: EngineErrorKind, message: String?) {
        if (generation != this.generation || released) return
        if (kind == EngineErrorKind.BehindLiveWindow) {
            _uiState.value = _uiState.value.copy(
                phase = PlaybackPhase.Buffering,
                statusMessage = STATUS_RECONNECTING_LIVE,
                isBuffering = true,
                isPlaying = false,
                hasTerminalError = false,
            )
            engine.seekToLiveEdgeAndPrepare()
            return
        }
        handlePlaybackFailure(
            expectedGeneration = generation,
            statusOnError = STATUS_PLAYBACK_ERROR,
        )
    }

    private fun startSourceAttempt(
        gateway: PlaybackGateway,
        channel: Channel,
        source: Source,
        sources: List<Source>,
        statusMessage: String,
    ) {
        val myGeneration = ++generation
        cancelJobs()
        engine.stopAndClear()
        releaseActiveLease()

        currentGateway = gateway
        activeChannel = channel
        activeSource = source
        activeSources = sources
        suspendedForBackground = false
        round.markAttempt(source.id)

        val hasAlt = round.pickNextAlternative(sources, source.id) != null
        _uiState.value = PlaybackUiState(
            channel = channel,
            source = source,
            sources = sources,
            phase = PlaybackPhase.Connecting,
            statusMessage = statusMessage,
            telemetry = null,
            hasRenderedFirstFrame = false,
            isBuffering = true,
            isPlaying = false,
            playWhenReady = true,
            hasTerminalError = false,
            hasAlternativeSource = hasAlt,
            generation = myGeneration,
        )

        val directUrl = source.directHlsUrl()
        if (directUrl != null) {
            engine.prepareHls(
                uri = directUrl,
                generation = myGeneration,
                authorizationHeader = null,
            )
            return
        }

        val aceId = source.acestreamId?.trim().orEmpty()
        if (aceId.isEmpty()) {
            handleOpenFailure(
                expectedGeneration = myGeneration,
                error = GatewayException(
                    if (source.kind == "hls") {
                        "Esta fuente HLS no tiene una dirección segura compatible."
                    } else {
                        "Esta fuente no tiene una señal compatible."
                    },
                ),
            )
            return
        }

        val job = mainScope.launch {
            var openedLease: SessionLease? = null
            try {
                val session = withContext(ioDispatcher) {
                    val response = gateway.openSession(aceId)
                    // Capturamos la sesion inmediatamente antes de salir de withContext para que
                    // una cancelacion durante el cambio de hilo nunca pierda el DELETE.
                    openedLease = SessionLease(gateway, response.sessionId, response.playbackId)
                    response
                }
                val lease = openedLease!!
                if (generation != myGeneration || released) {
                    lease.releaseOnce(cleanupScope, cleanupDispatcher)
                    return@launch
                }
                activeLease = lease
                val manifestUrl = gateway.resolveManifestUrl(session.manifestUrl)
                engine.prepareHls(
                    uri = manifestUrl,
                    generation = myGeneration,
                    authorizationHeader = gateway.authorizationHeader(),
                )
                startStatPolling(myGeneration, gateway, session.sessionId)
            } catch (cancelled: CancellationException) {
                val orphan = openedLease
                if (orphan != null && orphan !== activeLease) {
                    orphan.releaseOnce(cleanupScope, cleanupDispatcher)
                }
                throw cancelled
            } catch (error: Exception) {
                val orphan = openedLease
                if (orphan != null && orphan !== activeLease) {
                    orphan.releaseOnce(cleanupScope, cleanupDispatcher)
                }
                if (generation == myGeneration && !released) {
                    handleOpenFailure(myGeneration, error)
                }
            }
        }
        openingJob = job
        job.invokeOnCompletion {
            if (openingJob === job) {
                openingJob = null
            }
        }
    }

    private fun startStatPolling(
        expectedGeneration: Long,
        gateway: PlaybackGateway,
        sessionId: String,
    ) {
        statPollJob?.cancel()
        val job = mainScope.launch {
            var stablePolls = 0
            var playingStable = false
            while (isActive && generation == expectedGeneration && !released) {
                val playing = engine.playbackState == EnginePlaybackState.Ready && engine.playWhenReady
                val delayMs = StatPoll.intervalMs(playing, stablePolls)
                delay(delayMs)
                if (generation != expectedGeneration || released) break
                val stat = withContext(ioDispatcher) {
                    runSuspendCatchingSuspend { gateway.sessionStat(sessionId).stat }.getOrNull()
                }
                if (generation != expectedGeneration || released) break
                if (stat != null) {
                    _uiState.value = _uiState.value.copy(telemetry = stat)
                    if (playing && stat.status == "dl") {
                        stablePolls += 1
                        playingStable = true
                    } else if (!playingStable) {
                        stablePolls = 0
                    }
                }
            }
        }
        statPollJob = job
        job.invokeOnCompletion {
            if (statPollJob === job) {
                statPollJob = null
            }
        }
    }

    private fun handleOpenFailure(
        expectedGeneration: Long,
        error: Exception,
    ) {
        if (expectedGeneration != generation || released) return
        if (error is GatewayException) {
            when (error.statusCode) {
                401 -> {
                    enterTerminalError(
                        "Este dispositivo ya no tiene acceso. Vuelve a vincularlo en Ajustes.",
                    )
                    return
                }
                403 -> {
                    enterTerminalError("No tienes permiso para reproducir este canal.")
                    return
                }
                429 -> {
                    enterTerminalError(
                        "Demasiadas peticiones ahora mismo. Espera unos segundos y prueba de nuevo.",
                    )
                    return
                }
            }
        }
        val detail = (error as? GatewayException)?.message ?: "No se ha podido abrir el canal."
        handlePlaybackFailure(expectedGeneration, statusOnError = detail)
    }

    private fun handlePlaybackFailure(
        expectedGeneration: Long,
        statusOnError: String,
    ) {
        if (expectedGeneration != generation || released) return
        val gateway = currentGateway ?: return
        val channel = activeChannel ?: return
        val failedSource = activeSource ?: return

        reportHealthBestEffort(gateway, failedSource.id, ok = false)
        round.markFailed(failedSource.id)

        if (round.manualSourcePick) {
            enterTerminalError(STATUS_MANUAL_SOURCE_FAILED)
            return
        }

        val next = round.pickFailover(activeSources)
        if (next == null) {
            val message = if (activeSources.size <= 1) statusOnError else STATUS_ALL_SOURCES_FAILED
            enterTerminalError(message)
            return
        }

        startSourceAttempt(
            gateway = gateway,
            channel = channel,
            source = next,
            sources = activeSources,
            statusMessage = STATUS_SWITCHING_SOURCE,
        )
    }

    private fun enterTerminalError(message: String) {
        cancelJobs()
        engine.stopAndClear()
        releaseActiveLease()
        val currentSourceId = activeSource?.id
        val hasAlt = currentSourceId != null &&
            round.pickNextAlternative(activeSources, currentSourceId) != null
        _uiState.value = _uiState.value.copy(
            phase = PlaybackPhase.Error,
            statusMessage = message,
            telemetry = null,
            isBuffering = false,
            isPlaying = false,
            playWhenReady = false,
            hasTerminalError = true,
            hasAlternativeSource = hasAlt,
        )
    }

    private fun reportHealthBestEffort(
        gateway: PlaybackGateway,
        sourceId: String,
        ok: Boolean,
    ) {
        cleanupScope.launch(cleanupDispatcher + NonCancellable) {
            runSuspendCatchingSuspend {
                gateway.reportSourceHealth(sourceId, ok)
            }
        }
    }

    private fun releaseActiveLease() {
        val lease = activeLease
        activeLease = null
        lease?.releaseOnce(cleanupScope, cleanupDispatcher)
    }

    private fun cancelJobs() {
        openingJob?.cancel()
        openingJob = null
        statPollJob?.cancel()
        statPollJob = null
    }

    private fun clearPlaybackTarget() {
        currentGateway = null
        activeChannel = null
        activeSource = null
        activeSources = emptyList()
        suspendedForBackground = false
        round.reset(manual = false)
    }

    companion object {
        const val STATUS_CONNECTING = "Conectando señal..."
        const val STATUS_PLAYING = "Señal en marcha."
        const val STATUS_RECONNECTING_LIVE = "Volviendo al directo..."
        const val STATUS_PLAYBACK_ERROR = "Error de reproducción."
        const val STATUS_SWITCHING_SOURCE = "Cambiando a otra fuente del canal."
        const val STATUS_MANUAL_SOURCE_FAILED = "No llega señal de esta fuente."
        const val STATUS_ALL_SOURCES_FAILED = "Ninguna fuente de este canal ha respondido."
    }
}
