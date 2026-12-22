package es.bootlyga.tv.gateway

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class GatewayClientTest {
    @Test
    fun parseaCatalogoConBearer() {
        val server = MockWebServer()
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """
                    {"version":1,"channels":[],"sources":[],"events":[]}
                    """.trimIndent(),
                ),
        )
        server.start()
        val client = GatewayClient(server.url("/").toString().trimEnd('/'), "secreto")
        val catalog = client.getCatalog()
        assertEquals(1, catalog.version)
        val request = server.takeRequest()
        assertEquals("Bearer secreto", request.getHeader("Authorization"))
        server.shutdown()
    }

    @Test
    fun abreSesionYEliminaEspectador() {
        val server = MockWebServer()
        server.enqueue(
            MockResponse()
                .setResponseCode(201)
                .setBody(
                    """
                    {
                      "sessionId":"22222222-2222-4222-8222-222222222222",
                      "playbackId":"33333333-3333-4333-8333-333333333333",
                      "manifestUrl":"/v1/hls/22222222-2222-4222-8222-222222222222/index.m3u8"
                    }
                    """.trimIndent(),
                ),
        )
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"ok":true}"""))
        server.start()
        val base = server.url("/").toString().trimEnd('/')
        val client = GatewayClient(base, "clave")
        val session = client.openSession("0123456789abcdef0123456789abcdef01234567")
        assertTrue(session.manifestUrl.contains("/v1/hls/"))
        client.releaseViewer(session.sessionId, session.playbackId)
        val open = server.takeRequest()
        assertEquals("/v1/sessions", open.path)
        assertEquals("POST", open.method)
        val release = server.takeRequest()
        assertEquals(
            "/v1/sessions/22222222-2222-4222-8222-222222222222/viewers/33333333-3333-4333-8333-333333333333",
            release.path,
        )
        assertEquals("DELETE", release.method)
        server.shutdown()
    }

    @Test
    fun propagaErrorDelGateway() {
        val server = MockWebServer()
        server.enqueue(
            MockResponse()
                .setResponseCode(401)
                .setBody("""{"error":"Clave no válida."}"""),
        )
        server.start()
        val client = GatewayClient(server.url("/").toString().trimEnd('/'), "mala")
        try {
            client.getCatalog()
            fail("Se esperaba GatewayException")
        } catch (caught: GatewayException) {
            assertEquals(401, caught.statusCode)
            assertEquals("Clave no válida.", caught.message)
        }
        server.shutdown()
    }
}