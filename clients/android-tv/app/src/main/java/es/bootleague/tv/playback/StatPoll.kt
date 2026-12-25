package es.bootleague.tv.playback

object StatPoll {
    const val FAST_MS = 2_000L
    const val SLOW_MS = 7_000L
    const val POLLS_UNTIL_SLOW = 3

    fun intervalMs(playing: Boolean, stablePolls: Int): Long {
        if (playing && stablePolls >= POLLS_UNTIL_SLOW) return SLOW_MS
        return FAST_MS
    }
}