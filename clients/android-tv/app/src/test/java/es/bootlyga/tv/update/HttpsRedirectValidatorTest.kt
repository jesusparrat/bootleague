package es.bootlyga.tv.update

import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import okio.BufferedSource
import okio.ForwardingSource
import okio.buffer
import org.junit.Assert.assertFalse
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
    fun noCierraRespuestaSiLaCadenaEsValida() {
        val trackingBody = TrackingCloseResponseBody("payload")
        val first = responseFor("https://seguro.test/paso", code = 302)
        val final = responseFor(
            url = "https://seguro.test/final",
            code = 200,
            prior = first,
            body = trackingBody,
        )
        HttpsRedirectValidator.validateResponseChainClosingOnFailure(final)
        assertFalse("una cadena válida no debe cerrar la respuesta", trackingBody.wasClosed)
    }

    @Test
    fun cierraRespuestaSiLaCadenaEsInvalida() {
        val httpHop = responseFor("http://inseguro.test/paso", code = 302)
        val trackingBody = TrackingCloseResponseBody("payload")
        val final = responseFor(
            url = "https://seguro.test/final",
            code = 200,
            prior = httpHop,
            body = trackingBody,
        )
        try {
            HttpsRedirectValidator.validateResponseChainClosingOnFailure(final)
            fail("debía fallar")
        } catch (e: UpdateException) {
            assertTrue(e.message?.contains("inseguro") == true || e.message?.contains("http") == true)
        }
        assertTrue("la respuesta debe cerrarse ante cadena inválida", trackingBody.wasClosed)
    }

    private class TrackingCloseResponseBody(
        payload: String,
    ) : ResponseBody() {
        private val buffer: Buffer = Buffer().writeUtf8(payload)
        var wasClosed: Boolean = false
            private set

        override fun contentLength(): Long = buffer.size

        override fun contentType() = null

        override fun source(): BufferedSource {
            return object : ForwardingSource(buffer) {
                override fun close() {
                    markClosed()
                    super.close()
                }
            }.buffer()
        }

        override fun close() {
            markClosed()
            super.close()
        }

        private fun markClosed() {
            wasClosed = true
        }
    }

    private fun responseFor(
        url: String,
        code: Int,
        prior: Response? = null,
        body: okhttp3.ResponseBody? = null,
    ): Response {
        val builder = Response.Builder()
            .request(Request.Builder().url(url).build())
            .protocol(Protocol.HTTP_1_1)
            .code(code)
            .message("OK")
        if (code == 200) {
            builder.body(body ?: "".toResponseBody(null))
        }
        if (prior != null) {
            builder.priorResponse(prior)
        }
        return builder.build()
    }
}