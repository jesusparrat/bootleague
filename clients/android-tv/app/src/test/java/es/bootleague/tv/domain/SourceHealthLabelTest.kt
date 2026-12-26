package es.bootleague.tv.domain

import org.junit.Assert.assertEquals
import org.junit.Test

class SourceHealthLabelTest {
    @Test
    fun zeroChecksReportsNoDataInsteadOfPercentage() {
        val badge = SourceHealthLabel.format(SourceHealth(checks = 0, ok = 0))
        assertEquals("Sin datos", badge.label)
        assertEquals(HealthTier.Idle, badge.tier)

        val nullBadge = SourceHealthLabel.format(null)
        assertEquals("Sin datos", nullBadge.label)
        assertEquals(HealthTier.Idle, nullBadge.tier)
    }

    @Test
    fun formatsOkWarnAndBadHonestly() {
        assertEquals(
            SourceHealthBadge("4/4 ok", HealthTier.Ok),
            SourceHealthLabel.format(SourceHealth(checks = 4, ok = 4)),
        )
        assertEquals(
            SourceHealthBadge("2/5 ok", HealthTier.Warn),
            SourceHealthLabel.format(SourceHealth(checks = 5, ok = 2)),
        )
        assertEquals(
            SourceHealthBadge("0/3 ok", HealthTier.Bad),
            SourceHealthLabel.format(SourceHealth(checks = 3, ok = 0)),
        )
    }

    @Test
    fun channelSummaryAggregatesAcrossSources() {
        val sources = listOf(
            Source(id = "s1", channelId = "c1", acestreamId = "fake1", health = SourceHealth(checks = 2, ok = 2)),
            Source(id = "s2", channelId = "c1", acestreamId = "fake2", health = SourceHealth(checks = 2, ok = 1)),
        )
        assertEquals(
            SourceHealthBadge("3/4 ok", HealthTier.Warn),
            SourceHealthLabel.formatChannelSummary(sources),
        )
    }

    @Test
    fun channelSummaryWithNoChecksReportsNoData() {
        val sources = listOf(
            Source(id = "s1", channelId = "c1", acestreamId = "fake1", health = SourceHealth()),
        )
        assertEquals(
            SourceHealthBadge("Sin datos", HealthTier.Idle),
            SourceHealthLabel.formatChannelSummary(sources),
        )
    }
}
