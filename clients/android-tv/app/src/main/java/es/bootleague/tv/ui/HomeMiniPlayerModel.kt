package es.bootleague.tv.ui

import es.bootleague.tv.playback.PlaybackPhase
import es.bootleague.tv.playback.PlaybackUiState

enum class MiniPlayerStatus {
    Live,
    Buffering,
    Paused,
}

data class HomeMiniPlayerModel(
    val channelId: String,
    val channelName: String,
    val logoUrl: String?,
    val sourceLabel: String?,
    val status: MiniPlayerStatus,
    val title: String,
    val statusLabel: String,
)

/**
 * Proyecta [PlaybackUiState] al modelo visual del chip de mini-reproductor en Home.
 * - Playing / Buffering / Connecting / Paused (sin error terminal) -> visible.
 * - Idle / Error / sin canal o fuente -> oculto (null).
 */
object HomeMiniPlayerMapper {
    fun fromPlaybackState(state: PlaybackUiState): HomeMiniPlayerModel? {
        if (!state.isMiniPlayerVisible) return null
        val channel = state.channel ?: return null
        val source = state.source ?: return null

        val status = when (state.phase) {
            PlaybackPhase.Playing -> MiniPlayerStatus.Live
            PlaybackPhase.Buffering, PlaybackPhase.Connecting -> MiniPlayerStatus.Buffering
            PlaybackPhase.Paused -> MiniPlayerStatus.Paused
            PlaybackPhase.Idle, PlaybackPhase.Error -> return null
        }

        val title = when (status) {
            MiniPlayerStatus.Paused -> "En pausa: ${channel.name}"
            MiniPlayerStatus.Live, MiniPlayerStatus.Buffering -> "En reproducción: ${channel.name}"
        }

        val statusLabel = when (state.phase) {
            PlaybackPhase.Playing -> "En directo"
            PlaybackPhase.Buffering -> "Cargando señal"
            PlaybackPhase.Connecting -> "Conectando señal"
            PlaybackPhase.Paused -> "En pausa"
            PlaybackPhase.Idle, PlaybackPhase.Error -> return null
        }

        val sourceLabel = source.label?.takeIf { it.isNotBlank() }
            ?: source.quality?.takeIf { it.isNotBlank() }

        return HomeMiniPlayerModel(
            channelId = channel.id,
            channelName = channel.name,
            logoUrl = channel.logoUrl,
            sourceLabel = sourceLabel,
            status = status,
            title = title,
            statusLabel = statusLabel,
        )
    }
}

/**
 * Política de seguridad de foco D-pad cuando el chip del mini-reproductor aparece o desaparece en Home.
 * - Si aparece mientras el usuario navega por Canales o Agenda: nunca roba el foco.
 * - Si desaparece (por pulsar Detener, tecla Stop o error de red) mientras tenía el foco:
 *   restaura el foco a un destino estable de la cabecera para evitar un foco huérfano.
 * - Si desaparece mientras el foco estaba en otra parte de Home: no mueve el foco.
 */
object HomeMiniPlayerFocusPolicy {
    fun nextTrackedFocus(
        isVisible: Boolean,
        currentHasFocus: Boolean,
        previousHadFocus: Boolean,
    ): Boolean {
        return if (isVisible) currentHasFocus else previousHadFocus
    }

    fun shouldRestoreFallbackFocus(
        wasVisible: Boolean,
        isVisible: Boolean,
        hadFocus: Boolean,
    ): Boolean {
        return wasVisible && !isVisible && hadFocus
    }
}
