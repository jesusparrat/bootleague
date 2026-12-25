package es.bootleague.tv.connection

import es.bootleague.tv.gateway.GatewayClient
import es.bootleague.tv.gateway.GatewayException
import es.bootleague.tv.gateway.GatewayUrl

data class ValidatedConnection(
    val gatewayUrl: String,
    val token: String,
)

object ConnectionInput {
    fun validate(gatewayUrl: String, token: String): Result<ValidatedConnection> {
        return runCatching {
            GatewayClient.validateToken(token)
            val normalized = GatewayUrl.normalize(gatewayUrl)
            ValidatedConnection(normalized, token.trim())
        }
    }

    /** Construye cliente o devuelve null si la URL guardada está corrupta (sin lanzar en el hilo principal). */
    fun buildClientIfValid(gatewayUrl: String, token: String): GatewayClient? {
        if (gatewayUrl.isBlank() || token.isBlank()) return null
        return runCatching {
            GatewayClient(gatewayUrl, token)
        }.getOrNull()
    }
}