package es.bootleague.tv.playback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayerHudStateMachineTest {
    @Test
    fun initialConnectingStateDoesNotAutoHideAndExitsOnBack() {
        val state = PlayerHudState()
        assertTrue(state.hudVisible)
        assertFalse(state.hasRenderedFirstFrame)
        assertFalse(PlayerHudStateMachine.shouldAutoHide(state))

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
    fun rebufferingAfterFirstFrameDoesNotReopenHiddenHud() {
        val playing = PlayerHudStateMachine.onFirstFrame(PlayerHudState())
        val hidden = PlayerHudStateMachine.onAutoHideTimeout(playing)
        assertFalse(hidden.hudVisible)

        val rebuffering = PlayerHudStateMachine.onBufferingChanged(hidden, buffering = true)
        assertTrue(rebuffering.isBuffering)
        assertFalse(rebuffering.hudVisible)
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
    fun backStateMachineClosesSourcePickerThenHudThenExits() {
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
        assertEquals(PlayerBackAction.ExitPlayer, thirdAction)
    }
}
