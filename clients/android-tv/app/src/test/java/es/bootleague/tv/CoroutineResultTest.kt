package es.bootleague.tv

import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class CoroutineResultTest {
    @Test
    fun runSuspendCatching_propagaCancellationException() = runTest {
        try {
            runSuspendCatchingSuspend { throw CancellationException("cancelado") }
            fail("Se esperaba CancellationException")
        } catch (e: CancellationException) {
            assertEquals("cancelado", e.message)
        }
    }

    @Test
    fun runSuspendCatching_envuelveOtrasExcepciones() = runTest {
        val result = runSuspendCatchingSuspend { throw IOException("red") }
        assertTrue(result.isFailure)
        assertTrue(result.exceptionOrNull() is IOException)
    }

    @Test
    fun runSuspendCatching_exito() = runTest {
        val result = runSuspendCatchingSuspend { 42 }
        assertEquals(42, result.getOrThrow())
    }
}