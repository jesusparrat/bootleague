package es.bootleague.tv.playback

import android.content.Context
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.hls.HlsMediaSource

enum class EnginePlaybackState {
    Idle,
    Buffering,
    Ready,
    Ended,
}

enum class EngineErrorKind {
    BehindLiveWindow,
    Fatal,
}

interface PlaybackEngineListener {
    fun onRenderedFirstFrame(generation: Long)
    fun onPlaybackStateChanged(generation: Long, state: EnginePlaybackState)
    fun onPlayWhenReadyChanged(generation: Long, playWhenReady: Boolean)
    fun onPlayerError(generation: Long, kind: EngineErrorKind, message: String?)
}

/**
 * Abstraccion minima del motor de reproduccion para desacoplar [PlaybackController]
 * de Media3 y permitir tests deterministicos en JVM pura.
 */
interface PlaybackEngine {
    val playWhenReady: Boolean
    val playbackState: EnginePlaybackState

    fun setListener(listener: PlaybackEngineListener?)
    fun prepareHls(
        uri: String,
        generation: Long,
        authorizationHeader: String?,
    )
    fun setPlayWhenReady(playWhenReady: Boolean)
    fun seekToLiveEdgeAndPrepare()
    fun stopAndClear()
    fun release()
}

/**
 * Envoltorio de un unico [ExoPlayer] persistente construido siempre con `applicationContext`,
 * con foco de audio, manejo de auriculares desconectados y etiquetado por generacion.
 */
@OptIn(UnstableApi::class)
class ExoPlaybackEngine(
    context: Context,
    playerBuilder: ((Context) -> ExoPlayer)? = null,
) : PlaybackEngine {
    private val appContext = context.applicationContext

    val player: ExoPlayer = playerBuilder?.invoke(appContext) ?: buildDefaultPlayer(appContext)

    private var listener: PlaybackEngineListener? = null

    private val listenerController = GenerationScopedPlayerListener(
        addListener = { player.addListener(it) },
        removeListener = { player.removeListener(it) },
        delegate = { listener },
    )

    override val playWhenReady: Boolean
        get() = player.playWhenReady

    override val playbackState: EnginePlaybackState
        get() = mapMedia3State(player.playbackState)

    override fun setListener(listener: PlaybackEngineListener?) {
        this.listener = listener
    }

    override fun prepareHls(
        uri: String,
        generation: Long,
        authorizationHeader: String?,
    ) {
        val dataSourceFactory = DefaultHttpDataSource.Factory()
            .setAllowCrossProtocolRedirects(false)
            .apply {
                if (!authorizationHeader.isNullOrBlank()) {
                    setDefaultRequestProperties(mapOf("Authorization" to authorizationHeader))
                }
            }
        val mediaItem = MediaItem.Builder()
            .setUri(uri)
            .setTag(generation)
            .build()
        val mediaSource = HlsMediaSource.Factory(dataSourceFactory)
            .setLoadErrorHandlingPolicy(BootLeagueLoadErrorHandlingPolicy())
            .createMediaSource(mediaItem)
        listenerController.attach(generation)
        player.setMediaSource(mediaSource)
        player.prepare()
        player.playWhenReady = true
    }

    override fun setPlayWhenReady(playWhenReady: Boolean) {
        player.playWhenReady = playWhenReady
    }

    override fun seekToLiveEdgeAndPrepare() {
        player.seekToDefaultPosition()
        player.prepare()
        player.playWhenReady = true
    }

    override fun stopAndClear() {
        listenerController.detach()
        player.playWhenReady = false
        player.stop()
        player.clearMediaItems()
    }

    override fun release() {
        listener = null
        stopAndClear()
        player.release()
    }

    companion object {
        private fun buildDefaultPlayer(appContext: Context): ExoPlayer {
            val audioAttributes = AudioAttributes.Builder()
                .setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                .build()
            return ExoPlayer.Builder(appContext)
                .setAudioAttributes(audioAttributes, true)
                .setHandleAudioBecomingNoisy(true)
                .build()
        }
    }
}

internal fun mapMedia3State(state: Int): EnginePlaybackState {
    return when (state) {
        Player.STATE_BUFFERING -> EnginePlaybackState.Buffering
        Player.STATE_READY -> EnginePlaybackState.Ready
        Player.STATE_ENDED -> EnginePlaybackState.Ended
        else -> EnginePlaybackState.Idle
    }
}

/**
 * Coordina listeners de Media3 [Player.Listener] acotados a una generacion concreta.
 * Cada [attach] retira el listener previo de forma sincrona, actualiza [activeGeneration]
 * y crea un listener nuevo que captura `listenerGeneration`. Asi cualquier evento
 * retrasado de una preparacion o parada anterior se descarta aunque Media3 ya tenga
 * otro [MediaItem] cargado.
 */
internal class GenerationScopedPlayerListener(
    private val addListener: (Player.Listener) -> Unit,
    private val removeListener: (Player.Listener) -> Unit,
    private val delegate: () -> PlaybackEngineListener?,
) {
    var activeGeneration: Long = 0L
        private set

    var activeListener: Player.Listener? = null
        private set

    fun attach(generation: Long): Player.Listener {
        detach()
        activeGeneration = generation
        val listenerGeneration = generation
        val created = object : Player.Listener {
            override fun onRenderedFirstFrame() {
                if (listenerGeneration != activeGeneration) return
                delegate()?.onRenderedFirstFrame(listenerGeneration)
            }

            override fun onPlaybackStateChanged(playbackState: Int) {
                if (listenerGeneration != activeGeneration) return
                delegate()?.onPlaybackStateChanged(listenerGeneration, mapMedia3State(playbackState))
            }

            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
                if (listenerGeneration != activeGeneration) return
                delegate()?.onPlayWhenReadyChanged(listenerGeneration, playWhenReady)
            }

            override fun onPlayerError(error: PlaybackException) {
                if (listenerGeneration != activeGeneration) return
                val kind = if (error.errorCode == PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW) {
                    EngineErrorKind.BehindLiveWindow
                } else {
                    EngineErrorKind.Fatal
                }
                delegate()?.onPlayerError(listenerGeneration, kind, error.message)
            }
        }
        activeListener = created
        addListener(created)
        return created
    }

    fun detach() {
        val previous = activeListener
        activeListener = null
        activeGeneration += 1L
        if (previous != null) {
            removeListener(previous)
        }
    }
}
