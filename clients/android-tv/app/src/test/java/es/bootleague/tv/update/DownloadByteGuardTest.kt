package es.bootleague.tv.update

import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test

class DownloadByteGuardTest {
    @Test
    fun rechazaContentLengthPorEncimaDelLimite() {
        try {
            DownloadByteGuard.ensureContentLength(OtaUpdateRepository.MAX_APK_BYTES + 1, OtaUpdateRepository.MAX_APK_BYTES)
            fail("debía fallar")
        } catch (_: UpdateException) {
        }
    }

    @Test
    fun rechazaChunkQueSuperaLimite() {
        try {
            DownloadByteGuard.addReceived(OtaUpdateRepository.MAX_APK_BYTES - 10, 20, OtaUpdateRepository.MAX_APK_BYTES)
            fail("debía fallar")
        } catch (_: UpdateException) {
        }
    }

    @Test
    fun acumulaBytesDentroDelLimite() {
        val next = DownloadByteGuard.addReceived(100, 50, OtaUpdateRepository.MAX_APK_BYTES)
        assertEquals(150L, next)
    }
}