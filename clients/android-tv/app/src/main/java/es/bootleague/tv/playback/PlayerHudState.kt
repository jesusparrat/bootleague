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
    val hasTerminalError: Boolean = false,
    val rebufferStartedAtMs: Long? = null,
    val showNextSourceAction: Boolean = false,
    val autoHideToken: Int = 0,
)

/**
 * Máquina de estados pura para el HUD del reproductor en Android TV.
 * - El HUD nunca se queda atascado tras empezar el vídeo: se oculta solo tras AUTO_HIDE_MS.
 * - Si ocurre un error terminal, el HUD permanece visible para mostrar el aviso.
 * - El rebuffering tras el primer fotograma muestra una píldora discreta sin reabrir el HUD completo.
 * - Si el rebuffering dura NEXT_SOURCE_AFTER_MS (4.500 ms) y hay otra fuente, ofrece "Probar siguiente fuente".
 * - Pulsar Atrás cierra primero el selector de fuentes, después el HUD y por último sale del canal.
 * - Antes del primer frame o con error terminal, Atrás sale directamente para no atrapar al usuario.
 */
object PlayerHudStateMachine {
    const val AUTO_HIDE_MS = 4_000L
    const val NEXT_SOURCE_AFTER_MS = 4_500L

    fun shouldAutoHide(state: PlayerHudState): Boolean {
        return state.hudVisible &&
            state.hasRenderedFirstFrame &&
            !state.sourcePickerOpen &&
            !state.hasTerminalError
    }

    fun shouldShowRebufferPill(state: PlayerHudState): Boolean {
        return state.isBuffering && state.hasRenderedFirstFrame && !state.hasTerminalError
    }

    fun onFirstFrame(state: PlayerHudState): PlayerHudState {
        return state.copy(
            hasRenderedFirstFrame = true,
            hasTerminalError = false,
            isBuffering = false,
            rebufferStartedAtMs = null,
            showNextSourceAction = false,
            hudVisible = true,
            autoHideToken = state.autoHideToken + 1,
        )
    }

    fun onTerminalError(state: PlayerHudState): PlayerHudState {
        return state.copy(
            hudVisible = true,
            hasTerminalError = true,
            isBuffering = false,
            rebufferStartedAtMs = null,
            showNextSourceAction = false,
            autoHideToken = state.autoHideToken + 1,
        )
    }

    fun onBufferingChanged(
        state: PlayerHudState,
        buffering: Boolean,
        nowMs: Long = 0L,
    ): PlayerHudState {
        if (!buffering) {
            return state.copy(
                isBuffering = false,
                rebufferStartedAtMs = null,
                showNextSourceAction = false,
            )
        }
        val startedAt = if (state.hasRenderedFirstFrame) {
            state.rebufferStartedAtMs ?: nowMs
        } else {
            null
        }
        return state.copy(
            isBuffering = true,
            rebufferStartedAtMs = startedAt,
        )
    }

    fun onRebufferElapsed(
        state: PlayerHudState,
        nowMs: Long,
        hasAlternativeSource: Boolean,
    ): PlayerHudState {
        if (!state.isBuffering || !state.hasRenderedFirstFrame || !hasAlternativeSource) {
            return state.copy(showNextSourceAction = false)
        }
        val startedAt = state.rebufferStartedAtMs ?: return state
        return if (nowMs - startedAt >= NEXT_SOURCE_AFTER_MS) {
            state.copy(showNextSourceAction = true)
        } else {
            state
        }
    }

    fun onStopOrExit(state: PlayerHudState): PlayerHudState {
        return state.copy(
            isBuffering = false,
            hasTerminalError = false,
            rebufferStartedAtMs = null,
            showNextSourceAction = false,
        )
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
            hasTerminalError = false,
            isBuffering = true,
            rebufferStartedAtMs = null,
            showNextSourceAction = false,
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
            state.hudVisible && state.hasRenderedFirstFrame && !state.hasTerminalError -> {
                state.copy(hudVisible = false) to PlayerBackAction.Consume
            }
            else -> {
                state to PlayerBackAction.ExitPlayer
            }
        }
    }
}
