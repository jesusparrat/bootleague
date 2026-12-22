package es.bootlyga.tv.connection

import es.bootlyga.tv.gateway.GatewayClient
import es.bootlyga.tv.gateway.GatewayException
import es.bootlyga.tv.gateway.GatewayUrl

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