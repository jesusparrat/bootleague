package es.bootleague.tv.playback

import es.bootleague.tv.domain.SessionTelemetry
import org.junit.Assert.assertEquals
import org.junit.Test

class TelemetryFormatTest {
    @Test
    fun nullTelemetryReturnsEmptyStringWithoutInventingData() {
        assertEquals("", TelemetryFormat.format(null))
    }

    @Test
    fun prebufWithAndWithoutProgress() {
        assertEquals(
            "Preparando 42 % · 3 pares",
            TelemetryFormat.format(SessionTelemetry(status = "prebuf", peers = 3, progress = 42.9)),
        )
        assertEquals(
            "Preparando",
            TelemetryFormat.format(SessionTelemetry(status = "prebuf", progress = 0.0)),
        )
    }

    @Test
    fun dlWithSingularPeerAndSpeed() {
        assertEquals(
            "Recibiendo señal · 1 par · 850 KB/s",
            TelemetryFormat.format(SessionTelemetry(status = "dl", peers = 1, speedDown = 850.4)),
        )
    }

    @Test
    fun zeroSpeedIsOmitted() {
        assertEquals(
            "Recibiendo señal · 5 pares",
            TelemetryFormat.format(SessionTelemetry(status = "dl", peers = 5, speedDown = 0.0)),
        )
    }
}
