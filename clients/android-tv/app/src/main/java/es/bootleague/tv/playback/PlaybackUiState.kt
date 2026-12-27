package es.bootleague.tv.playback

import es.bootleague.tv.domain.Channel
import es.bootleague.tv.domain.FailoverCoordinator
import es.bootleague.tv.domain.SessionTelemetry
import es.bootleague.tv.domain.Source
import es.bootleague.tv.domain.SourceOrdering

enum class PlaybackPhase {
    Idle,
    Connecting,
    Buffering,
    Playing,
    Paused,
    Error,
}

data class PlaybackUiState(
    val channel: Channel? = null,
    val source: Source? = null,
    val sources: List<Source> = emptyList(),
    val phase: PlaybackPhase = PlaybackPhase.Idle,
    val statusMessage: String = "",
    val telemetry: SessionTelemetry? = null,
    val hasRenderedFirstFrame: Boolean = false,
    val isBuffering: Boolean = false,
    val isPlaying: Boolean = false,
    val playWhenReady: Boolean = false,
    val hasTerminalError: Boolean = false,
    val hasAlternativeSource: Boolean = false,
    val generation: Long = 0L,
) {
    val isActive: Boolean
        get() = channel != null && source != null && phase != PlaybackPhase.Idle

    /**
     * Indica si la reproduccion puede mostrarse en el mini-reproductor de Home.
     * Solo es visible con sesion viva (en directo, cargando o en pausa) y nunca en Idle o Error.
     */
    val isMiniPlayerVisible: Boolean
        get() = channel != null &&
            source != null &&
            !hasTerminalError &&
            phase != PlaybackPhase.Idle &&
            phase != PlaybackPhase.Error
}

/**
 * Estado de intentos y failover para la ronda actual de reproduccion.
 * Vive confinado en el hilo principal dentro de [PlaybackController].
 */
class PlaybackRoundState {
    val attemptedSourceIds: MutableSet<String> = mutableSetOf()
    val failedSourceIds: MutableSet<String> = mutableSetOf()
    var manualSourcePick: Boolean = false
    var healthReportedForAttempt: Boolean = false

    fun reset(manual: Boolean) {
        attemptedSourceIds.clear()
        failedSourceIds.clear()
        manualSourcePick = manual
        healthReportedForAttempt = false
    }

    fun markAttempt(sourceId: String) {
        attemptedSourceIds.add(sourceId)
        healthReportedForAttempt = false
    }

    fun markFailed(sourceId: String) {
        failedSourceIds.add(sourceId)
    }

    fun clearFailures() {
        failedSourceIds.clear()
    }

    fun pickFailover(sources: List<Source>): Source? {
        return FailoverCoordinator.pickFailoverSource(
            FailoverCoordinator.Context(
                sources = sources,
                attemptedSourceIds = attemptedSourceIds,
                failedSourceIds = failedSourceIds,
                manualSourcePick = manualSourcePick,
            ),
        )
    }

    /**
     * Elige la siguiente fuente disponible para "Probar siguiente fuente" durante un corte.
     * Prioriza la logica de failover sin imponer seleccion manual y descarta fuentes ya falladas.
     */
    fun pickNextAlternative(sources: List<Source>, currentSourceId: String): Source? {
        if (sources.size <= 1) return null
        pickFailover(sources)?.let { return it }
        val ordered = SourceOrdering.sortSourcesForPlayback(sources, failedSourceIds)
        return ordered.firstOrNull {
            it.id != currentSourceId && !failedSourceIds.contains(it.id)
        }
    }
}
