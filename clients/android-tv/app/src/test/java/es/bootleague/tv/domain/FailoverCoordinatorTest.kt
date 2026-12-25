package es.bootleague.tv.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FailoverCoordinatorTest {
    private val channelId = "11111111-1111-4111-8111-111111111111"

    @Test
    fun eligeSiguienteFuenteNoIntentada() {
        val sources = listOf(
            src("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
            src("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", priority = 1),
        )
        val next = FailoverCoordinator.pickFailoverSource(
            FailoverCoordinator.Context(
                sources = sources,
                attemptedSourceIds = setOf(sources[0].id),
                failedSourceIds = setOf(sources[0].id),
                manualSourcePick = false,
            ),
        )
        assertEquals(sources[1].id, next?.id)
    }

    @Test
    fun noEntraEnBucleCuandoSeProbaronTodas() {
        val sources = listOf(
            src("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
            src("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
        )
        val next = FailoverCoordinator.pickFailoverSource(
            FailoverCoordinator.Context(
                sources = sources,
                attemptedSourceIds = sources.map { it.id }.toSet(),
                failedSourceIds = sources.map { it.id }.toSet(),
                manualSourcePick = false,
            ),
        )
        assertNull(next)
    }

    @Test
    fun respetaEleccionManual() {
        val sources = listOf(
            src("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
            src("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
        )
        val next = FailoverCoordinator.pickFailoverSource(
            FailoverCoordinator.Context(
                sources = sources,
                attemptedSourceIds = setOf(sources[0].id),
                failedSourceIds = setOf(sources[0].id),
                manualSourcePick = true,
            ),
        )
        assertNull(next)
    }

    private fun src(id: String, priority: Int = 0): Source = Source(
        id = id,
        channelId = channelId,
        acestreamId = "0123456789abcdef0123456789abcdef01234567",
        priority = priority,
    )
}