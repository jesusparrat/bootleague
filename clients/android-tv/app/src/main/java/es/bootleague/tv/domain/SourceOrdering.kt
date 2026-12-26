package es.bootleague.tv.domain

/**
 * Ordena las fuentes de un canal para reproducción y failover,
 * equivalente a [sortSourcesForPlayback] en packages/domain/src/playback.ts.
 */
object SourceOrdering {
    fun sortSourcesForPlayback(
        sources: List<Source>,
        failedIds: Set<String> = emptySet(),
    ): List<Source> {
        return sources.sortedWith { a, b ->
            val rankDiff = sourceRank(a, failedIds) - sourceRank(b, failedIds)
            if (rankDiff != 0) return@sortedWith rankDiff
            if (a.priority != b.priority) return@sortedWith a.priority - b.priority
            a.id.compareTo(b.id)
        }
    }

    fun sourcesForChannel(
        catalogSources: List<Source>,
        channelId: String,
        failedIds: Set<String> = emptySet(),
    ): List<Source> {
        val channelSources = catalogSources.filter { it.channelId == channelId && it.isPlayable() }
        return sortSourcesForPlayback(channelSources, failedIds)
    }

    private fun sourceRank(source: Source, failed: Set<String>): Int {
        if (failed.contains(source.id)) return 2
        if (source.health.checks > 0 && source.health.ok == 0) return 1
        return 0
    }
}