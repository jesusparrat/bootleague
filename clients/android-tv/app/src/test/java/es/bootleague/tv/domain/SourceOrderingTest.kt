package es.bootleague.tv.domain

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class SourceOrderingTest {
    private val channelId = "11111111-1111-4111-8111-111111111111"

    private fun makeSource(
        id: String,
        priority: Int,
        ok: Int = 0,
        checks: Int = 0,
        lastOkAt: String? = null,
        kind: String? = "acestream",
        url: String? = null,
        acestreamId: String? = "sintetico-$id",
        targetChannelId: String = channelId,
    ): Source {
        return Source(
            id = id,
            channelId = targetChannelId,
            acestreamId = acestreamId,
            kind = kind,
            url = url,
            quality = "FHD",
            label = "Origen $id",
            priority = priority,
            health = SourceHealth(checks = checks, ok = ok, lastOkAt = lastOkAt),
        )
    }

    @Test
    fun clasificaLosCuatroNivelesYExponeTierRankIgualQueTs() {
        assertEquals(0, SourceOrdering.TIER_RANK[SourceHealthTier.Reliable])
        assertEquals(1, SourceOrdering.TIER_RANK[SourceHealthTier.Untested])
        assertEquals(2, SourceOrdering.TIER_RANK[SourceHealthTier.Flaky])
        assertEquals(3, SourceOrdering.TIER_RANK[SourceHealthTier.Failing])
        assertEquals(4, SourceOrdering.FAILED_IN_SESSION_RANK)

        assertEquals(SourceHealthTier.Untested, SourceOrdering.sourceHealthTier(makeSource("a", 0, 0, 0)))
        assertEquals(
            SourceHealthTier.Reliable,
            SourceOrdering.sourceHealthTier(makeSource("b", 0, 1, 2, "2026-12-23T10:00:00.000Z")),
        )
        assertEquals(
            SourceHealthTier.Reliable,
            SourceOrdering.sourceHealthTier(makeSource("c", 0, 3, 4, "2026-12-23T10:00:00.000Z")),
        )
        assertEquals(
            SourceHealthTier.Flaky,
            SourceOrdering.sourceHealthTier(makeSource("d", 0, 1, 3, "2026-12-23T10:00:00.000Z")),
        )
        assertEquals(SourceHealthTier.Failing, SourceOrdering.sourceHealthTier(makeSource("e", 0, 0, 2, null)))
    }

    @Test
    fun parseIsoTimestampMsCoincideConTsEnNulosFechasInvalidasYOffsets() {
        assertNull(SourceOrdering.parseIsoTimestampMs(null))
        assertNull(SourceOrdering.parseIsoTimestampMs(""))
        assertNull(SourceOrdering.parseIsoTimestampMs("   "))
        assertNull(SourceOrdering.parseIsoTimestampMs("fecha-rota"))
        assertNull(SourceOrdering.parseIsoTimestampMs("2026-12-23"))
        assertNull(SourceOrdering.parseIsoTimestampMs("2026-12-23T12:00:00"))
        assertNull(SourceOrdering.parseIsoTimestampMs("2026-02-30T10:00:00Z"))
        assertNull(SourceOrdering.parseIsoTimestampMs("2026-02-29T10:00:00Z"))

        val expected = Instant.parse("2026-12-23T12:00:00.500Z").toEpochMilli()
        assertEquals(expected, SourceOrdering.parseIsoTimestampMs("2026-12-23T12:00:00.5Z"))
        assertEquals(expected, SourceOrdering.parseIsoTimestampMs(" 2026-12-23t14:00:00.500+02:00 "))
        assertEquals(expected, SourceOrdering.parseIsoTimestampMs("2026-12-23T12:00:00.500999z"))
        assertEquals(
            Instant.parse("2024-02-29T00:00:00Z").toEpochMilli(),
            SourceOrdering.parseIsoTimestampMs("2024-02-29T00:00:00Z"),
        )
    }

    @Test
    fun ordenaLosCincoNivelesDeFormaDeterminista() {
        val failing = makeSource("failing", priority = 0, ok = 0, checks = 2, lastOkAt = null)
        val flaky = makeSource("flaky", priority = 0, ok = 1, checks = 4, lastOkAt = "2026-12-23T09:00:00.000Z")
        val untested = makeSource("untested", priority = 0, ok = 0, checks = 0, lastOkAt = null)
        val reliable = makeSource("reliable", priority = 10, ok = 1, checks = 2, lastOkAt = "2026-12-23T08:00:00.000Z")
        val failedNow = makeSource("failed-now", priority = 0, ok = 5, checks = 5, lastOkAt = "2026-12-23T12:00:00.000Z")

        val sorted = SourceOrdering.sortSourcesForPlayback(
            listOf(failedNow, failing, flaky, untested, reliable),
            setOf("failed-now"),
        )

        assertEquals(
            listOf("reliable", "untested", "flaky", "failing", "failed-now"),
            sorted.map { it.id },
        )
    }

    @Test
    fun desempataFiablesPorLastOkAtDescRatioDescPriorityAscEIdAsc() {
        val newest = makeSource("s-newest", priority = 9, ok = 1, checks = 2, lastOkAt = "2026-12-23T12:00:00.000Z")
        val highRatio = makeSource("s-ratio", priority = 5, ok = 4, checks = 4, lastOkAt = "2026-12-23T10:00:00.000Z")
        val prioB = makeSource("s-b", priority = 1, ok = 2, checks = 4, lastOkAt = "2026-12-23T10:00:00.000Z")
        val prioA2 = makeSource("s-a2", priority = 0, ok = 2, checks = 4, lastOkAt = "2026-12-23T10:00:00.000Z")
        val prioA1 = makeSource("s-a1", priority = 0, ok = 2, checks = 4, lastOkAt = "2026-12-23T10:00:00.000Z")
        val nullDate = makeSource("s-null", priority = 0, ok = 5, checks = 5, lastOkAt = null)

        val sorted = SourceOrdering.sortSourcesForPlayback(
            listOf(nullDate, prioB, prioA2, highRatio, prioA1, newest),
        )

        assertEquals(
            listOf("s-newest", "s-ratio", "s-a1", "s-a2", "s-b", "s-null"),
            sorted.map { it.id },
        )
    }

    @Test
    fun trataFechasInvalidasIgualQueNulosYDesempataOffsetsEquivalentes() {
        val validUtc = makeSource("s-utc", priority = 2, ok = 2, checks = 4, lastOkAt = "2026-12-23T12:00:00Z")
        val validOffsetHigherRatio = makeSource("s-off", priority = 9, ok = 3, checks = 4, lastOkAt = "2026-12-23T14:00:00+02:00")
        val invalidRollover = makeSource("s-inv-b", priority = 0, ok = 5, checks = 5, lastOkAt = "2026-02-30T10:00:00Z")
        val invalidGarbage = makeSource("s-inv-a", priority = 0, ok = 5, checks = 5, lastOkAt = "no-es-fecha")
        val nullDate = makeSource("s-null", priority = 1, ok = 5, checks = 5, lastOkAt = null)

        val sorted = SourceOrdering.sortSourcesForPlayback(
            listOf(nullDate, invalidRollover, validUtc, invalidGarbage, validOffsetHigherRatio),
        )

        assertEquals(
            listOf("s-off", "s-utc", "s-inv-a", "s-inv-b", "s-null"),
            sorted.map { it.id },
        )
    }

    @Test
    fun desempataIdDeFormaLexicograficaEstricta() {
        val sorted = SourceOrdering.sortSourcesForPlayback(
            listOf(
                makeSource("a-id", priority = 1),
                makeSource("B-id", priority = 1),
                makeSource("A-id", priority = 1),
            ),
        )

        assertEquals(listOf("A-id", "B-id", "a-id"), sorted.map { it.id })
    }

    @Test
    fun desempataSinProbarPorPriorityAscEIdAsc() {
        val sorted = SourceOrdering.sortSourcesForPlayback(
            listOf(
                makeSource("u-2", priority = 2),
                makeSource("u-b", priority = 1),
                makeSource("u-a", priority = 1),
            ),
        )

        assertEquals(listOf("u-a", "u-b", "u-2"), sorted.map { it.id })
    }

    @Test
    fun desempataDudosasPorLastOkAtDescRatioDescPriorityAscEIdAsc() {
        val newest = makeSource("d-new", priority = 9, ok = 1, checks = 5, lastOkAt = "2026-12-23T11:00:00.000Z")
        val betterRatio = makeSource("d-ratio", priority = 5, ok = 2, checks = 5, lastOkAt = "2026-12-23T09:00:00.000Z")
        val prioB = makeSource("d-b", priority = 2, ok = 1, checks = 3, lastOkAt = "2026-12-23T09:00:00.000Z")
        val prioA = makeSource("d-a", priority = 1, ok = 1, checks = 3, lastOkAt = "2026-12-23T09:00:00.000Z")
        val nullDate = makeSource("d-null", priority = 0, ok = 1, checks = 3, lastOkAt = null)

        val sorted = SourceOrdering.sortSourcesForPlayback(
            listOf(nullDate, prioB, betterRatio, prioA, newest),
        )

        assertEquals(
            listOf("d-new", "d-ratio", "d-a", "d-b", "d-null"),
            sorted.map { it.id },
        )
    }

    @Test
    fun desempataFailingPorChecksAscPriorityAscEIdAsc() {
        val manyFails = makeSource("f-many", priority = 0, ok = 0, checks = 5)
        val fewPrio2 = makeSource("f-p2", priority = 2, ok = 0, checks = 1)
        val fewB = makeSource("f-b", priority = 1, ok = 0, checks = 1)
        val fewA = makeSource("f-a", priority = 1, ok = 0, checks = 1)

        val sorted = SourceOrdering.sortSourcesForPlayback(listOf(manyFails, fewPrio2, fewB, fewA))

        assertEquals(listOf("f-a", "f-b", "f-p2", "f-many"), sorted.map { it.id })
    }

    @Test
    fun desempataFallidasEnSesionPorPriorityAscEIdAsc() {
        val sorted = SourceOrdering.sortSourcesForPlayback(
            listOf(
                makeSource("x-2", priority = 2, ok = 5, checks = 5, lastOkAt = "2026-12-23T12:00:00.000Z"),
                makeSource("x-b", priority = 1, ok = 0, checks = 0, lastOkAt = null),
                makeSource("x-a", priority = 1, ok = 0, checks = 4, lastOkAt = null),
            ),
            setOf("x-2", "x-b", "x-a"),
        )

        assertEquals(listOf("x-a", "x-b", "x-2"), sorted.map { it.id })
    }

    @Test
    fun mantieneDistincionEntreHlsDirectasYAceStreamYDescartaHlsSinUrl() {
        val hlsReliable = makeSource(
            id = "hls-ok",
            priority = 5,
            ok = 3,
            checks = 4,
            lastOkAt = "2026-12-23T12:00:00Z",
            kind = "hls",
            url = "https://stream.ejemplo.test/directo.m3u8",
            acestreamId = null,
        )
        val aceUntested = makeSource(
            id = "ace-new",
            priority = 0,
            kind = "acestream",
            url = null,
            acestreamId = "sintetico-ace-new",
        )
        val hlsFailing = makeSource(
            id = "hls-bad",
            priority = 0,
            ok = 0,
            checks = 3,
            kind = "hls",
            url = "https://stream.ejemplo.test/respaldo.m3u8",
            acestreamId = null,
        )
        val hlsBroken = makeSource(
            id = "hls-empty",
            priority = 0,
            ok = 5,
            checks = 5,
            lastOkAt = "2026-12-23T13:00:00Z",
            kind = "hls",
            url = "   ",
            acestreamId = null,
        )
        val otherChannel = makeSource(
            id = "other-ch",
            priority = 0,
            targetChannelId = "22222222-2222-4222-8222-222222222222",
        )

        val ordered = SourceOrdering.sourcesForChannel(
            listOf(otherChannel, hlsBroken, hlsFailing, aceUntested, hlsReliable),
            channelId,
        )

        assertEquals(listOf("hls-ok", "ace-new", "hls-bad"), ordered.map { it.id })
        assertTrue(ordered[0].isDirectHls())
        assertFalse(ordered[1].isDirectHls())
        assertTrue(ordered[2].isDirectHls())
    }

    @Test
    fun deserializaFuenteHlsConClaveJsonHlsUrlYValidaUrlsSeguras() {
        val json = Json {
            ignoreUnknownKeys = true
            isLenient = true
        }
        val tdtJson = """
            {
              "id": "src-tdt-la1",
              "channelId": "$channelId",
              "acestreamId": "",
              "kind": "hls",
              "hlsUrl": "https://rtve.ejemplo.test/la1/master.m3u8?token=abc",
              "quality": "FHD",
              "label": "TDT Directo",
              "priority": 0,
              "health": { "checks": 2, "ok": 2, "lastOkAt": "2026-12-30T10:00:00Z" }
            }
        """.trimIndent()

        val source = json.decodeFromString(Source.serializer(), tdtJson)
        assertEquals("https://rtve.ejemplo.test/la1/master.m3u8?token=abc", source.directHlsUrl())
        assertTrue(source.isDirectHls())
        assertTrue(source.isPlayable())

        val loopbackHls = Source(
            id = "src-loopback",
            channelId = channelId,
            acestreamId = "",
            kind = "hls",
            hlsUrl = "http://127.0.0.1:8080/live.m3u8",
        )
        assertEquals("http://127.0.0.1:8080/live.m3u8", loopbackHls.directHlsUrl())
        assertTrue(loopbackHls.isDirectHls())
        assertTrue(loopbackHls.isPlayable())

        // URLs no HTTPS fuera de loopback, esquemas no HTTP(S) o con credenciales se rechazan
        val unsafeUrls = listOf(
            "http://stream.ejemplo.test/live.m3u8",
            "http://192.168.1.20:8080/live.m3u8",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "https://user:pass@stream.ejemplo.test/live.m3u8",
            "https://stream.ejemplo.test/live\n.m3u8",
        )
        for (bad in unsafeUrls) {
            val badSource = Source(
                id = "src-bad",
                channelId = channelId,
                acestreamId = "",
                kind = "hls",
                hlsUrl = bad,
            )
            assertNull("Debía rechazar $bad", badSource.directHlsUrl())
            assertFalse("Debía rechazar isDirectHls para $bad", badSource.isDirectHls())
            assertFalse("Debía rechazar isPlayable para $bad", badSource.isPlayable())
        }
    }
}