package es.bootleague.tv.domain

import java.text.Normalizer
import java.util.Locale

/**
 * Empareja canales con eventos de agenda, alineado con matchChannelsForEvent en playback.ts.
 */
object EventMatching {
    private val COMBINING_MARKS_REGEX = Regex("\\p{M}+")

    class PreparedChannels internal constructor(
        private val entries: List<PreparedChannel>,
    ) {
        fun match(event: AgendaEvent): List<Channel> {
            val broadcasters = uniqueNormalized(event.broadcasters)
            val scored = mutableListOf<Scored>()

            for (entry in entries) {
                val broadcasterScore = scoreBroadcaster(entry, broadcasters)
                val sportMatch = entry.sports.contains(event.sport)
                if (broadcasterScore == 0 && !sportMatch) continue
                scored += Scored(entry.channel, broadcasterScore, sportMatch, entry.sortKey)
            }

            val hasBroadcasterMatch = scored.any { it.broadcasterScore > 0 }
            val filtered = if (hasBroadcasterMatch) {
                scored.filter { it.broadcasterScore > 0 }
            } else {
                scored
            }

            return filtered.sortedWith { a, b ->
                if (a.broadcasterScore != b.broadcasterScore) return@sortedWith b.broadcasterScore - a.broadcasterScore
                if (a.sportMatch != b.sportMatch) return@sortedWith if (a.sportMatch) -1 else 1
                val nameDiff = a.sortKey.compareTo(b.sortKey)
                if (nameDiff != 0) return@sortedWith nameDiff
                a.channel.id.compareTo(b.channel.id)
            }.map { it.channel }
        }
    }

    internal data class PreparedChannel(
        val channel: Channel,
        val candidates: List<String>,
        val candidateSet: Set<String>,
        val sortKey: String,
        val sports: Set<String>,
    )

    fun prepareChannels(channels: List<Channel>): PreparedChannels {
        val entries = channels.map { channel ->
            val sortKey = normalize(channel.name)
            val candidates = uniqueNormalized(
                listOfNotNull(
                    channel.broadcaster,
                    channel.name,
                    sortKey.replace(" ", ""),
                ) + channel.aliases,
            )
            PreparedChannel(
                channel = channel,
                candidates = candidates,
                candidateSet = candidates.toHashSet(),
                sortKey = sortKey,
                sports = channel.sports.toHashSet(),
            )
        }
        return PreparedChannels(entries)
    }

    fun matchChannelsForEvent(
        event: AgendaEvent,
        channels: List<Channel>,
    ): List<Channel> {
        return prepareChannels(channels).match(event)
    }

    private data class Scored(
        val channel: Channel,
        val broadcasterScore: Int,
        val sportMatch: Boolean,
        val sortKey: String,
    )

    private fun scoreBroadcaster(entry: PreparedChannel, broadcasters: List<String>): Int {
        if (broadcasters.isEmpty() || entry.candidates.isEmpty()) return 0
        var best = 0
        for (target in broadcasters) {
            if (entry.candidateSet.contains(target)) return 4
            if (target.length < 2) continue
            for (candidate in entry.candidates) {
                if (candidate.length >= 2 && (candidate.contains(target) || target.contains(candidate))) {
                    if (best < 2) best = 2
                }
            }
        }
        return best
    }

    private fun uniqueNormalized(values: List<String>): List<String> {
        val seen = HashSet<String>(values.size)
        val out = ArrayList<String>(values.size)
        for (value in values) {
            val clean = normalize(value)
            if (clean.isEmpty() || !seen.add(clean)) continue
            out += clean
        }
        return out
    }

    fun normalize(value: String): String {
        val lowered = value.trim().lowercase(Locale.ROOT)
        if (lowered.isEmpty()) return ""
        val decomposed = Normalizer.normalize(lowered, Normalizer.Form.NFD)
        return COMBINING_MARKS_REGEX.replace(decomposed, "")
    }
}
