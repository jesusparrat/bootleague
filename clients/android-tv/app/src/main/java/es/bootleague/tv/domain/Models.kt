package es.bootleague.tv.domain

import es.bootleague.tv.gateway.GatewayUrl
import kotlinx.serialization.Serializable
import java.net.URI
import java.util.Locale

@Serializable
data class Catalog(
    val version: Int = 1,
    val channels: List<Channel> = emptyList(),
    val sources: List<Source> = emptyList(),
    val events: List<AgendaEvent> = emptyList(),
)

@Serializable
data class Channel(
    val id: String,
    val name: String,
    val aliases: List<String> = emptyList(),
    val group: String,
    val broadcaster: String? = null,
    val sports: List<String> = emptyList(),
    val logoUrl: String? = null,
    val order: Long? = null,
    val section: String? = null,
)

@Serializable
data class SourceHealth(
    val checks: Int = 0,
    val ok: Int = 0,
    val lastOkAt: String? = null,
)

@Serializable
data class Source(
    val id: String,
    val channelId: String,
    val acestreamId: String? = null,
    val kind: String? = null,
    val hlsUrl: String? = null,
    val url: String? = null,
    val quality: String? = null,
    val label: String? = null,
    val priority: Int = 0,
    val health: SourceHealth = SourceHealth(),
) {
    fun directHlsUrl(): String? {
        if (kind != "hls") return null
        val candidate = hlsUrl?.trim()?.takeIf { it.isNotEmpty() }
            ?: url?.trim()?.takeIf { it.isNotEmpty() }
            ?: return null
        return sanitizeDirectHlsUrl(candidate)
    }

    fun isDirectHls(): Boolean = directHlsUrl() != null

    fun isPlayable(): Boolean = isDirectHls() || !acestreamId.isNullOrBlank()

    companion object {
        internal fun sanitizeDirectHlsUrl(raw: String): String? {
            val trimmed = raw.trim()
            if (trimmed.isEmpty()) return null
            if (trimmed.any { it.code < 0x20 || it.code == 0x7F || it.isISOControl() }) {
                return null
            }
            val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
            val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return null
            if (scheme != "https" && scheme != "http") return null
            if (uri.rawUserInfo != null) return null
            val host = uri.host?.trim()?.lowercase(Locale.ROOT)
            if (host.isNullOrBlank()) return null
            if (uri.port != -1 && uri.port !in 1..65535) return null
            if (scheme == "http" && !GatewayUrl.isCleartextAllowedHost(host)) return null
            return trimmed
        }
    }
}

@Serializable
data class AgendaEvent(
    val id: String,
    val sport: String,
    val competition: String,
    val title: String,
    val home: String? = null,
    val away: String? = null,
    val startsAt: String,
    val timeKnown: Boolean,
    val durationEstMin: Int? = null,
    val broadcasters: List<String> = emptyList(),
    val source: String = "",
    val confidence: String,
)

@Serializable
data class SessionResponse(
    val sessionId: String,
    val playbackId: String,
    val manifestUrl: String,
)

@Serializable
data class SessionTelemetry(
    val status: String? = null,
    val peers: Int? = null,
    val progress: Double? = null,
    val speedDown: Double? = null,
)

@Serializable
data class SessionStatResponse(
    val available: Boolean,
    val stat: SessionTelemetry? = null,
)

@Serializable
data class EventsResponse(
    val events: List<AgendaEvent> = emptyList(),
)

@Serializable
data class ApiErrorBody(
    val error: String? = null,
    val code: String? = null,
)

@Serializable
data class OpenSessionRequest(
    val aceId: String,
)

@Serializable
data class PairingRedeemRequest(
    val code: String,
    val name: String? = null,
)

@Serializable
data class PairingRedeemResponse(
    val token: String,
)

@Serializable
data class DeviceFlowStartRequest(
    val deviceName: String? = null,
)

@Serializable
data class DeviceFlowStartResponse(
    val userCode: String,
    val pollSecret: String,
    val expiresAt: String,
    val expiresInSec: Int = 600,
    val intervalSec: Int = 5,
)

@Serializable
data class DeviceFlowPollRequest(
    val pollSecret: String,
)

@Serializable
data class DeviceFlowPollResponse(
    val status: String,
    val expiresAt: String? = null,
    val intervalSec: Int? = null,
    val token: String? = null,
    val deviceId: String? = null,
    val deviceName: String? = null,
    val role: String? = null,
    val accountId: String? = null,
)
