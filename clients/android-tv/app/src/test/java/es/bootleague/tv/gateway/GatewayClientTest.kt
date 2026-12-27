package es.bootleague.tv.gateway

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class GatewayClientTest {
    @Test
    fun parseaCatalogoConBearer() = runBlocking {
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
    fun abreSesionYEliminaEspectador() = runBlocking {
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
    fun propagaErrorDelGateway() = runBlocking {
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

    @Test
    fun redeemPairingDevuelveToken() = runBlocking {
        val server = MockWebServer()
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"token":"token-desde-pairing"}"""),
        )
        server.start()
        val base = server.url("/").toString().trimEnd('/')
        val client = GatewayClient(base, "")
        val token = client.redeemPairingCode("123456")
        assertEquals("token-desde-pairing", token)
        val request = server.takeRequest()
        assertEquals("/v1/pairing/redeem", request.path)
        assertEquals("POST", request.method)
        assertEquals(null, request.getHeader("Authorization"))
        assertTrue(request.body.readUtf8().contains("123456"))
        server.shutdown()
    }

    @Test
    fun redeemPairingRechazaCodigoCorto() = runBlocking {
        val client = GatewayClient("http://127.0.0.1:8080", "")
        try {
            client.redeemPairingCode("12345")
            fail("Se esperaba GatewayException")
        } catch (caught: GatewayException) {
            assertTrue(caught.message!!.contains("6 dígitos"))
        }
    }

    @Test
    fun redeemPairingPropaga400() = runBlocking {
        val server = MockWebServer()
        server.enqueue(
            MockResponse()
                .setResponseCode(400)
                .setBody("""{"error":"invalid_code"}"""),
        )
        server.start()
        val client = GatewayClient(server.url("/").toString().trimEnd('/'), "")
        try {
            client.redeemPairingCode("000000")
            fail("Se esperaba GatewayException")
        } catch (caught: GatewayException) {
            assertEquals(400, caught.statusCode)
            assertEquals("invalid_code", caught.message)
        }
        server.shutdown()
    }

    @Test
    fun redeemPairingPropaga401() = runBlocking {
        val server = MockWebServer()
        server.enqueue(
            MockResponse()
                .setResponseCode(401)
                .setBody("""{"error":"pairing_invalid_or_expired"}"""),
        )
        server.start()
        val client = GatewayClient(server.url("/").toString().trimEnd('/'), "")
        try {
            client.redeemPairingCode("111111")
            fail("Se esperaba GatewayException")
        } catch (caught: GatewayException) {
            assertEquals(401, caught.statusCode)
            assertEquals("pairing_invalid_or_expired", caught.message)
        }
        server.shutdown()
    }

    @Test
    fun redeemPairingPropaga429() = runBlocking {
        val server = MockWebServer()
        server.enqueue(
            MockResponse()
                .setResponseCode(429)
                .setBody("""{"error":"too_many_attempts"}"""),
        )
        server.start()
        val client = GatewayClient(server.url("/").toString().trimEnd('/'), "")
        try {
            client.redeemPairingCode("222222")
            fail("Se esperaba GatewayException")
        } catch (caught: GatewayException) {
            assertEquals(429, caught.statusCode)
            assertEquals("too_many_attempts", caught.message)
        }
        server.shutdown()
    }

    @Test
    fun parseaCatalogoConFuenteHlsSinAcestreamId() = runBlocking {
        val server = MockWebServer()
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """
                    {
                      "version": 1,
                      "channels": [
                        {"id": "ch-tdt", "name": "La 1 TDT", "group": "TDT"}
                      ],
                      "sources": [
                        {
                          "id": "src-hls",
                          "channelId": "ch-tdt",
                          "kind": "hls",
                          "url": "https://stream.ejemplo.test/la1/index.m3u8",
                          "quality": "FHD"
                        },
                        {
                          "id": "src-empty",
                          "channelId": "ch-tdt",
                          "kind": "hls"
                        }
                      ],
                      "events": []
                    }
                    """.trimIndent(),
                ),
        )
        server.start()
        val client = GatewayClient(server.url("/").toString().trimEnd('/'), "secreto")
        val catalog = client.getCatalog()
        assertEquals(2, catalog.sources.size)
        val hls = catalog.sources.first { it.id == "src-hls" }
        val empty = catalog.sources.first { it.id == "src-empty" }
        assertEquals(null, hls.acestreamId)
        assertTrue(hls.isDirectHls())
        assertTrue(hls.isPlayable())
        assertEquals(false, empty.isPlayable())
        server.shutdown()
    }

    @Test
    fun redeemPairingEnviaNombreDeDispositivo() = runBlocking {
        val server = MockWebServer()
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"token":"tok-tv"}"""),
        )
        server.start()
        val client = GatewayClient(server.url("/").toString().trimEnd('/'), "")
        val token = client.redeemPairingCode("654321", deviceName = "Google Chromecast")
        assertEquals("tok-tv", token)
        val req = server.takeRequest()
        val body = req.body.readUtf8()
        assertTrue(body.contains("\"code\":\"654321\""))
        assertTrue(body.contains("\"name\":\"Google Chromecast\""))
        server.shutdown()
    }

    @Test
    fun releaseViewerFireAndForgetEnviaDeleteConBearer() {
        val server = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"ok":true}"""))
        server.start()
        try {
            val client = GatewayClient(server.url("/").toString().trimEnd('/'), "clave-tv")
            client.releaseViewerFireAndForget("sid-123", "pid-456")
            val req = server.takeRequest(5, java.util.concurrent.TimeUnit.SECONDS)
            assertNotNull(req)
            assertEquals("DELETE", req!!.method)
            assertEquals("/v1/sessions/sid-123/viewers/pid-456", req.path)
            assertEquals("Bearer clave-tv", req.getHeader("Authorization"))
        } finally {
            server.shutdown()
        }
    }
}