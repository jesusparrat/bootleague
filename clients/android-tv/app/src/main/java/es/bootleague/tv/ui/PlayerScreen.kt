package es.bootleague.tv.ui

import android.view.ViewGroup
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.ui.PlayerView
import androidx.tv.material3.Button
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.OutlinedButton
import androidx.tv.material3.Text
import es.bootleague.tv.ActivePlayback
import es.bootleague.tv.AppViewModel
import es.bootleague.tv.runSuspendCatchingSuspend
import es.bootleague.tv.domain.SessionTelemetry
import es.bootleague.tv.domain.Source
import es.bootleague.tv.gateway.GatewayClient
import es.bootleague.tv.gateway.GatewayException
import es.bootleague.tv.playback.BootLeagueLoadErrorHandlingPolicy
import es.bootleague.tv.playback.StatPoll
import es.bootleague.tv.playback.TelemetryFormat
import es.bootleague.tv.ui.theme.BootLeagueThemeTokens
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.coroutines.coroutineContext

@OptIn(ExperimentalTvMaterial3Api::class, UnstableApi::class)
@Composable
fun PlayerScreen(
    client: GatewayClient,
    appViewModel: AppViewModel,
    active: ActivePlayback,
    onClose: () -> Unit,
    onSourceChanged: (ActivePlayback) -> Unit,
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()
    val currentActive by rememberUpdatedState(active)
    val currentOnSourceChanged by rememberUpdatedState(onSourceChanged)
    val currentOnClose by rememberUpdatedState(onClose)

    var statusMessage by remember { mutableStateOf("El motor está buscando pares.") }
    var telemetry by remember { mutableStateOf<SessionTelemetry?>(null) }
    var stablePolls by remember { mutableIntStateOf(0) }
    var pollPaused by remember { mutableStateOf(false) }
    var sessionId by remember { mutableStateOf<String?>(null) }
    var playbackId by remember { mutableStateOf<String?>(null) }
    var sessionReleasedOnStop by remember { mutableStateOf(false) }
    var startPlaybackJob by remember { mutableStateOf<Job?>(null) }

    val httpFactory = remember(client) {
        DefaultHttpDataSource.Factory()
            .setAllowCrossProtocolRedirects(false)
            .setDefaultRequestProperties(
                mapOf("Authorization" to client.authorizationHeader()),
            )
    }

    val exoPlayer = remember(context) {
        ExoPlayer.Builder(context).build()
    }

    DisposableEffect(exoPlayer, appViewModel) {
        val listener = object : Player.Listener {
            override fun onRenderedFirstFrame() {
                statusMessage = "Señal en marcha."
                val playback = currentActive
                appViewModel.reportSourceHealthBestEffort(playback.source.id, ok = true)
            }

            override fun onPlayerError(error: PlaybackException) {
                statusMessage = "Error de reproducción."
                val playback = currentActive
                handlePlaybackFailure(
                    appViewModel = appViewModel,
                    active = playback,
                    failedSourceId = playback.source.id,
                    onSourceChanged = currentOnSourceChanged,
                    onStatus = { statusMessage = it },
                )
            }
        }
        exoPlayer.addListener(listener)
        onDispose {
            exoPlayer.removeListener(listener)
        }
    }

    suspend fun releaseSessionAsync(clearLocal: Boolean = true) {
        val sid = sessionId
        val pid = playbackId
        if (clearLocal) {
            sessionId = null
            playbackId = null
        }
        if (sid != null && pid != null) {
            withContext(Dispatchers.IO) {
                runSuspendCatchingSuspend { client.releaseViewer(sid, pid) }
            }
        }
    }

    fun releaseSessionFireAndForget() {
        val sid = sessionId
        val pid = playbackId
        sessionId = null
        playbackId = null
        if (sid != null && pid != null) {
            appViewModel.releaseViewerBestEffort(sid, pid)
        }
    }

    suspend fun startPlayback(source: Source) {
        releaseSessionAsync()
        appViewModel.markAttempt(source.id)
        statusMessage = "El motor está buscando pares."
        telemetry = null
        stablePolls = 0
        sessionReleasedOnStop = false
        val session = withContext(Dispatchers.IO) {
            client.openSession(source.acestreamId)
        }
        sessionId = session.sessionId
        playbackId = session.playbackId
        val manifest = client.resolveManifestUrl(session.manifestUrl)
        val mediaSource = HlsMediaSource.Factory(httpFactory)
            .setLoadErrorHandlingPolicy(BootLeagueLoadErrorHandlingPolicy())
            .createMediaSource(MediaItem.fromUri(manifest))
        exoPlayer.setMediaSource(mediaSource)
        exoPlayer.prepare()
        exoPlayer.playWhenReady = true
    }

    suspend fun handleStartPlaybackError(source: Source, error: Exception) {
        if (error is CancellationException) throw error
        statusMessage = when (error) {
            is GatewayException -> error.message ?: "No se ha abierto la sesión."
            else -> "No se ha abierto la sesión."
        }
        handlePlaybackFailure(
            appViewModel = appViewModel,
            active = currentActive,
            failedSourceId = source.id,
            onSourceChanged = currentOnSourceChanged,
            onStatus = { statusMessage = it },
        )
    }

    LaunchedEffect(active.source.id) {
        val job = coroutineContext[Job]!!
        startPlaybackJob = job
        try {
            startPlayback(active.source)
        } catch (error: GatewayException) {
            handleStartPlaybackError(active.source, error)
        } catch (error: Exception) {
            if (error is CancellationException) throw error
            handleStartPlaybackError(active.source, error)
        } finally {
            if (startPlaybackJob === job) {
                startPlaybackJob = null
            }
        }
    }

    LaunchedEffect(sessionId, pollPaused, exoPlayer.playbackState) {
        val sid = sessionId ?: return@LaunchedEffect
        var playingStable = false
        while (isActive && sid == sessionId) {
            if (pollPaused) {
                delay(500)
                continue
            }
            val playing = exoPlayer.playbackState == Player.STATE_READY && exoPlayer.playWhenReady
            val delayMs = StatPoll.intervalMs(playing, stablePolls)
            delay(delayMs)
            val stat = withContext(Dispatchers.IO) {
                runSuspendCatchingSuspend { client.sessionStat(sid).stat }.getOrNull()
            }
            if (stat != null) {
                telemetry = stat
                if (playing && stat.status == "dl") {
                    stablePolls += 1
                    playingStable = true
                } else if (!playingStable) {
                    stablePolls = 0
                }
            }
        }
    }

    DisposableEffect(lifecycleOwner, exoPlayer) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_STOP -> {
                    startPlaybackJob?.cancel()
                    startPlaybackJob = null
                    pollPaused = true
                    exoPlayer.pause()
                    exoPlayer.playWhenReady = false
                    releaseSessionFireAndForget()
                    sessionReleasedOnStop = true
                }
                Lifecycle.Event.ON_START -> {
                    pollPaused = false
                    if (sessionReleasedOnStop && sessionId == null && playbackId == null) {
                        sessionReleasedOnStop = false
                        startPlaybackJob?.cancel()
                        val source = currentActive.source
                        startPlaybackJob = scope.launch {
                            try {
                                startPlayback(source)
                            } catch (error: GatewayException) {
                                handleStartPlaybackError(source, error)
                            } catch (error: Exception) {
                                if (error is CancellationException) throw error
                                handleStartPlaybackError(source, error)
                            } finally {
                                if (startPlaybackJob === coroutineContext[Job]) {
                                    startPlaybackJob = null
                                }
                            }
                        }
                    } else {
                        sessionReleasedOnStop = false
                        if (sessionId != null) {
                            exoPlayer.playWhenReady = true
                        }
                    }
                }
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            exoPlayer.stop()
            releaseSessionFireAndForget()
            exoPlayer.release()
        }
    }

    BackHandler {
        scope.launch {
            releaseSessionAsync()
            exoPlayer.stop()
            currentOnClose()
        }
    }

    val palette = BootLeagueThemeTokens.palette
    Box(modifier = Modifier.fillMaxSize().background(palette.bg)) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { ctx ->
                PlayerView(ctx).apply {
                    player = exoPlayer
                    layoutParams = ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT,
                    )
                    useController = false
                }
            },
        )
        Column(
            modifier = Modifier
                .align(Alignment.TopStart)
                .fillMaxWidth()
                .background(palette.surface.copy(alpha = 0.85f))
                .padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(text = active.channel.name)
            val sourceLabel = active.source.label ?: active.source.quality ?: "Fuente"
            Text(text = sourceLabel)
            Text(text = statusMessage)
            val telemetryLine = TelemetryFormat.format(telemetry)
            if (telemetryLine.isNotEmpty()) Text(text = telemetryLine)
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                if (active.sources.size > 1) {
                    active.sources.forEach { source ->
                        val manual = source.id == active.source.id
                        if (manual) {
                            Button(onClick = { }) { Text(source.label ?: source.quality ?: "Actual") }
                        } else {
                            OutlinedButton(onClick = {
                                appViewModel.playerRound.reset(manual = true)
                                appViewModel.playerRound.manualSourcePick = true
                                onSourceChanged(active.copy(source = source))
                            }) {
                                Text(source.label ?: source.quality ?: "Alt")
                            }
                        }
                    }
                }
                OutlinedButton(onClick = {
                    scope.launch {
                        releaseSessionAsync()
                        exoPlayer.stop()
                        currentOnClose()
                    }
                }) {
                    Text("Atrás")
                }
            }
        }
    }
}

private fun handlePlaybackFailure(
    appViewModel: AppViewModel,
    active: ActivePlayback,
    failedSourceId: String,
    onSourceChanged: (ActivePlayback) -> Unit,
    onStatus: (String) -> Unit,
) {
    val round = appViewModel.playerRound
    if (round.failoverInFlight) return
    round.failoverInFlight = true
    appViewModel.reportSourceHealthFailureBestEffort(failedSourceId)
    round.failedSourceIds.add(failedSourceId)

    if (round.manualSourcePick) {
        onStatus("El motor no ha entregado vídeo.")
        round.failoverInFlight = false
        return
    }

    val next = appViewModel.pickFailover(active)
    if (next == null) {
        onStatus("Ninguna fuente de este canal ha respondido.")
        round.failoverInFlight = false
        return
    }
    onStatus("Cambiando a otra fuente del canal.")
    round.failoverInFlight = false
    onSourceChanged(active.copy(source = next))
}