package es.bootleague.tv

import kotlinx.coroutines.CancellationException

/**
 * Igual que [runCatching], pero deja propagar [CancellationException] en bloques suspend o de corrutina.
 */
inline fun <R> runSuspendCatching(block: () -> R): Result<R> {
    return try {
        Result.success(block())
    } catch (e: CancellationException) {
        throw e
    } catch (e: Throwable) {
        Result.failure(e)
    }
}

suspend inline fun <R> runSuspendCatchingSuspend(crossinline block: suspend () -> R): Result<R> {
    return try {
        Result.success(block())
    } catch (e: CancellationException) {
        throw e
    } catch (e: Throwable) {
        Result.failure(e)
    }
}