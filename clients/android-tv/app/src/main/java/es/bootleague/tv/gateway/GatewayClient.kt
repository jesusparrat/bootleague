package es.bootleague.tv.gateway

import android.os.Build
import es.bootleague.tv.domain.ApiErrorBody
import es.bootleague.tv.domain.Catalog
import es.bootleague.tv.domain.DeviceFlowPollRequest
import es.bootleague.tv.domain.DeviceFlowPollResponse
import es.bootleague.tv.domain.DeviceFlowStartRequest
import es.bootleague.tv.domain.DeviceFlowStartResponse
import es.bootleague.tv.domain.EventsResponse
import es.bootleague.tv.domain.OpenSessionRequest
import es.bootleague.tv.domain.PairingRedeemRequest
import es.bootleague.tv.domain.PairingRedeemResponse
import es.bootleague.tv.domain.SessionResponse
import es.bootleague.tv.domain.SessionStatResponse
import kotlinx.serialization.json.Json
import okhttp3.Cache
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.File
import java.io.IOException
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine

sealed class LogoFetchResult {
    data class Ok(val bytes: ByteArray) : LogoFetchResult()
    data object TransientFailure : LogoFetchResult()
    data object PermanentFailure : LogoFetchResult()
}

sealed class DeviceFlowPollOutcome {
    data class Pending(val expiresAt: String?, val intervalSec: Int) : DeviceFlowPollOutcome()
    data class Approved(val token: String, val deviceName: String?) : DeviceFlowPollOutcome()
    data class SlowDown(val retryAfterSec: Int) : DeviceFlowPollOutcome()
    data class Expired(val message: String) : DeviceFlowPollOutcome()
    data class Failed(val message: String, val statusCode: Int = 0) : DeviceFlowPollOutcome()
}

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
        val request = authorizedRequest("/v1/sessions")
            .post(payload.toRequestBody(JSON))
            .build()
        return executeCancellableParsed(
            request = request,
            parse = { text -> decode(text, SessionResponse.serializer()) },
            onCancelledSuccess = { session ->
                releaseViewerFireAndForget(session.sessionId, session.playbackId)
            },
        )
    }

    suspend fun sessionStat(sessionId: String): SessionStatResponse =
        get("/v1/sessions/$sessionId/stat", SessionStatResponse.serializer())

    suspend fun releaseViewer(sessionId: String, playbackId: String) {
        delete("/v1/sessions/$sessionId/viewers/$playbackId")
    }

    fun releaseViewerFireAndForget(sessionId: String, playbackId: String) {
        val request = authorizedRequest("/v1/sessions/$sessionId/viewers/$playbackId")
            .delete()
            .build()
        http.newCall(request).enqueue(
            object : Callback {
                override fun onFailure(call: Call, e: IOException) = Unit
                override fun onResponse(call: Call, response: Response) {
                    response.close()
                }
            },
        )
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

    suspend fun redeemPairingCode(code: String, deviceName: String = defaultDeviceName()): String {
        val trimmed = code.trim()
        if (!PAIRING_CODE_PATTERN.matches(trimmed)) {
            throw GatewayException("El código tiene que tener exactamente 6 dígitos.")
        }
        val cleanName = deviceName.trim().ifBlank { "Android TV" }
        val payload = json.encodeToString(
            PairingRedeemRequest.serializer(),
            PairingRedeemRequest(code = trimmed, name = cleanName),
        )
        val request = Request.Builder()
            .url(GatewayUrl.resolve(baseUrl, "/v1/pairing/redeem"))
            .post(payload.toRequestBody(JSON))
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .build()
        val text = executeCancellable(request)
        return decode(text, PairingRedeemResponse.serializer()).token
    }

    suspend fun startDeviceFlow(deviceName: String = defaultDeviceName()): DeviceFlowStartResponse {
        val cleanName = deviceName.trim().ifBlank { "Android TV" }
        val payload = json.encodeToString(
            DeviceFlowStartRequest.serializer(),
            DeviceFlowStartRequest(deviceName = cleanName),
        )
        val request = Request.Builder()
            .url(GatewayUrl.resolve(baseUrl, "/v1/device-flow/start"))
            .post(payload.toRequestBody(JSON))
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .build()
        val text = executeCancellable(request)
        return decode(text, DeviceFlowStartResponse.serializer())
    }

    suspend fun pollDeviceFlow(pollSecret: String): DeviceFlowPollOutcome {
        val payload = json.encodeToString(
            DeviceFlowPollRequest.serializer(),
            DeviceFlowPollRequest(pollSecret = pollSecret.trim()),
        )
        val request = Request.Builder()
            .url(GatewayUrl.resolve(baseUrl, "/v1/device-flow/poll"))
            .post(payload.toRequestBody(JSON))
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .build()
        return executeCancellableDeviceFlowPoll(request)
    }

    private suspend fun executeCancellableDeviceFlowPoll(request: Request): DeviceFlowPollOutcome =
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
                            if (it.isSuccessful) {
                                val parsed = try {
                                    decode(text, DeviceFlowPollResponse.serializer())
                                } catch (error: Exception) {
                                    if (!continuation.isCancelled) {
                                        continuation.resume(
                                            DeviceFlowPollOutcome.Failed(
                                                error.message ?: "Respuesta inesperada del servidor.",
                                                it.code,
                                            ),
                                        )
                                    }
                                    return
                                }
                                val outcome = when (parsed.status) {
                                    "approved" -> {
                                        val token = parsed.token?.trim().orEmpty()
                                        if (token.isEmpty()) {
                                            DeviceFlowPollOutcome.Failed("Falta el token de acceso.", it.code)
                                        } else {
                                            DeviceFlowPollOutcome.Approved(token, parsed.deviceName)
                                        }
                                    }
                                    else -> DeviceFlowPollOutcome.Pending(
                                        expiresAt = parsed.expiresAt,
                                        intervalSec = (parsed.intervalSec ?: 5).coerceAtLeast(3),
                                    )
                                }
                                if (!continuation.isCancelled) continuation.resume(outcome)
                                return
                            }

                            val errBody = runCatching {
                                json.decodeFromString(ApiErrorBody.serializer(), text)
                            }.getOrNull()
                            val msg = errBody?.error ?: "No se ha podido comprobar el estado."
                            val retryAfterSec = it.header("Retry-After")?.trim()?.toIntOrNull()?.coerceAtLeast(3) ?: 5
                            val outcome = when {
                                it.code == 410 || errBody?.code == "device_flow_expired" ->
                                    DeviceFlowPollOutcome.Expired(msg)
                                it.code == 429 && errBody?.code == "slow_down" ->
                                    DeviceFlowPollOutcome.SlowDown(retryAfterSec)
                                it.code == 429 ->
                                    DeviceFlowPollOutcome.SlowDown(retryAfterSec)
                                else -> DeviceFlowPollOutcome.Failed(msg, it.code)
                            }
                            if (!continuation.isCancelled) continuation.resume(outcome)
                        }
                    }
                },
            )
        }

    fun resolveManifestUrl(manifestPath: String): String = GatewayUrl.resolve(baseUrl, manifestPath)

    fun logoProxyUrl(logoUrl: String): String {
        val encoded = URLEncoder.encode(logoUrl.trim(), StandardCharsets.UTF_8.name())
            .replace("+", "%20")
        return GatewayUrl.resolve(baseUrl, "/v1/logo?url=$encoded")
    }

    suspend fun fetchLogo(logoUrl: String): LogoFetchResult {
        val trimmed = logoUrl.trim()
        if (trimmed.isEmpty()) return LogoFetchResult.PermanentFailure
        val request = Request.Builder()
            .url(logoProxyUrl(trimmed))
            .header("Authorization", authorizationHeader())
            .header("Accept", "image/*")
            .get()
            .build()
        return executeCancellableLogo(request)
    }

    suspend fun fetchLogoBytes(logoUrl: String): ByteArray? {
        return when (val result = fetchLogo(logoUrl)) {
            is LogoFetchResult.Ok -> result.bytes
            else -> null
        }
    }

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

    private suspend fun executeCancellable(
        request: Request,
    ): String = executeCancellableParsed(
        request = request,
        parse = { it },
    )

    private suspend fun <T> executeCancellableParsed(
        request: Request,
        parse: (String) -> T,
        onCancelledSuccess: ((T) -> Unit)? = null,
    ): T =
        suspendCancellableCoroutine { continuation ->
            val call = http.newCall(request)
            val cleanupInvoked = AtomicBoolean(false)
            fun invokeCleanupOnce(value: T) {
                if (onCancelledSuccess != null && cleanupInvoked.compareAndSet(false, true)) {
                    onCancelledSuccess(value)
                }
            }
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
                            val parsed = try {
                                parse(text)
                            } catch (error: Exception) {
                                if (!continuation.isCancelled) {
                                    continuation.resumeWithException(error)
                                }
                                return
                            }
                            if (continuation.isCancelled) {
                                invokeCleanupOnce(parsed)
                                return
                            }
                            continuation.resume(parsed) { _, _, _ ->
                                invokeCleanupOnce(parsed)
                            }
                        }
                    }
                },
            )
        }

    private suspend fun executeCancellableLogo(request: Request): LogoFetchResult =
        suspendCancellableCoroutine { continuation ->
            val call = http.newCall(request)
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(
                object : Callback {
                    override fun onFailure(call: Call, e: IOException) {
                        if (continuation.isCancelled) return
                        continuation.resume(LogoFetchResult.TransientFailure)
                    }

                    override fun onResponse(call: Call, response: Response) {
                        response.use {
                            if (!it.isSuccessful) {
                                val failure = if (it.code == 429 || it.code >= 500) {
                                    LogoFetchResult.TransientFailure
                                } else {
                                    LogoFetchResult.PermanentFailure
                                }
                                if (!continuation.isCancelled) continuation.resume(failure)
                                return
                            }
                            val body = it.body
                            if (body == null) {
                                if (!continuation.isCancelled) continuation.resume(LogoFetchResult.PermanentFailure)
                                return
                            }
                            val contentLength = body.contentLength()
                            if (contentLength > MAX_LOGO_BYTES) {
                                if (!continuation.isCancelled) continuation.resume(LogoFetchResult.PermanentFailure)
                                return
                            }
                            val bytes = try {
                                body.byteStream().use { input ->
                                    val buffer = java.io.ByteArrayOutputStream()
                                    val chunk = ByteArray(8192)
                                    var total = 0
                                    while (true) {
                                        val read = input.read(chunk)
                                        if (read == -1) break
                                        total += read
                                        if (total > MAX_LOGO_BYTES) {
                                            if (!continuation.isCancelled) {
                                                continuation.resume(LogoFetchResult.PermanentFailure)
                                            }
                                            return
                                        }
                                        buffer.write(chunk, 0, read)
                                    }
                                    buffer.toByteArray()
                                }
                            } catch (_: IOException) {
                                if (!continuation.isCancelled) {
                                    continuation.resume(LogoFetchResult.TransientFailure)
                                }
                                return
                            }
                            if (!continuation.isCancelled) {
                                if (bytes.isNotEmpty()) {
                                    continuation.resume(LogoFetchResult.Ok(bytes))
                                } else {
                                    continuation.resume(LogoFetchResult.PermanentFailure)
                                }
                            }
                        }
                    }
                },
            )
        }

    private fun <T> decode(text: String, serializer: kotlinx.serialization.KSerializer<T>): T {
        if (text.isBlank()) throw GatewayException("Respuesta vacía del servidor.")
        return try {
            json.decodeFromString(serializer, text)
        } catch (_: Exception) {
            throw GatewayException("Respuesta inesperada del servidor.")
        }
    }

    companion object {
        private const val MAX_LOGO_BYTES = 2 * 1024 * 1024
        private const val HTTP_CACHE_SIZE_BYTES = 10L * 1024L * 1024L
        private val JSON = "application/json; charset=utf-8".toMediaType()
        private val PAIRING_CODE_PATTERN = Regex("^\\d{6}$")

        fun defaultDeviceName(): String {
            val manufacturer = runCatching { Build.MANUFACTURER?.trim().orEmpty() }.getOrDefault("")
            val model = runCatching { Build.MODEL?.trim().orEmpty() }.getOrDefault("")
            return "$manufacturer $model".trim().ifBlank { "Android TV" }
        }

        fun defaultHttp(cacheDir: File? = null): OkHttpClient {
            val builder = OkHttpClient.Builder()
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(30, TimeUnit.SECONDS)
                .writeTimeout(30, TimeUnit.SECONDS)
            if (cacheDir != null) {
                builder.cache(Cache(File(cacheDir, "http_cache"), HTTP_CACHE_SIZE_BYTES))
            }
            return builder.build()
        }

        fun validateToken(token: String) {
            if (token.trim().isEmpty()) throw GatewayException("Falta la clave de acceso.")
        }
    }
}