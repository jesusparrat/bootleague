package es.bootleague.tv.domain

import es.bootleague.tv.gateway.GatewayClient
import es.bootleague.tv.ui.components.ChannelLogoCache
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SourceHealthLabelTest {
    private val json = Json { ignoreUnknownKeys = true }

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

    @Test
    fun signalBarSegmentsHonestForZeroOnePartialOverEightAndClampedOk() {
        assertEquals(
            List(8) { SignalSegment.Unchecked },
            SourceHealthLabel.signalBarSegments(SourceHealth(checks = 0, ok = 0)),
        )

        // 1/1 ilumina 1 segmento, no 8
        assertEquals(
            listOf(SignalSegment.Ok) + List(7) { SignalSegment.Unchecked },
            SourceHealthLabel.signalBarSegments(SourceHealth(checks = 1, ok = 1)),
        )

        // Parcial: 2 ok, 3 fail, 3 sin comprobar
        assertEquals(
            listOf(
                SignalSegment.Ok,
                SignalSegment.Ok,
                SignalSegment.Fail,
                SignalSegment.Fail,
                SignalSegment.Fail,
                SignalSegment.Unchecked,
                SignalSegment.Unchecked,
                SignalSegment.Unchecked,
            ),
            SourceHealthLabel.signalBarSegments(SourceHealth(checks = 5, ok = 2)),
        )

        // Más de 8 checks: round(9/12 * 8) = 6 ok, 2 fail
        assertEquals(
            List(6) { SignalSegment.Ok } + List(2) { SignalSegment.Fail },
            SourceHealthLabel.signalBarSegments(SourceHealth(checks = 12, ok = 9)),
        )

        // ok mayor que checks queda acotado a checks
        assertEquals(
            List(3) { SignalSegment.Ok } + List(5) { SignalSegment.Unchecked },
            SourceHealthLabel.signalBarSegments(SourceHealth(checks = 3, ok = 10)),
        )
    }

    @Test
    fun channelDeserializesWithWithoutAndNullLogoUrl() {
        val withLogo = json.decodeFromString(
            Channel.serializer(),
            """{"id":"c1","name":"Canal 1","group":"Deportes","logoUrl":"https://cdn.example.com/c1.png"}""",
        )
        assertEquals("https://cdn.example.com/c1.png", withLogo.logoUrl)

        val nullLogo = json.decodeFromString(
            Channel.serializer(),
            """{"id":"c2","name":"Canal 2","group":"Deportes","logoUrl":null}""",
        )
        assertNull(nullLogo.logoUrl)

        val withoutLogo = json.decodeFromString(
            Channel.serializer(),
            """{"id":"c3","name":"Canal 3","group":"Deportes"}""",
        )
        assertNull(withoutLogo.logoUrl)
    }

    @Test
    fun channelInitialsHandlesMultiWordAndSingleWordNames() {
        assertEquals("A1", ChannelLogoCache.channelInitials("Arena 1"))
        assertEquals("RN", ChannelLogoCache.channelInitials("Red Norte"))
        assertEquals("CA", ChannelLogoCache.channelInitials("Canal"))
        assertEquals("?", ChannelLogoCache.channelInitials("   "))
    }

    @Test
    fun gatewayClientFetchesLogoViaAuthenticatedProxyEndpoint() = runBlocking {
        val server = MockWebServer()
        val payload = byteArrayOf(1, 2, 3, 4)
        server.enqueue(MockResponse().setResponseCode(200).setBody(Buffer().write(payload)))
        server.enqueue(MockResponse().setResponseCode(404))
        server.start()
        try {
            val client = GatewayClient(server.url("/").toString().trimEnd('/'), "mi-token")
            val bytes = client.fetchLogoBytes("https://cdn.example.com/logo.png")
            assertArrayEquals(payload, bytes)

            val req = server.takeRequest()
            assertEquals("/v1/logo?url=https%3A%2F%2Fcdn.example.com%2Flogo.png", req.path)
            assertEquals("Bearer mi-token", req.getHeader("Authorization"))

            val missing = client.fetchLogoBytes("https://cdn.example.com/missing.png")
            assertNull(missing)
        } finally {
            server.shutdown()
        }
    }
}
