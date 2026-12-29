package es.bootleague.tv.gateway

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class GatewayUrlTest {
    @Test
    fun normalizaSinBarraFinal() {
        assertEquals("http://192.168.1.10:8080", GatewayUrl.normalize("http://192.168.1.10:8080/"))
    }

    @Test
    fun añadeEsquemaHttpEnLan() {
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

    @Test
    fun rechazaHttpEnHostPublico() {
        val error = assertThrows(GatewayException::class.java) {
            GatewayUrl.normalize("http://example.com:8080")
        }
        assertTrue(error.message!!.contains("https"))
    }

    @Test
    fun rechazaDominioPublicoSinDns() {
        assertEquals(false, GatewayUrl.isCleartextAllowedHost("example.com"))
        assertThrows(GatewayException::class.java) {
            GatewayUrl.normalize("http://example.com:8080")
        }
    }

    @Test
    fun aceptaHttpsEnHostPublico() {
        assertEquals("https://example.com:8080", GatewayUrl.normalize("https://example.com:8080/"))
    }

    @Test
    fun aceptaHttpTailscale() {
        assertEquals(
            "https://servidor.casa.tailabcd.ts.net",
            GatewayUrl.normalize("https://servidor.casa.tailabcd.ts.net"),
        )
        assertEquals(
            "http://pc.casa.tailabcd.ts.net:8080",
            GatewayUrl.normalize("http://pc.casa.tailabcd.ts.net:8080"),
        )
    }

    @Test
    fun aceptaHttpRedPrivada() {
        assertEquals("http://10.0.0.5:8080", GatewayUrl.normalize("http://10.0.0.5:8080"))
        assertEquals("http://172.20.1.1:8080", GatewayUrl.normalize("http://172.20.1.1:8080"))
    }

    @Test
    fun isCleartextAllowedHostTsNet() {
        assertTrue(GatewayUrl.isCleartextAllowedHost("tv.gateway.tailnet.ts.net"))
    }

    @Test
    fun sinEsquemaUsaHttpsParaTsNetYDominiosPublicos() {
        assertEquals(
            "https://servidor.casa.tailabcd.ts.net",
            GatewayUrl.normalize("servidor.casa.tailabcd.ts.net"),
        )
        assertEquals(
            "https://tv.ejemplo.test:8443",
            GatewayUrl.normalize("tv.ejemplo.test:8443/"),
        )
    }

    @Test
    fun sinEsquemaUsaHttpSoloParaLocalhostLocalEIpPrivada() {
        assertEquals("http://localhost:8080", GatewayUrl.normalize("localhost:8080"))
        assertEquals("http://tele.local:8080", GatewayUrl.normalize("tele.local:8080"))
        assertEquals("http://192.168.1.40:8080", GatewayUrl.normalize("192.168.1.40:8080"))
    }

    @Test
    fun ipv6BloqueaCleartextEnFc001ConPrefijoDobleColonYPermiteLoopback() {
        assertEquals(false, GatewayUrl.isCleartextAllowedHost("::fc00:1"))
        assertThrows(GatewayException::class.java) {
            GatewayUrl.normalize("http://[::fc00:1]:8080")
        }
        assertTrue(GatewayUrl.isCleartextAllowedHost("::1"))
        assertEquals("http://[::1]:8080", GatewayUrl.normalize("http://[::1]:8080"))
    }

    @Test
    fun normalizaOrigenMayusculasYPuertosPorDefecto() {
        assertEquals("https://tv.example.com", GatewayUrl.normalize("https://TV.Example.COM:443/"))
        assertEquals("http://localhost", GatewayUrl.normalize("http://LOCALHOST:80/"))
        assertTrue(GatewayUrl.sameOrigin("https://tv.example.com", "https://TV.EXAMPLE.COM:443/"))
        assertTrue(GatewayUrl.sameOrigin("http://localhost:80", "http://LOCALHOST/"))
        assertFalse(GatewayUrl.sameOrigin("https://tv.example.com", "https://tv.example.com:8443"))
        assertFalse(GatewayUrl.sameOrigin("http://127.0.0.1:8080", "https://127.0.0.1:8080"))
        assertNotEquals(
            GatewayUrl.originOf("https://a.example.com"),
            GatewayUrl.originOf("https://b.example.com"),
        )
        assertNull(GatewayUrl.originOf("not a valid url ://"))
    }

    @Test
    fun rechazaCredencialesEmbebidasQueryFragmentoYEsquemasNoHttp() {
        assertThrows(GatewayException::class.java) {
            GatewayUrl.normalize("https://user:pass@tv.example.com")
        }
        assertThrows(GatewayException::class.java) {
            GatewayUrl.normalize("https://tv.example.com?token=abc")
        }
        assertThrows(GatewayException::class.java) {
            GatewayUrl.normalize("https://tv.example.com#section")
        }
        assertThrows(GatewayException::class.java) {
            GatewayUrl.normalize("ftp://tv.example.com")
        }
        assertThrows(GatewayException::class.java) {
            GatewayUrl.normalize("javascript://tv.example.com")
        }
    }

    @Test
    fun resolveExigeMismoOrigenParaUrlsAbsolutasYRechazaProtocolRelative() {
        assertEquals(
            "https://TV.EXAMPLE.COM/v1/hls/s1/index.m3u8",
            GatewayUrl.resolve("https://tv.example.com:443", "https://TV.EXAMPLE.COM/v1/hls/s1/index.m3u8"),
        )
        assertThrows(GatewayException::class.java) {
            GatewayUrl.resolve("https://a.example.com", "https://evil.example.com/v1/hls/s1/index.m3u8")
        }
        assertThrows(GatewayException::class.java) {
            GatewayUrl.resolve("https://a.example.com", "//evil.example.com/v1/hls/s1/index.m3u8")
        }
        assertThrows(GatewayException::class.java) {
            GatewayUrl.resolve("https://a.example.com", "https://user:pass@a.example.com/v1/hls/s1/index.m3u8")
        }
    }
}