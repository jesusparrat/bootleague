package es.bootleague.tv.domain

import kotlinx.serialization.Serializable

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
    val url: String? = null,
    val quality: String? = null,
    val label: String? = null,
    val priority: Int = 0,
    val health: SourceHealth = SourceHealth(),
) {
    fun isDirectHls(): Boolean = kind == "hls" && !url.isNullOrBlank()

    fun isPlayable(): Boolean = isDirectHls() || !acestreamId.isNullOrBlank()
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
