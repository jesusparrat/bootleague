package es.bootleague.tv.domain

import java.text.Normalizer

/**
 * Empareja canales con eventos de agenda, alineado con matchChannelsForEvent en playback.ts.
 */
object EventMatching {
    fun matchChannelsForEvent(
        event: AgendaEvent,
        channels: List<Channel>,
    ): List<Channel> {
        val broadcasters = uniqueNormalized(event.broadcasters)
        val scored = mutableListOf<Scored>()

        for (channel in channels) {
            val broadcasterScore = scoreBroadcaster(channel, broadcasters)
            val sportMatch = channel.sports.contains(event.sport)
            if (broadcasterScore == 0 && !sportMatch) continue
            scored += Scored(channel, broadcasterScore, sportMatch, normalize(channel.name))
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

    private data class Scored(
        val channel: Channel,
        val broadcasterScore: Int,
        val sportMatch: Boolean,
        val sortKey: String,
    )

    private fun scoreBroadcaster(channel: Channel, broadcasters: List<String>): Int {
        if (broadcasters.isEmpty()) return 0
        val candidates = uniqueNormalized(
            listOfNotNull(
                channel.broadcaster,
                channel.name,
                channelKey(channel.name),
            ) + channel.aliases,
        )
        var best = 0
        for (target in broadcasters) {
            for (candidate in candidates) {
                if (candidate == target) return 4
                if (target.length >= 2 && candidate.length >= 2) {
                    if (candidate.contains(target) || target.contains(candidate)) {
                        if (best < 2) best = 2
                    }
                }
            }
        }
        return best
    }

    private fun channelKey(name: String): String = normalize(name).replace(" ", "")

    private fun uniqueNormalized(values: List<String>): List<String> {
        val seen = mutableSetOf<String>()
        val out = mutableListOf<String>()
        for (value in values) {
            val clean = normalize(value)
            if (clean.isEmpty() || seen.contains(clean)) continue
            seen += clean
            out += clean
        }
        return out
    }

    fun normalize(value: String): String {
        val lowered = value.trim().lowercase()
        val decomposed = Normalizer.normalize(lowered, Normalizer.Form.NFD)
        return decomposed.replace(Regex("\\p{M}+"), "")
    }
}