package es.bootleague.tv.playback

enum class PlayerBackAction {
    Consume,
    ExitPlayer,
}

data class PlayerHudState(
    val hudVisible: Boolean = true,
    val sourcePickerOpen: Boolean = false,
    val isBuffering: Boolean = true,
    val hasRenderedFirstFrame: Boolean = false,
    val autoHideToken: Int = 0,
)

/**
 * Máquina de estados pura para el HUD del reproductor en Android TV.
 * - El HUD nunca se queda atascado tras empezar el vídeo: se oculta solo tras AUTO_HIDE_MS.
 * - El rebuffering tras el primer frame no vuelve a abrir el HUD completo.
 * - Pulsar Atrás cierra primero el selector de fuentes, después el HUD y por último sale del canal.
 * - Antes del primer frame, Atrás sale directamente para no atrapar al usuario.
 */
object PlayerHudStateMachine {
    const val AUTO_HIDE_MS = 4_000L

    fun shouldAutoHide(state: PlayerHudState): Boolean {
        return state.hudVisible && state.hasRenderedFirstFrame && !state.sourcePickerOpen
    }

    fun onFirstFrame(state: PlayerHudState): PlayerHudState {
        return state.copy(
            hasRenderedFirstFrame = true,
            isBuffering = false,
            hudVisible = true,
            autoHideToken = state.autoHideToken + 1,
        )
    }

    fun onBufferingChanged(state: PlayerHudState, buffering: Boolean): PlayerHudState {
        return state.copy(isBuffering = buffering)
    }

    fun onDpadInteraction(state: PlayerHudState): PlayerHudState {
        return state.copy(
            hudVisible = true,
            autoHideToken = state.autoHideToken + 1,
        )
    }

    fun onToggleSourcePicker(state: PlayerHudState): PlayerHudState {
        return state.copy(
            sourcePickerOpen = !state.sourcePickerOpen,
            hudVisible = true,
            autoHideToken = state.autoHideToken + 1,
        )
    }

    fun onSourcePicked(state: PlayerHudState): PlayerHudState {
        return state.copy(
            sourcePickerOpen = false,
            hudVisible = true,
            hasRenderedFirstFrame = false,
            isBuffering = true,
            autoHideToken = state.autoHideToken + 1,
        )
    }

    fun onAutoHideTimeout(state: PlayerHudState): PlayerHudState {
        return if (shouldAutoHide(state)) {
            state.copy(hudVisible = false)
        } else {
            state
        }
    }

    fun onBackPressed(state: PlayerHudState): Pair<PlayerHudState, PlayerBackAction> {
        return when {
            state.sourcePickerOpen -> {
                state.copy(
                    sourcePickerOpen = false,
                    hudVisible = true,
                    autoHideToken = state.autoHideToken + 1,
                ) to PlayerBackAction.Consume
            }
            state.hudVisible && state.hasRenderedFirstFrame -> {
                state.copy(hudVisible = false) to PlayerBackAction.Consume
            }
            else -> {
                state to PlayerBackAction.ExitPlayer
            }
        }
    }
}
