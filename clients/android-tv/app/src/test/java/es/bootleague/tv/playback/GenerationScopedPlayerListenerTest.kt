package es.bootleague.tv.playback

import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [28])
class GenerationScopedPlayerListenerTest {

    private class RecordingEngineListener : PlaybackEngineListener {
        val events = mutableListOf<String>()

        override fun onRenderedFirstFrame(generation: Long) {
            events += "firstFrame:$generation"
        }

        override fun onPlaybackStateChanged(generation: Long, state: EnginePlaybackState) {
            events += "state:$generation:$state"
        }

        override fun onPlayWhenReadyChanged(generation: Long, playWhenReady: Boolean) {
            events += "playWhenReady:$generation:$playWhenReady"
        }

        override fun onPlayerError(generation: Long, kind: EngineErrorKind, message: String?) {
            events += "error:$generation:$kind:$message"
        }
    }

    @Test
    fun descartaCallbacksDeGeneracionAnteriorTrasNuevoAttach() {
        val added = mutableListOf<Player.Listener>()
        val removed = mutableListOf<Player.Listener>()
        val recorder = RecordingEngineListener()
        val controller = GenerationScopedPlayerListener(
            addListener = { added += it },
            removeListener = { removed += it },
            delegate = { recorder },
        )

        val gen1Listener = controller.attach(1L)
        assertEquals(1L, controller.activeGeneration)
        assertSame(gen1Listener, controller.activeListener)
        assertEquals(1, added.size)
        assertTrue(removed.isEmpty())

        gen1Listener.onRenderedFirstFrame()
        gen1Listener.onPlaybackStateChanged(Player.STATE_READY)
        assertEquals(
            listOf("firstFrame:1", "state:1:Ready"),
            recorder.events,
        )

        val gen2Listener = controller.attach(2L)
        assertEquals(2L, controller.activeGeneration)
        assertSame(gen2Listener, controller.activeListener)
        assertEquals(1, removed.size)
        assertSame(gen1Listener, removed.first())

        // Stale callbacks arriving from gen1Listener after prepareHls(gen=2) must be dropped.
        recorder.events.clear()
        gen1Listener.onRenderedFirstFrame()
        gen1Listener.onPlaybackStateChanged(Player.STATE_BUFFERING)
        gen1Listener.onPlayWhenReadyChanged(false, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
        gen1Listener.onPlayerError(
            PlaybackException("stale", null, PlaybackException.ERROR_CODE_IO_UNSPECIFIED),
        )
        assertTrue(recorder.events.isEmpty())

        // Active listener callbacks are tagged with gen 2.
        gen2Listener.onRenderedFirstFrame()
        gen2Listener.onPlayerError(
            PlaybackException("behind", null, PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW),
        )
        assertEquals(
            listOf("firstFrame:2", "error:2:BehindLiveWindow:behind"),
            recorder.events,
        )
    }

    @Test
    fun descartaCallbacksTrasDetach() {
        val removed = mutableListOf<Player.Listener>()
        val recorder = RecordingEngineListener()
        val controller = GenerationScopedPlayerListener(
            addListener = {},
            removeListener = { removed += it },
            delegate = { recorder },
        )

        val listener = controller.attach(7L)
        controller.detach()

        assertNull(controller.activeListener)
        assertEquals(8L, controller.activeGeneration)
        assertEquals(1, removed.size)
        assertSame(listener, removed.first())

        listener.onRenderedFirstFrame()
        listener.onPlaybackStateChanged(Player.STATE_READY)
        listener.onPlayWhenReadyChanged(true, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
        listener.onPlayerError(
            PlaybackException("late", null, PlaybackException.ERROR_CODE_IO_UNSPECIFIED),
        )
        assertTrue(recorder.events.isEmpty())
    }
}
