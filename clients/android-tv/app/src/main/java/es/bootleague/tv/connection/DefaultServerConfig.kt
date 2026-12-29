package es.bootleague.tv.connection

import es.bootleague.tv.gateway.GatewayUrl
import es.bootleague.tv.gateway.ServerOrigin
import java.util.Locale

data class ServerOption(
    val url: String,
    val isDefault: Boolean,
    val isCurrent: Boolean,
)

object DefaultServerConfig {
    /**
     * Valida y normaliza la URL de servidor por defecto inyectada en build.
     * Devuelve cadena vacía ante ausencia, formato inválido, credenciales embebidas
     * o HTTP en hosts remotos (solo permite HTTPS o loopback en HTTP).
     */
    fun sanitize(raw: String?): String {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty()) return ""
        val normalized = runCatching { GatewayUrl.normalize(trimmed) }.getOrNull() ?: return ""
        val origin = GatewayUrl.originOf(normalized) ?: return ""
        if (origin.scheme == "https") return normalized
        if (origin.scheme == "http" && isLoopbackHost(origin.host)) return normalized
        return ""
    }

    /**
     * Construye las opciones del selector de servidor (servidor por defecto marcado
     * + historial de URLs sin tokens, deduplicado por origen).
     */
    fun buildServerOptions(
        defaultServerUrl: String,
        history: List<String>,
        currentUrl: String,
    ): List<ServerOption> {
        val result = mutableListOf<ServerOption>()
        val seenOrigins = mutableSetOf<ServerOrigin>()
        val currentOrigin = GatewayUrl.originOf(currentUrl)

        val cleanDefault = sanitize(defaultServerUrl)
        if (cleanDefault.isNotEmpty()) {
            GatewayUrl.originOf(cleanDefault)?.let { origin ->
                if (seenOrigins.add(origin)) {
                    result += ServerOption(
                        url = cleanDefault,
                        isDefault = true,
                        isCurrent = currentOrigin == origin,
                    )
                }
            }
        }

        for (rawEntry in history) {
            val normalized = runCatching { GatewayUrl.normalize(rawEntry) }.getOrNull() ?: continue
            val origin = GatewayUrl.originOf(normalized) ?: continue
            if (seenOrigins.add(origin)) {
                result += ServerOption(
                    url = normalized,
                    isDefault = false,
                    isCurrent = currentOrigin == origin,
                )
            }
        }
        return result
    }

    private fun isLoopbackHost(host: String): Boolean {
        val stripped = host.trim().lowercase(Locale.ROOT).removePrefix("[").removeSuffix("]")
        return stripped == "localhost" || stripped == "127.0.0.1" || stripped == "::1"
    }
}
