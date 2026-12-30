package es.bootleague.tv.playback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayerHudStateMachineTest {
    @Test
    fun initialConnectingStateDoesNotAutoHideAndExitsOnBack() {
        val state = PlayerHudState()
        assertTrue(state.hudVisible)
        assertFalse(state.hasRenderedFirstFrame)
        assertFalse(PlayerHudStateMachine.shouldAutoHide(state))
        assertFalse(PlayerHudStateMachine.shouldShowRebufferPill(state))

        val afterTimeout = PlayerHudStateMachine.onAutoHideTimeout(state)
        assertTrue(afterTimeout.hudVisible)

        val (_, action) = PlayerHudStateMachine.onBackPressed(state)
        assertEquals(PlayerBackAction.ExitPlayer, action)
    }

    @Test
    fun autoHidesAfterFirstFrameOnTimeout() {
        val playing = PlayerHudStateMachine.onFirstFrame(PlayerHudState())
        assertTrue(playing.hasRenderedFirstFrame)
        assertFalse(playing.isBuffering)
        assertTrue(playing.hudVisible)
        assertTrue(PlayerHudStateMachine.shouldAutoHide(playing))

        val hidden = PlayerHudStateMachine.onAutoHideTimeout(playing)
        assertFalse(hidden.hudVisible)
    }

    @Test
    fun rebufferingAfterFirstFrameShowsPillWithoutReopeningHiddenHud() {
        val playing = PlayerHudStateMachine.onFirstFrame(PlayerHudState())
        val hidden = PlayerHudStateMachine.onAutoHideTimeout(playing)
        assertFalse(hidden.hudVisible)

        val rebuffering = PlayerHudStateMachine.onBufferingChanged(hidden, buffering = true, nowMs = 1_000L)
        assertTrue(rebuffering.isBuffering)
        assertFalse(rebuffering.hudVisible)
        assertTrue(PlayerHudStateMachine.shouldShowRebufferPill(rebuffering))
        assertEquals(1_000L, rebuffering.rebufferStartedAtMs)

        // También visible si el HUD ya estaba abierto
        val rebufferingWithHud = PlayerHudStateMachine.onBufferingChanged(playing, buffering = true, nowMs = 2_000L)
        assertTrue(rebufferingWithHud.hudVisible)
        assertTrue(PlayerHudStateMachine.shouldShowRebufferPill(rebufferingWithHud))
    }

    @Test
    fun nextSourceActionAppearsOnlyAtOrAfter4500MsWhenAlternativeExists() {
        val playing = PlayerHudStateMachine.onFirstFrame(PlayerHudState())
        val hidden = PlayerHudStateMachine.onAutoHideTimeout(playing)
        val buffering = PlayerHudStateMachine.onBufferingChanged(hidden, buffering = true, nowMs = 10_000L)

        // Antes de 4.500 ms no aparece
        val at4499 = PlayerHudStateMachine.onRebufferElapsed(
            buffering,
            nowMs = 10_000L + PlayerHudStateMachine.NEXT_SOURCE_AFTER_MS - 1L,
            hasAlternativeSource = true,
        )
        assertFalse(at4499.showNextSourceAction)

        // A los 4.500 ms sí aparece si hay alternativa
        val at4500 = PlayerHudStateMachine.onRebufferElapsed(
            buffering,
            nowMs = 10_000L + PlayerHudStateMachine.NEXT_SOURCE_AFTER_MS,
            hasAlternativeSource = true,
        )
        assertTrue(at4500.showNextSourceAction)

        // Si solo hay una fuente, nunca aparece
        val singleSource = PlayerHudStateMachine.onRebufferElapsed(
            buffering,
            nowMs = 10_000L + PlayerHudStateMachine.NEXT_SOURCE_AFTER_MS + 2_000L,
            hasAlternativeSource = false,
        )
        assertFalse(singleSource.showNextSourceAction)
    }

    @Test
    fun rebufferNextSourceIsCancelledOnRecoveryStopAndFailoverSourcePick() {
        val playing = PlayerHudStateMachine.onFirstFrame(PlayerHudState())
        val buffering = PlayerHudStateMachine.onBufferingChanged(playing, buffering = true, nowMs = 1_000L)
        val stalled = PlayerHudStateMachine.onRebufferElapsed(
            buffering,
            nowMs = 1_000L + PlayerHudStateMachine.NEXT_SOURCE_AFTER_MS,
            hasAlternativeSource = true,
        )
        assertTrue(stalled.showNextSourceAction)

        // Al recuperar la reproducción se cancela
        val recovered = PlayerHudStateMachine.onBufferingChanged(stalled, buffering = false, nowMs = 6_000L)
        assertFalse(recovered.isBuffering)
        assertNull(recovered.rebufferStartedAtMs)
        assertFalse(recovered.showNextSourceAction)

        // En ON_STOP / salida también se limpia
        val stopped = PlayerHudStateMachine.onStopOrExit(stalled)
        assertFalse(stopped.isBuffering)
        assertNull(stopped.rebufferStartedAtMs)
        assertFalse(stopped.showNextSourceAction)

        // En failover automático / cambio de fuente se reinicia hasRenderedFirstFrame y el estado de rebuffering
        val afterFailover = PlayerHudStateMachine.onSourcePicked(stalled)
        assertFalse(afterFailover.hasRenderedFirstFrame)
        assertNull(afterFailover.rebufferStartedAtMs)
        assertFalse(afterFailover.showNextSourceAction)
        assertTrue(afterFailover.hudVisible)
        assertTrue(afterFailover.isBuffering)
    }

    @Test
    fun dpadInteractionShowsHudAndResetsTimerToken() {
        val playing = PlayerHudStateMachine.onFirstFrame(PlayerHudState())
        val hidden = PlayerHudStateMachine.onAutoHideTimeout(playing)
        assertFalse(hidden.hudVisible)

        val woken = PlayerHudStateMachine.onDpadInteraction(hidden)
        assertTrue(woken.hudVisible)
        assertEquals(hidden.autoHideToken + 1, woken.autoHideToken)
    }

    @Test
    fun sourcePickerPausesAutoHide() {
        val playing = PlayerHudStateMachine.onFirstFrame(PlayerHudState())
        val pickerOpen = PlayerHudStateMachine.onToggleSourcePicker(playing)
        assertTrue(pickerOpen.sourcePickerOpen)
        assertFalse(PlayerHudStateMachine.shouldAutoHide(pickerOpen))

        val afterTimeout = PlayerHudStateMachine.onAutoHideTimeout(pickerOpen)
        assertTrue(afterTimeout.hudVisible)
        assertTrue(afterTimeout.sourcePickerOpen)
    }

    @Test
    fun backStateMachineClosesSourcePickerThenHudThenMinimizesWhenPlayingWithAudio() {
        val playing = PlayerHudStateMachine.onFirstFrame(PlayerHudState())
        val pickerOpen = PlayerHudStateMachine.onToggleSourcePicker(playing)

        val (afterFirstBack, firstAction) = PlayerHudStateMachine.onBackPressed(pickerOpen)
        assertEquals(PlayerBackAction.Consume, firstAction)
        assertFalse(afterFirstBack.sourcePickerOpen)
        assertTrue(afterFirstBack.hudVisible)

        val (afterSecondBack, secondAction) = PlayerHudStateMachine.onBackPressed(afterFirstBack)
        assertEquals(PlayerBackAction.Consume, secondAction)
        assertFalse(afterSecondBack.hudVisible)

        val (_, thirdAction) = PlayerHudStateMachine.onBackPressed(afterSecondBack)
        assertEquals(PlayerBackAction.MinimizeToHome, thirdAction)
    }

    @Test
    fun backWhenPausedStopsAndExitsSoNoSilentStreamRemainsActive() {
        val playing = PlayerHudStateMachine.onFirstFrame(PlayerHudState())
        val paused = PlayerHudStateMachine.onPlayWhenReadyChanged(playing, playWhenReady = false)

        // En pausa el HUD permanece visible para mostrar "Reanudar" y "Detener"
        assertFalse(PlayerHudStateMachine.shouldAutoHide(paused))
        assertTrue(PlayerHudStateMachine.onAutoHideTimeout(paused).hudVisible)

        // Primer Atrás oculta el HUD; segundo Atrás detiene y sale (nunca minimiza en silencio)
        val (hudHidden, firstAction) = PlayerHudStateMachine.onBackPressed(paused)
        assertEquals(PlayerBackAction.Consume, firstAction)
        assertFalse(hudHidden.hudVisible)

        val (_, secondAction) = PlayerHudStateMachine.onBackPressed(hudHidden)
        assertEquals(PlayerBackAction.ExitPlayer, secondAction)
    }

    @Test
    fun terminalErrorCannotMinimizeAndExitsImmediatelyOnBack() {
        val playing = PlayerHudStateMachine.onFirstFrame(PlayerHudState())
        val errored = PlayerHudStateMachine.onTerminalError(playing)

        assertFalse(PlayerHudStateMachine.canMinimize(errored))
        assertFalse(PlayerHudStateMachine.shouldAutoHide(errored))
        assertFalse(PlayerHudStateMachine.shouldShowRebufferPill(errored))

        val (_, action) = PlayerHudStateMachine.onBackPressed(errored)
        assertEquals(PlayerBackAction.ExitPlayer, action)
    }

    @Test
    fun fromPlaybackStateRestoresFirstFrameAndRebufferingWhenExpandingFromMiniPlayer() {
        val livePlayback = PlaybackUiState(
            phase = PlaybackPhase.Playing,
            hasRenderedFirstFrame = true,
            isBuffering = false,
            isPlaying = true,
            playWhenReady = true,
            hasTerminalError = false,
        )
        val fromLive = PlayerHudStateMachine.fromPlaybackState(livePlayback, nowMs = 5_000L)
        assertTrue(fromLive.hasRenderedFirstFrame)
        assertTrue(fromLive.hudVisible)
        assertTrue(PlayerHudStateMachine.canMinimize(fromLive))
        assertTrue(PlayerHudStateMachine.shouldAutoHide(fromLive))
        assertNull(fromLive.rebufferStartedAtMs)
        assertFalse(PlayerHudStateMachine.onAutoHideTimeout(fromLive).hudVisible)

        val rebufferingPlayback = PlaybackUiState(
            phase = PlaybackPhase.Buffering,
            hasRenderedFirstFrame = true,
            isBuffering = true,
            isPlaying = false,
            playWhenReady = true,
            hasTerminalError = false,
        )
        val fromRebuffer = PlayerHudStateMachine.fromPlaybackState(rebufferingPlayback, nowMs = 8_000L)
        assertTrue(fromRebuffer.hasRenderedFirstFrame)
        assertTrue(fromRebuffer.isBuffering)
        assertEquals(8_000L, fromRebuffer.rebufferStartedAtMs)
        assertTrue(PlayerHudStateMachine.shouldShowRebufferPill(fromRebuffer))
        val stalled = PlayerHudStateMachine.onRebufferElapsed(
            fromRebuffer,
            nowMs = 8_000L + PlayerHudStateMachine.NEXT_SOURCE_AFTER_MS,
            hasAlternativeSource = true,
        )
        assertTrue(stalled.showNextSourceAction)

        val pausedPlayback = PlaybackUiState(
            phase = PlaybackPhase.Paused,
            hasRenderedFirstFrame = true,
            isBuffering = false,
            isPlaying = false,
            playWhenReady = false,
            hasTerminalError = false,
        )
        val fromPaused = PlayerHudStateMachine.fromPlaybackState(pausedPlayback, nowMs = 9_000L)
        assertFalse(fromPaused.playWhenReady)
        assertFalse(PlayerHudStateMachine.shouldAutoHide(fromPaused))
    }

    @Test
    fun resumingFromPauseReenablesAutoHide() {
        val playing = PlayerHudStateMachine.onFirstFrame(PlayerHudState())
        val paused = PlayerHudStateMachine.onPlayWhenReadyChanged(playing, playWhenReady = false)
        assertFalse(PlayerHudStateMachine.shouldAutoHide(paused))

        val resumed = PlayerHudStateMachine.onPlayWhenReadyChanged(paused, playWhenReady = true)
        assertTrue(PlayerHudStateMachine.shouldAutoHide(resumed))
        assertFalse(PlayerHudStateMachine.onAutoHideTimeout(resumed).hudVisible)
    }

    @Test
    fun pointerTapWakesHiddenHudAndTogglesOnlyWhenPlayingWithoutOverlay() {
        val playing = PlayerHudStateMachine.onFirstFrame(PlayerHudState())
        val hidden = PlayerHudStateMachine.onAutoHideTimeout(playing)
        assertFalse(hidden.hudVisible)

        // Toque con HUD oculto lo despierta y reinicia el token de auto-ocultado
        val woken = PlayerHudStateMachine.onPointerTap(hidden)
        assertTrue(woken.hudVisible)
        assertEquals(hidden.autoHideToken + 1, woken.autoHideToken)

        // Toque sobre el vídeo con HUD visible en directo (sin selector ni error) lo oculta sin cambiar token
        val toggledOff = PlayerHudStateMachine.onPointerTap(woken)
        assertFalse(toggledOff.hudVisible)
        assertEquals(woken.autoHideToken, toggledOff.autoHideToken)

        // Antes del primer fotograma (conectando) nunca se oculta por toque y reinicia el token
        val connecting = PlayerHudState()
        val connectingAfterTap = PlayerHudStateMachine.onPointerTap(connecting)
        assertTrue(connectingAfterTap.hudVisible)
        assertEquals(connecting.autoHideToken + 1, connectingAfterTap.autoHideToken)

        // En pausa permanece visible y reinicia el token
        val paused = PlayerHudStateMachine.onPlayWhenReadyChanged(playing, playWhenReady = false)
        val pausedAfterTap = PlayerHudStateMachine.onPointerTap(paused)
        assertTrue(pausedAfterTap.hudVisible)
        assertEquals(paused.autoHideToken + 1, pausedAfterTap.autoHideToken)

        // Con selector de fuentes abierto permanece visible y reinicia el token
        val pickerOpen = PlayerHudStateMachine.onToggleSourcePicker(playing)
        val pickerAfterTap = PlayerHudStateMachine.onPointerTap(pickerOpen)
        assertTrue(pickerAfterTap.hudVisible)
        assertTrue(pickerAfterTap.sourcePickerOpen)
        assertEquals(pickerOpen.autoHideToken + 1, pickerAfterTap.autoHideToken)

        // Con error terminal permanece visible y reinicia el token
        val errored = PlayerHudStateMachine.onTerminalError(playing)
        val erroredAfterTap = PlayerHudStateMachine.onPointerTap(errored)
        assertTrue(erroredAfterTap.hudVisible)
        assertEquals(errored.autoHideToken + 1, erroredAfterTap.autoHideToken)
    }

    @Test
    fun hudFocusKeyChangesOnFirstFrameAndTerminalErrorSoDpadFocusReattaches() {
        val connecting = PlayerHudState()
        val connectingKey = PlayerHudStateMachine.hudFocusKey(
            state = connecting,
            activeSourceId = "src-1",
            hasAlternativeSource = true,
        )
        assertFalse(connectingKey.canMinimize)
        assertFalse(connectingKey.hasTerminalError)
        assertFalse(connectingKey.showRetryNextAction)

        // Al llegar el primer fotograma cambia canMinimize (false -> true): la clave debe cambiar
        val playing = PlayerHudStateMachine.onFirstFrame(connecting)
        val playingKey = PlayerHudStateMachine.hudFocusKey(
            state = playing,
            activeSourceId = "src-1",
            hasAlternativeSource = true,
        )
        assertTrue(playingKey.canMinimize)
        assertTrue(playingKey != connectingKey)

        // Al pasar a error terminal con fuente alternativa aparece "Probar siguiente fuente"
        val errored = PlayerHudStateMachine.onTerminalError(playing)
        val erroredKey = PlayerHudStateMachine.hudFocusKey(
            state = errored,
            activeSourceId = "src-1",
            hasAlternativeSource = true,
        )
        assertFalse(erroredKey.canMinimize)
        assertTrue(erroredKey.hasTerminalError)
        assertTrue(erroredKey.showRetryNextAction)
        assertTrue(erroredKey != playingKey)

        // Sin fuente alternativa la clave distingue la ausencia del botón de reintento
        val erroredSingleKey = PlayerHudStateMachine.hudFocusKey(
            state = errored,
            activeSourceId = "src-1",
            hasAlternativeSource = false,
        )
        assertFalse(erroredSingleKey.showRetryNextAction)
        assertTrue(erroredSingleKey != erroredKey)
    }

    @Test
    fun hudFocusKeyTracksRebufferNextSourceActionWhenHudHiddenSoFocusReturnsToRoot() {
        val playing = PlayerHudStateMachine.onFirstFrame(PlayerHudState())
        val hidden = PlayerHudStateMachine.onAutoHideTimeout(playing)
        val hiddenKeyBefore = PlayerHudStateMachine.hudFocusKey(
            state = hidden,
            activeSourceId = "src-1",
            hasAlternativeSource = true,
        )
        assertFalse(hiddenKeyBefore.showNextSourceAction)

        // Aparece la píldora con botón "Probar siguiente fuente" con el HUD oculto
        val buffering = PlayerHudStateMachine.onBufferingChanged(hidden, buffering = true, nowMs = 1_000L)
        val stalled = PlayerHudStateMachine.onRebufferElapsed(
            buffering,
            nowMs = 1_000L + PlayerHudStateMachine.NEXT_SOURCE_AFTER_MS,
            hasAlternativeSource = true,
        )
        val stalledKey = PlayerHudStateMachine.hudFocusKey(
            state = stalled,
            activeSourceId = "src-1",
            hasAlternativeSource = true,
        )
        assertTrue(stalledKey.showNextSourceAction)
        assertTrue(stalledKey != hiddenKeyBefore)

        // Al recuperarse y desaparecer la píldora con HUD oculto, la clave cambia para devolver foco a rootFocus
        val recovered = PlayerHudStateMachine.onBufferingChanged(stalled, buffering = false, nowMs = 7_000L)
        val recoveredKey = PlayerHudStateMachine.hudFocusKey(
            state = recovered,
            activeSourceId = "src-1",
            hasAlternativeSource = true,
        )
        assertFalse(recoveredKey.showNextSourceAction)
        assertTrue(recoveredKey != stalledKey)

        // Si el HUD está visible, showNextSourceAction en la clave permanece false para no robar foco del HUD
        val stalledWithVisibleHud = stalled.copy(hudVisible = true)
        val visibleHudKey = PlayerHudStateMachine.hudFocusKey(
            state = stalledWithVisibleHud,
            activeSourceId = "src-1",
            hasAlternativeSource = true,
        )
        assertFalse(visibleHudKey.showNextSourceAction)
    }
}
