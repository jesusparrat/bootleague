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

    private val media3Listener = object : Player.Listener {
        override fun onRenderedFirstFrame() {
            val gen = currentMediaGeneration() ?: return
            listener?.onRenderedFirstFrame(gen)
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            val gen = currentMediaGeneration() ?: return
            listener?.onPlaybackStateChanged(gen, mapState(playbackState))
        }

        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
            val gen = currentMediaGeneration() ?: return
            listener?.onPlayWhenReadyChanged(gen, playWhenReady)
        }

        override fun onPlayerError(error: PlaybackException) {
            val gen = currentMediaGeneration() ?: return
            val kind = if (error.errorCode == PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW) {
                EngineErrorKind.BehindLiveWindow
            } else {
                EngineErrorKind.Fatal
            }
            listener?.onPlayerError(gen, kind, error.message)
        }
    }

    init {
        player.addListener(media3Listener)
    }

    override val playWhenReady: Boolean
        get() = player.playWhenReady

    override val playbackState: EnginePlaybackState
        get() = mapState(player.playbackState)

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
        player.playWhenReady = false
        player.stop()
        player.clearMediaItems()
    }

    override fun release() {
        listener = null
        player.removeListener(media3Listener)
        stopAndClear()
        player.release()
    }

    private fun currentMediaGeneration(): Long? {
        return player.currentMediaItem?.localConfiguration?.tag as? Long
    }

    private fun mapState(state: Int): EnginePlaybackState {
        return when (state) {
            Player.STATE_BUFFERING -> EnginePlaybackState.Buffering
            Player.STATE_READY -> EnginePlaybackState.Ready
            Player.STATE_ENDED -> EnginePlaybackState.Ended
            else -> EnginePlaybackState.Idle
        }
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
