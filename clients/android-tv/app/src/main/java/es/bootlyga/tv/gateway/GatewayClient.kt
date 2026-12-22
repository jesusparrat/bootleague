package es.bootlyga.tv.gateway

import es.bootlyga.tv.domain.ApiErrorBody
import es.bootlyga.tv.domain.OpenSessionRequest
import es.bootlyga.tv.domain.Catalog
import es.bootlyga.tv.domain.EventsResponse
import es.bootlyga.tv.domain.SessionResponse
import es.bootlyga.tv.domain.SessionStatResponse
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit

class GatewayClient(
    baseUrl: String,
    private val token: String,
    private val http: OkHttpClient = defaultHttp(),
) {
    val baseUrl: String = GatewayUrl.normalize(baseUrl)

    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
    }

    fun authorizationHeader(): String = "Bearer ${token.trim()}"

    fun getCatalog(): Catalog = get("/v1/catalog", Catalog.serializer())

    fun getEvents(): List<es.bootlyga.tv.domain.AgendaEvent> {
        val body = get("/v1/events", EventsResponse.serializer())
        return body.events
    }

    fun openSession(aceId: String): SessionResponse {
        val payload = json.encodeToString(OpenSessionRequest.serializer(), OpenSessionRequest(aceId))
        return post("/v1/sessions", payload, SessionResponse.serializer())
    }

    fun sessionStat(sessionId: String): SessionStatResponse =
        get("/v1/sessions/$sessionId/stat", SessionStatResponse.serializer())

    fun releaseViewer(sessionId: String, playbackId: String) {
        delete("/v1/sessions/$sessionId/viewers/$playbackId")
    }

    fun reportSourceHealth(sourceId: String, ok: Boolean) {
        val payload = """{"ok":$ok}"""
        try {
            postRaw("/v1/sources/$sourceId/health", payload)
        } catch (error: GatewayException) {
            if (error.statusCode == 404 || error.statusCode == 405) return
            throw error
        }
    }

    fun resolveManifestUrl(manifestPath: String): String = GatewayUrl.resolve(baseUrl, manifestPath)

    private inline fun <reified T> get(path: String, serializer: kotlinx.serialization.KSerializer<T>): T {
        val request = authorizedRequest(path).get().build()
        return decode(execute(request), serializer)
    }

    private inline fun <reified T> post(path: String, body: String, serializer: kotlinx.serialization.KSerializer<T>): T {
        val request = authorizedRequest(path)
            .post(body.toRequestBody(JSON))
            .build()
        return decode(execute(request), serializer)
    }

    private fun postRaw(path: String, body: String) {
        val request = authorizedRequest(path)
            .post(body.toRequestBody(JSON))
            .build()
        execute(request)
    }

    private fun delete(path: String) {
        val request = authorizedRequest(path).delete().build()
        execute(request)
    }

    private fun authorizedRequest(path: String): Request.Builder {
        val url = GatewayUrl.resolve(baseUrl, path)
        return Request.Builder()
            .url(url)
            .header("Authorization", authorizationHeader())
            .header("Accept", "application/json")
    }

    private fun execute(request: Request): String {
        http.newCall(request).execute().use { response ->
            val text = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                val message = try {
                    json.decodeFromString(ApiErrorBody.serializer(), text).error
                } catch (_: Exception) {
                    null
                } ?: "La petición ha fallado."
                throw GatewayException(message, response.code)
            }
            return text
        }
    }

    private fun <T> decode(text: String, serializer: kotlinx.serialization.KSerializer<T>): T {
        if (text.isBlank()) throw GatewayException("Respuesta vacía del gateway.")
        return try {
            json.decodeFromString(serializer, text)
        } catch (error: Exception) {
            throw GatewayException("JSON del gateway no válido: ${error.message ?: "error"}")
        }
    }

    companion object {
        private val JSON = "application/json; charset=utf-8".toMediaType()

        fun defaultHttp(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .build()

        fun validateToken(token: String) {
            if (token.trim().isEmpty()) throw GatewayException("Falta el token Bearer.")
        }
    }
}