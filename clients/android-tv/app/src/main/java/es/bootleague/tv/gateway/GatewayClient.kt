package es.bootleague.tv.gateway

import es.bootleague.tv.domain.ApiErrorBody
import es.bootleague.tv.domain.Catalog
import es.bootleague.tv.domain.EventsResponse
import es.bootleague.tv.domain.OpenSessionRequest
import es.bootleague.tv.domain.PairingRedeemRequest
import es.bootleague.tv.domain.PairingRedeemResponse
import es.bootleague.tv.domain.SessionResponse
import es.bootleague.tv.domain.SessionStatResponse
import kotlinx.serialization.json.Json
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine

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

    suspend fun getCatalog(): Catalog = get("/v1/catalog", Catalog.serializer())

    suspend fun getEvents(): List<es.bootleague.tv.domain.AgendaEvent> {
        val body = get("/v1/events", EventsResponse.serializer())
        return body.events
    }

    suspend fun openSession(aceId: String): SessionResponse {
        val payload = json.encodeToString(OpenSessionRequest.serializer(), OpenSessionRequest(aceId))
        return post("/v1/sessions", payload, SessionResponse.serializer())
    }

    suspend fun sessionStat(sessionId: String): SessionStatResponse =
        get("/v1/sessions/$sessionId/stat", SessionStatResponse.serializer())

    suspend fun releaseViewer(sessionId: String, playbackId: String) {
        delete("/v1/sessions/$sessionId/viewers/$playbackId")
    }

    suspend fun reportSourceHealth(sourceId: String, ok: Boolean) {
        val payload = """{"ok":$ok}"""
        try {
            postRaw("/v1/sources/$sourceId/health", payload)
        } catch (error: GatewayException) {
            if (error.statusCode == 404 || error.statusCode == 405) return
            throw error
        }
    }

    suspend fun redeemPairingCode(code: String): String {
        val trimmed = code.trim()
        if (!PAIRING_CODE_PATTERN.matches(trimmed)) {
            throw GatewayException("El código tiene que tener exactamente 6 dígitos.")
        }
        val payload = json.encodeToString(PairingRedeemRequest.serializer(), PairingRedeemRequest(trimmed))
        val request = Request.Builder()
            .url(GatewayUrl.resolve(baseUrl, "/v1/pairing/redeem"))
            .post(payload.toRequestBody(JSON))
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .build()
        val text = executeCancellable(request)
        return decode(text, PairingRedeemResponse.serializer()).token
    }

    fun resolveManifestUrl(manifestPath: String): String = GatewayUrl.resolve(baseUrl, manifestPath)

    private suspend inline fun <reified T> get(
        path: String,
        serializer: kotlinx.serialization.KSerializer<T>,
    ): T {
        val request = authorizedRequest(path).get().build()
        return decode(executeCancellable(request), serializer)
    }

    private suspend inline fun <reified T> post(
        path: String,
        body: String,
        serializer: kotlinx.serialization.KSerializer<T>,
    ): T {
        val request = authorizedRequest(path)
            .post(body.toRequestBody(JSON))
            .build()
        return decode(executeCancellable(request), serializer)
    }

    private suspend fun postRaw(path: String, body: String) {
        val request = authorizedRequest(path)
            .post(body.toRequestBody(JSON))
            .build()
        executeCancellable(request)
    }

    private suspend fun delete(path: String) {
        val request = authorizedRequest(path).delete().build()
        executeCancellable(request)
    }

    private fun authorizedRequest(path: String): Request.Builder {
        val url = GatewayUrl.resolve(baseUrl, path)
        return Request.Builder()
            .url(url)
            .header("Authorization", authorizationHeader())
            .header("Accept", "application/json")
    }

    private suspend fun executeCancellable(request: Request): String =
        suspendCancellableCoroutine { continuation ->
            val call = http.newCall(request)
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(
                object : Callback {
                    override fun onFailure(call: Call, e: IOException) {
                        if (continuation.isCancelled) return
                        continuation.resumeWithException(e)
                    }

                    override fun onResponse(call: Call, response: Response) {
                        response.use {
                            val text = it.body?.string().orEmpty()
                            if (!it.isSuccessful) {
                                val message = try {
                                    json.decodeFromString(ApiErrorBody.serializer(), text).error
                                } catch (_: Exception) {
                                    null
                                } ?: "La petición ha fallado."
                                if (continuation.isCancelled) return
                                continuation.resumeWithException(GatewayException(message, it.code))
                                return
                            }
                            if (continuation.isCancelled) return
                            continuation.resume(text)
                        }
                    }
                },
            )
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
        private val PAIRING_CODE_PATTERN = Regex("^\\d{6}$")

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