package es.bootleague.tv.domain

import org.junit.Assert.assertEquals
import org.junit.Test

class SourceOrderingTest {
    @Test
    fun ordenaPorPrioridadYRelegaFuenteMuerta() {
        val channelId = "11111111-1111-4111-8111-111111111111"
        val a = source("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", channelId, priority = 0)
        val b = source("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", channelId, priority = 1, dead = true)
        val c = source("cccccccc-cccc-4ccc-8ccc-cccccccccccc", channelId, priority = 2)
        val initial = SourceOrdering.sortSourcesForPlayback(listOf(a, b, c))
        assertEquals(listOf(a.id, c.id, b.id), initial.map { it.id })

        val afterFailA = SourceOrdering.sortSourcesForPlayback(listOf(a, b, c), setOf(a.id))
        assertEquals(listOf(c.id, b.id, a.id), afterFailA.map { it.id })
    }

    private fun source(id: String, channelId: String, priority: Int, dead: Boolean = false): Source {
        val health = if (dead) SourceHealth(checks = 2, ok = 0) else SourceHealth()
        return Source(
            id = id,
            channelId = channelId,
            acestreamId = "0123456789abcdef0123456789abcdef01234567",
            priority = priority,
            health = health,
        )
    }
}