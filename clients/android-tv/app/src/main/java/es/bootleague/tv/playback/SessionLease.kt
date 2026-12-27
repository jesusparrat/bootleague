package es.bootleague.tv.playback

import es.bootleague.tv.runSuspendCatchingSuspend
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch

/**
 * Representa un espectador abierto en el gateway y garantiza que
 * `DELETE /v1/sessions/{sessionId}/viewers/{playbackId}` se envie como maximo una vez,
 * sin verse abortado por la cancelacion de una corrutina de apertura o de un ViewModel.
 */
class SessionLease(
    private val gateway: PlaybackGateway,
    val sessionId: String,
    val playbackId: String,
) {
    private val released = AtomicBoolean(false)

    val isReleased: Boolean
        get() = released.get()

    fun releaseOnce(
        cleanupScope: CoroutineScope,
        cleanupDispatcher: CoroutineDispatcher,
    ) {
        if (!released.compareAndSet(false, true)) return
        cleanupScope.launch(cleanupDispatcher + NonCancellable) {
            runSuspendCatchingSuspend {
                gateway.releaseViewer(sessionId, playbackId)
            }
        }
    }
}
