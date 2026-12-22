package es.bootlyga.tv.gateway

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class GatewayUrlTest {
    @Test
    fun normalizaSinBarraFinal() {
        assertEquals("http://192.168.1.10:8080", GatewayUrl.normalize("http://192.168.1.10:8080/"))
    }

    @Test
    fun añadeEsquemaHttp() {
        assertEquals("http://100.64.0.2:8080", GatewayUrl.normalize("100.64.0.2:8080"))
    }

    @Test
    fun resuelveRutaRelativa() {
        val base = "http://127.0.0.1:8080"
        assertEquals(
            "http://127.0.0.1:8080/v1/hls/session/index.m3u8",
            GatewayUrl.resolve(base, "/v1/hls/session/index.m3u8"),
        )
    }

    @Test
    fun rechazaVacio() {
        assertThrows(GatewayException::class.java) {
            GatewayUrl.normalize("  ")
        }
    }
}