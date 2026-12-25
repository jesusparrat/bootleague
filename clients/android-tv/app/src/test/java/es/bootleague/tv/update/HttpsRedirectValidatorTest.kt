package es.bootleague.tv.update

import okhttp3.MediaType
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
        val tracked = closedTrackingBody("payload")
        val first = responseFor("https://seguro.test/paso", code = 302)
        val final = responseFor(
            url = "https://seguro.test/final",
            code = 200,
            prior = first,
            body = tracked.body,
        )
        HttpsRedirectValidator.validateResponseChainClosingOnFailure(final)
        assertFalse("una cadena válida no debe cerrar la respuesta", tracked.isClosed())
    }

    @Test
    fun cierraRespuestaSiLaCadenaEsInvalida() {
        val tracked = closedTrackingBody("payload")
        val httpHop = responseFor("http://inseguro.test/paso", code = 302)
        val final = responseFor(
            url = "https://seguro.test/final",
            code = 200,
            prior = httpHop,
            body = tracked.body,
        )
        try {
            HttpsRedirectValidator.validateResponseChainClosingOnFailure(final)
            fail("debía fallar")
        } catch (e: UpdateException) {
            assertTrue(e.message?.contains("inseguro") == true || e.message?.contains("http") == true)
        }
        assertTrue("la respuesta debe cerrarse ante cadena inválida", tracked.isClosed())
    }

    private fun closedTrackingBody(payload: String): ClosedTrackingBody {
        var closed = false
        val source = object : ForwardingSource(Buffer().writeUtf8(payload)) {
            override fun close() {
                closed = true
                super.close()
            }
        }.buffer()
        val trackingBody = object : ResponseBody() {
            override fun contentType(): MediaType? = null

            override fun contentLength(): Long = -1L

            override fun source(): BufferedSource = source

            override fun close() {
                closed = true
                super.close()
            }
        }
        return ClosedTrackingBody(trackingBody) { closed }
    }

    private data class ClosedTrackingBody(
        val body: ResponseBody,
        val isClosed: () -> Boolean,
    )

    private fun responseFor(
        url: String,
        code: Int,
        prior: Response? = null,
        body: ResponseBody? = null,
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