package es.bootleague.tv.playback

import es.bootleague.tv.domain.SessionResponse
import es.bootleague.tv.domain.SessionStatResponse
import es.bootleague.tv.gateway.GatewayClient

/**
 * Contrato estrecho de red que usa [PlaybackController] para abrir sesiones,
 * consultar telemetria, liberar espectadores y reportar salud de fuentes.
 */
interface PlaybackGateway {
    fun authorizationHeader(): String
    fun resolveManifestUrl(manifestPath: String): String
    suspend fun openSession(aceId: String): SessionResponse
    suspend fun sessionStat(sessionId: String): SessionStatResponse
    suspend fun releaseViewer(sessionId: String, playbackId: String)
    suspend fun reportSourceHealth(sourceId: String, ok: Boolean)
}

data class GatewayClientPlaybackAdapter(
    private val client: GatewayClient,
) : PlaybackGateway {
    override fun authorizationHeader(): String = client.authorizationHeader()

    override fun resolveManifestUrl(manifestPath: String): String =
        client.resolveManifestUrl(manifestPath)

    override suspend fun openSession(aceId: String): SessionResponse =
        client.openSession(aceId)

    override suspend fun sessionStat(sessionId: String): SessionStatResponse =
        client.sessionStat(sessionId)

    override suspend fun releaseViewer(sessionId: String, playbackId: String) {
        client.releaseViewer(sessionId, playbackId)
    }

    override suspend fun reportSourceHealth(sourceId: String, ok: Boolean) {
        client.reportSourceHealth(sourceId, ok)
    }
}

fun GatewayClient.asPlaybackGateway(): PlaybackGateway = GatewayClientPlaybackAdapter(this)
