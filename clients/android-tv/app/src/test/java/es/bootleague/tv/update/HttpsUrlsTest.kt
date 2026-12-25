package es.bootleague.tv.update

import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.Assert.fail

class HttpsUrlsTest {
    @Test
    fun aceptaHttps() {
        val url = "https://api.github.com/repos/jesusparrat/bootleague/releases"
        assertEquals(url, HttpsUrls.requireHttps(url))
    }

    @Test
    fun rechazaHttp() {
        try {
            HttpsUrls.requireHttps("http://example.com/foo")
            fail("debía fallar")
        } catch (e: UpdateException) {
            assertEquals(true, e.message?.contains("https") == true)
        }
    }

    @Test
    fun rechazaEsquemaInvalido() {
        assertEquals(false, HttpsUrls.isHttps("ftp://example.com"))
    }
}