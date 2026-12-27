package es.bootleague.tv.playback

import android.app.Application
import androidx.annotation.VisibleForTesting
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.media3.exoplayer.ExoPlayer
import es.bootleague.tv.domain.Channel
import es.bootleague.tv.domain.Source
import es.bootleague.tv.gateway.GatewayClient
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.StateFlow

/**
 * ViewModel dueño del [ExoPlayer] persistente y del [PlaybackController].
 * Sobrevive a la navegacion entre pantallas y a cambios de configuracion,
 * y libera sesion y motor en [onCleared].
 */
class PlaybackViewModel : AndroidViewModel {
    private val exoEngine: ExoPlaybackEngine?
    internal val controller: PlaybackController

    val uiState: StateFlow<PlaybackUiState>
        get() = controller.uiState

    val exoPlayer: ExoPlayer
        get() = checkNotNull(exoEngine) { "ExoPlayer no disponible en este modo de test." }.player

    constructor(application: Application) : super(application) {
        val engine = ExoPlaybackEngine(application.applicationContext)
        this.exoEngine = engine
        this.controller = PlaybackController(
            engine = engine,
            mainScope = viewModelScope,
            ioDispatcher = Dispatchers.IO,
            cleanupScope = processCleanupScope,
            cleanupDispatcher = Dispatchers.IO,
        )
    }

    @VisibleForTesting
    internal constructor(
        application: Application,
        engine: PlaybackEngine,
        ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
        cleanupScope: CoroutineScope = processCleanupScope,
        cleanupDispatcher: CoroutineDispatcher = ioDispatcher,
    ) : super(application) {
        this.exoEngine = engine as? ExoPlaybackEngine
        this.controller = PlaybackController(
            engine = engine,
            mainScope = viewModelScope,
            ioDispatcher = ioDispatcher,
            cleanupScope = cleanupScope,
            cleanupDispatcher = cleanupDispatcher,
        )
    }

    fun playChannel(
        client: GatewayClient,
        channel: Channel,
        sources: List<Source>,
        manualSourceId: String? = null,
        manual: Boolean = false,
    ) {
        controller.playChannel(
            gateway = client.asPlaybackGateway(),
            channel = channel,
            sources = sources,
            manualSourceId = manualSourceId,
            manual = manual,
        )
    }

    @VisibleForTesting
    internal fun playChannelWithGateway(
        gateway: PlaybackGateway,
        channel: Channel,
        sources: List<Source>,
        manualSourceId: String? = null,
        manual: Boolean = false,
    ) {
        controller.playChannel(
            gateway = gateway,
            channel = channel,
            sources = sources,
            manualSourceId = manualSourceId,
            manual = manual,
        )
    }

    fun selectSource(source: Source) {
        controller.selectSource(source)
    }

    fun tryNextAlternativeSource(): Boolean = controller.tryNextAlternativeSource()

    fun togglePlayPause() {
        controller.togglePlayPause()
    }

    fun setPlayWhenReady(play: Boolean) {
        controller.setPlayWhenReady(play)
    }

    fun stop() {
        controller.stop()
    }

    fun onHostStop(isChangingConfigurations: Boolean) {
        if (!isChangingConfigurations) {
            controller.suspendForBackground()
        }
    }

    fun onHostStart() {
        controller.resumeFromBackground()
    }

    override fun onCleared() {
        controller.release()
        super.onCleared()
    }

    companion object {
        /**
         * Scope independiente de `viewModelScope` para que el `DELETE` del espectador
         * se complete aunque la Activity y el ViewModel terminen al cerrar la app.
         */
        private val processCleanupScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    }
}
