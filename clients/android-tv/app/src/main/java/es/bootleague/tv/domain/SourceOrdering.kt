package es.bootleague.tv.domain

import java.time.OffsetDateTime
import java.util.Locale

/**
 * Clasificación de salud de una fuente en 4 niveles,
 * 1:1 con SourceHealthTier en packages/domain/src/playback.ts.
 */
enum class SourceHealthTier(val rank: Int) {
    Reliable(0),
    Untested(1),
    Flaky(2),
    Failing(3),
}

/**
 * Ordena las fuentes de un canal para reproducción y failover en 5 niveles deterministas,
 * paridad 1:1 con packages/domain/src/playback.ts:
 * 0 fiable, 1 sin probar, 2 dudosa, 3 suele fallar y 4 fallida en la sesión actual.
 *
 * Desempates:
 * - En fiable (0) y dudosa (2): lastOkAt desc (nulos e inválidos al final), ratio ok/checks desc.
 * - En suele fallar (3): menor nº de checks asc.
 * - En todos los niveles: priority asc e id lexicográfico asc.
 */
object SourceOrdering {
    const val FAILED_IN_SESSION_RANK: Int = 4

    val TIER_RANK: Map<SourceHealthTier, Int> = mapOf(
        SourceHealthTier.Reliable to 0,
        SourceHealthTier.Untested to 1,
        SourceHealthTier.Flaky to 2,
        SourceHealthTier.Failing to 3,
    )

    private val ISO_INSTANT_REGEX = Regex(
        "^(\\d{4})-(\\d{2})-(\\d{2})[Tt](\\d{2}):(\\d{2}):(\\d{2})(?:\\.(\\d{1,9}))?(?:([Zz])|([+-])(\\d{2}):(\\d{2}))$",
    )

    fun sourceHealthTier(source: Source): SourceHealthTier {
        val checks = source.health.checks
        val ok = source.health.ok
        if (checks <= 0) return SourceHealthTier.Untested
        if (ok <= 0) return SourceHealthTier.Failing
        return if (ok.toDouble() / checks.toDouble() >= 0.5) {
            SourceHealthTier.Reliable
        } else {
            SourceHealthTier.Flaky
        }
    }

    /**
     * Analiza un instante ISO-8601 estricto con desplazamiento UTC (Z o +/-HH:MM) a milisegundos epoch.
     * Devuelve null para nulos, cadenas vacías, fechas sin hora/zona o fechas imposibles.
     * Comportamiento 1:1 con parseIsoTimestampMs en packages/domain/src/playback.ts.
     */
    fun parseIsoTimestampMs(raw: String?): Long? {
        if (raw == null) return null
        val trimmed = raw.trim()
        if (!ISO_INSTANT_REGEX.matches(trimmed)) return null
        val normalized = trimmed.uppercase(Locale.ROOT)
        return runCatching {
            OffsetDateTime.parse(normalized).toInstant().toEpochMilli()
        }.getOrNull()
    }

    fun sortSourcesForPlayback(
        sources: List<Source>,
        failedIds: Set<String> = emptySet(),
    ): List<Source> {
        return sources.sortedWith { a, b ->
            val rankA = sourceRank(a, failedIds)
            val rankB = sourceRank(b, failedIds)
            if (rankA != rankB) return@sortedWith rankA - rankB

            if (rankA == 0 || rankA == 2) {
                val lastDiff = compareLastOkAtDesc(a.health.lastOkAt, b.health.lastOkAt)
                if (lastDiff != 0) return@sortedWith lastDiff
                val ratioDiff = healthRatio(b).compareTo(healthRatio(a))
                if (ratioDiff != 0) return@sortedWith ratioDiff
            } else if (rankA == 3) {
                val checksDiff = a.health.checks.compareTo(b.health.checks)
                if (checksDiff != 0) return@sortedWith checksDiff
            }

            if (a.priority != b.priority) return@sortedWith a.priority.compareTo(b.priority)
            a.id.compareTo(b.id)
        }
    }

    /**
     * Filtra las fuentes reproducibles de un canal manteniendo la distinción entre
     * fuentes HLS directas (kind == "hls" con url válida) y fuentes AceStream.
     */
    fun sourcesForChannel(
        catalogSources: List<Source>,
        channelId: String,
        failedIds: Set<String> = emptySet(),
    ): List<Source> {
        val channelSources = catalogSources.filter { it.channelId == channelId && it.isPlayable() }
        return sortSourcesForPlayback(channelSources, failedIds)
    }

    private fun sourceRank(source: Source, failed: Set<String>): Int {
        if (failed.contains(source.id)) return FAILED_IN_SESSION_RANK
        return TIER_RANK.getValue(sourceHealthTier(source))
    }

    private fun healthRatio(source: Source): Double {
        return if (source.health.checks > 0) {
            source.health.ok.toDouble() / source.health.checks.toDouble()
        } else {
            0.0
        }
    }

    private fun compareLastOkAtDesc(a: String?, b: String?): Int {
        val aTime = parseIsoTimestampMs(a)
        val bTime = parseIsoTimestampMs(b)
        if (aTime == bTime) return 0
        if (aTime == null) return 1
        if (bTime == null) return -1
        return bTime.compareTo(aTime)
    }
}