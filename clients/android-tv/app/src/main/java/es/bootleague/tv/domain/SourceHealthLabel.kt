package es.bootleague.tv.domain

enum class HealthTier {
    Ok,
    Warn,
    Idle,
    Bad,
}

data class SourceHealthBadge(
    val label: String,
    val tier: HealthTier,
)

/**
 * Formatea la salud real de una fuente sin inventar porcentajes.
 * Si el motor no ha contestado nunca (checks == 0), se indica "Sin datos".
 */
object SourceHealthLabel {
    fun format(health: SourceHealth?): SourceHealthBadge {
        if (health == null || health.checks <= 0) {
            return SourceHealthBadge(label = "Sin datos", tier = HealthTier.Idle)
        }
        val ok = health.ok.coerceIn(0, health.checks)
        val checks = health.checks
        val tier = when {
            ok == checks -> HealthTier.Ok
            ok == 0 -> HealthTier.Bad
            else -> HealthTier.Warn
        }
        return SourceHealthBadge(label = "$ok/$checks ok", tier = tier)
    }

    fun formatChannelSummary(sources: List<Source>): SourceHealthBadge {
        val totalChecks = sources.sumOf { it.health.checks }
        val totalOk = sources.sumOf { it.health.ok.coerceIn(0, it.health.checks) }
        if (totalChecks <= 0) {
            return SourceHealthBadge(label = "Sin datos", tier = HealthTier.Idle)
        }
        return format(SourceHealth(checks = totalChecks, ok = totalOk))
    }
}
