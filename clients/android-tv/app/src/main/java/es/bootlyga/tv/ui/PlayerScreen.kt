package es.bootlyga.tv.ui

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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.ui.PlayerView
import androidx.tv.material3.Button
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.OutlinedButton
import androidx.tv.material3.Text
import es.bootlyga.tv.ActivePlayback
import es.bootlyga.tv.AppViewModel
import es.bootlyga.tv.domain.SessionTelemetry
import es.bootlyga.tv.domain.Source
import es.bootlyga.tv.gateway.GatewayClient
import es.bootlyga.tv.gateway.GatewayException
import es.bootlyga.tv.playback.StatPoll
import es.bootlyga.tv.playback.TelemetryFormat
import es.bootlyga.tv.ui.theme.PaperDark
import es.bootlyga.tv.ui.theme.SurfaceDark
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext

@OptIn(ExperimentalTvMaterial3Api::class)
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
    var statusMessage by remember { mutableStateOf("El motor está buscando pares.") }
    var telemetry by remember { mutableStateOf<SessionTelemetry?>(null) }
    var stablePolls by remember { mutableIntStateOf(0) }
    var pollPaused by remember { mutableStateOf(false) }
    var sessionId by remember { mutableStateOf<String?>(null) }
    var playbackId by remember { mutableStateOf<String?>(null) }

    val httpFactory = remember(client) {
        DefaultHttpDataSource.Factory()
            .setAllowCrossProtocolRedirects(true)
            .setDefaultRequestProperties(
                mapOf("Authorization" to client.authorizationHeader()),
            )
    }

    val exoPlayer = remember {
        ExoPlayer.Builder(context).build().apply {
            addListener(object : Player.Listener {
                override fun onPlaybackStateChanged(state: Int) {
                    if (state == Player.STATE_READY && playWhenReady) {
                        statusMessage = "Señal en marcha."
                        reportHealthOnce(appViewModel, active.source.id, true)
                    }
                }

                override fun onPlayerError(error: PlaybackException) {
                    statusMessage = "Error de reproducción."
                    handleFailure(
                        appViewModel = appViewModel,
                        client = client,
                        active = active,
                        failedSourceId = active.source.id,
                        onSourceChanged = onSourceChanged,
                        onStatus = { statusMessage = it },
                    )
                }
            })
        }
    }

    fun releaseSession() {
        val sid = sessionId
        val pid = playbackId
        if (sid != null && pid != null) {
            try {
                client.releaseViewer(sid, pid)
            } catch (_: Exception) {
                // Mejor esfuerzo al salir.
            }
        }
        sessionId = null
        playbackId = null
    }

    suspend fun startPlayback(source: Source) {
        releaseSession()
        appViewModel.markAttempt(source.id)
        statusMessage = "El motor está buscando pares."
        telemetry = null
        stablePolls = 0
        val session = withContext(Dispatchers.IO) {
            client.openSession(source.acestreamId)
        }
        sessionId = session.sessionId
        playbackId = session.playbackId
        val manifest = client.resolveManifestUrl(session.manifestUrl)
        val mediaSource = HlsMediaSource.Factory(httpFactory)
            .createMediaSource(MediaItem.fromUri(manifest))
        exoPlayer.setMediaSource(mediaSource)
        exoPlayer.prepare()
        exoPlayer.playWhenReady = true
    }

    LaunchedEffect(active.source.id) {
        try {
            startPlayback(active.source)
        } catch (error: GatewayException) {
            statusMessage = error.message ?: "No se ha abierto la sesión."
            handleFailure(
                appViewModel = appViewModel,
                client = client,
                active = active,
                failedSourceId = active.source.id,
                onSourceChanged = onSourceChanged,
                onStatus = { statusMessage = it },
            )
        } catch (_: Exception) {
            statusMessage = "No se ha abierto la sesión."
            handleFailure(
                appViewModel = appViewModel,
                client = client,
                active = active,
                failedSourceId = active.source.id,
                onSourceChanged = onSourceChanged,
                onStatus = { statusMessage = it },
            )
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
                runCatching { client.sessionStat(sid).stat }.getOrNull()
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

    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) {
                pollPaused = true
            } else if (event == Lifecycle.Event.ON_START) {
                pollPaused = false
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            releaseSession()
            exoPlayer.release()
        }
    }

    BackHandler { onClose() }

    Box(modifier = Modifier.fillMaxSize().background(PaperDark)) {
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
                .background(SurfaceDark.copy(alpha = 0.85f))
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
                    releaseSession()
                    exoPlayer.stop()
                    onClose()
                }) {
                    Text("Atrás")
                }
            }
        }
    }
}

private fun reportHealthOnce(appViewModel: AppViewModel, sourceId: String, ok: Boolean) {
    val round = appViewModel.playerRound
    if (round.healthReportedForAttempt) return
    round.healthReportedForAttempt = true
    val client = appViewModel.clientOrNull() ?: return
    try {
        client.reportSourceHealth(sourceId, ok)
    } catch (_: Exception) {
        // No bloqueamos la reproducción.
    }
}

private fun handleFailure(
    appViewModel: AppViewModel,
    client: GatewayClient,
    active: ActivePlayback,
    failedSourceId: String,
    onSourceChanged: (ActivePlayback) -> Unit,
    onStatus: (String) -> Unit,
) {
    val round = appViewModel.playerRound
    if (round.failoverInFlight) return
    round.failoverInFlight = true
    try {
        client.reportSourceHealth(failedSourceId, false)
    } catch (_: Exception) {
        // Sin bloqueo.
    }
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