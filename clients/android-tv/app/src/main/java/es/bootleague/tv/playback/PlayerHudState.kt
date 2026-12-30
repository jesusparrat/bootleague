package es.bootleague.tv.playback

enum class PlayerBackAction {
    Consume,
    MinimizeToHome,
    ExitPlayer,
}

data class PlayerHudState(
    val hudVisible: Boolean = true,
    val sourcePickerOpen: Boolean = false,
    val isBuffering: Boolean = true,
    val hasRenderedFirstFrame: Boolean = false,
    val hasTerminalError: Boolean = false,
    val playWhenReady: Boolean = true,
    val rebufferStartedAtMs: Long? = null,
    val showNextSourceAction: Boolean = false,
    val autoHideToken: Int = 0,
)

data class PlayerHudFocusKey(
    val hudVisible: Boolean,
    val sourcePickerOpen: Boolean,
    val activeSourceId: String,
    val canMinimize: Boolean,
    val hasTerminalError: Boolean,
    val showRetryNextAction: Boolean,
    val showNextSourceAction: Boolean = false,
)

/**
 * Máquina de estados pura para el HUD del reproductor en Android TV.
 * - El HUD nunca se queda atascado tras empezar el vídeo: se oculta solo tras AUTO_HIDE_MS
 *   cuando la reproducción sigue en marcha (en pausa o con error terminal permanece visible).
 * - El rebuffering tras el primer fotograma muestra una píldora discreta sin reabrir el HUD completo.
 * - Si el rebuffering dura NEXT_SOURCE_AFTER_MS (4.500 ms) y hay otra fuente, ofrece "Probar siguiente fuente".
 * - Contrato explícito de Atrás / Minimizar / Detener en Fire TV:
 *   1. Selector de fuentes abierto -> Atrás lo cierra y mantiene el HUD visible.
 *   2. HUD visible sobre vídeo en marcha sin error terminal -> Atrás oculta el HUD.
 *   3. HUD oculto y vídeo reproduciendo con audio -> Atrás minimiza a Home manteniendo la sesión viva
 *      en PlaybackController (el usuario escucha el audio y ve el chip de mini-reproductor con botón "Detener").
 *   4. Antes del primer fotograma, en pausa silenciosa o con error terminal -> Atrás detiene y sale
 *      para que nunca quede una sesión AceStream silenciosa abierta sin querer.
 *   5. Detener es siempre explícito y alcanzable con 1 clic en el HUD ("Detener"), en el chip de Home
 *      ("Detener") y mediante la tecla multimedia Stop.
 */
object PlayerHudStateMachine {
    const val AUTO_HIDE_MS = 4_000L
    const val NEXT_SOURCE_AFTER_MS = 4_500L

    /**
     * Inicializa el estado del HUD a partir de [PlaybackUiState].
     * Garantiza que al volver desde el mini-reproductor a pantalla completa sobre un directo
     * ya en marcha, `hasRenderedFirstFrame` arranque en true para que el auto-ocultado y la
     * píldora de rebuffering sigan funcionando sin esperar un segundo `onRenderedFirstFrame`.
     */
    fun fromPlaybackState(
        playback: PlaybackUiState,
        nowMs: Long = 0L,
    ): PlayerHudState {
        val rebuffering = playback.isBuffering &&
            playback.hasRenderedFirstFrame &&
            !playback.hasTerminalError
        return PlayerHudState(
            hudVisible = true,
            sourcePickerOpen = false,
            isBuffering = playback.isBuffering,
            hasRenderedFirstFrame = playback.hasRenderedFirstFrame,
            hasTerminalError = playback.hasTerminalError,
            playWhenReady = playback.playWhenReady,
            rebufferStartedAtMs = if (rebuffering) nowMs else null,
            showNextSourceAction = false,
            autoHideToken = 0,
        )
    }

    fun canMinimize(state: PlayerHudState): Boolean {
        return state.hasRenderedFirstFrame && !state.hasTerminalError
    }

    /**
     * Clave de transición de foco para el HUD: cambia cada vez que los controles
     * primarios del HUD se reconstruyen (visibilidad, selector de fuentes, cambio de fuente,
     * llegada del primer fotograma o transición a error terminal).
     */
    fun hudFocusKey(
        state: PlayerHudState,
        activeSourceId: String,
        hasAlternativeSource: Boolean,
    ): PlayerHudFocusKey {
        val minimizable = canMinimize(state)
        return PlayerHudFocusKey(
            hudVisible = state.hudVisible,
            sourcePickerOpen = state.sourcePickerOpen,
            activeSourceId = activeSourceId,
            canMinimize = minimizable,
            hasTerminalError = state.hasTerminalError,
            showRetryNextAction = !minimizable && state.hasTerminalError && hasAlternativeSource,
            showNextSourceAction = !state.hudVisible && state.showNextSourceAction && hasAlternativeSource,
        )
    }

    fun shouldAutoHide(state: PlayerHudState): Boolean {
        return state.hudVisible &&
            state.hasRenderedFirstFrame &&
            state.playWhenReady &&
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

    fun onPlayWhenReadyChanged(
        state: PlayerHudState,
        playWhenReady: Boolean,
    ): PlayerHudState {
        return state.copy(
            playWhenReady = playWhenReady,
            hudVisible = if (!playWhenReady) true else state.hudVisible,
            autoHideToken = state.autoHideToken + 1,
        )
    }

    fun onTerminalError(state: PlayerHudState): PlayerHudState {
        return state.copy(
            hudVisible = true,
            hasTerminalError = true,
            isBuffering = false,
            playWhenReady = false,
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

    /**
     * Respuesta a toque o clic de puntero sobre la superficie de vídeo.
     * - Con el HUD oculto, lo despierta y reinicia el temporizador de auto-ocultado.
     * - Con el HUD visible en directo sin selector de fuentes abierto, lo oculta.
     * - En pausa, conectando, error terminal o con el selector abierto, lo mantiene visible.
     */
    fun onPointerTap(state: PlayerHudState): PlayerHudState {
        return if (!state.hudVisible) {
            onDpadInteraction(state)
        } else if (canMinimize(state) && state.playWhenReady && !state.sourcePickerOpen) {
            state.copy(hudVisible = false)
        } else {
            state.copy(
                hudVisible = true,
                autoHideToken = state.autoHideToken + 1,
            )
        }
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
            playWhenReady = true,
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
            state.hasRenderedFirstFrame && !state.hasTerminalError && state.playWhenReady -> {
                state to PlayerBackAction.MinimizeToHome
            }
            else -> {
                state to PlayerBackAction.ExitPlayer
            }
        }
    }
}
