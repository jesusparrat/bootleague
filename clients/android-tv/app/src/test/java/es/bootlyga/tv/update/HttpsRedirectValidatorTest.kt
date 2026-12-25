package es.bootlyga.tv.update

import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class HttpsRedirectValidatorTest {
    @Test
    fun rechazaCadenaHttpsHttpHttps() {
        val httpHop = responseFor("http://inseguro.test/paso", code = 302)
        val final = responseFor("https://seguro.test/final", code = 200, prior = httpHop)
        try {
            HttpsRedirectValidator.validateResponseChain(final)
            fail("debía fallar")
        } catch (e: UpdateException) {
            assertTrue(e.message?.contains("inseguro") == true || e.message?.contains("http") == true)
        }
    }

    @Test
    fun aceptaCadenaSoloHttps() {
        val first = responseFor("https://seguro.test/paso", code = 302)
        val final = responseFor("https://seguro.test/final", code = 200, prior = first)
        HttpsRedirectValidator.validateResponseChain(final)
    }

    @Test
    fun cierraRespuestaSiLaCadenaEsInvalida() {
        val httpHop = responseFor("http://inseguro.test/paso", code = 302)
        val final = responseFor("https://seguro.test/final", code = 200, prior = httpHop)
        try {
            HttpsRedirectValidator.validateResponseChainClosingOnFailure(final)
            fail("debía fallar")
        } catch (e: UpdateException) {
            assertTrue(e.message?.contains("inseguro") == true || e.message?.contains("http") == true)
        }
        assertThrows(IllegalStateException::class.java) {
            final.body?.bytes()
        }
    }

    private fun responseFor(
        url: String,
        code: Int,
        prior: Response? = null,
    ): Response {
        val builder = Response.Builder()
            .request(Request.Builder().url(url).build())
            .protocol(Protocol.HTTP_1_1)
            .code(code)
            .message("OK")
        if (code == 200) {
            builder.body("".toResponseBody(null))
        }
        if (prior != null) {
            builder.priorResponse(prior)
        }
        return builder.build()
    }
}