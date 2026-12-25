package es.bootleague.tv.domain

/**
 * Elige la siguiente fuente automática sin repetir intentos en la misma pasada
 * ni saltar el pin manual del usuario. Equivalente a apps/web/src/failover.ts.
 */
object FailoverCoordinator {
    data class Context(
        val sources: List<Source>,
        val attemptedSourceIds: Set<String>,
        val failedSourceIds: Set<String>,
        val manualSourcePick: Boolean,
    )

    fun pickFailoverSource(ctx: Context): Source? {
        if (ctx.manualSourcePick) return null
        val ordered = SourceOrdering.sortSourcesForPlayback(ctx.sources, ctx.failedSourceIds)
        return ordered.firstOrNull { !ctx.attemptedSourceIds.contains(it.id) }
    }

    fun hasExhaustedRound(ctx: Context): Boolean {
        if (ctx.manualSourcePick) return true
        val ordered = SourceOrdering.sortSourcesForPlayback(ctx.sources, ctx.failedSourceIds)
        return ordered.all { ctx.attemptedSourceIds.contains(it.id) }
    }
}