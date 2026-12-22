package es.bootlyga.tv.gateway

import java.net.URI

object GatewayUrl {
    fun normalize(raw: String): String {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) throw GatewayException("La URL del gateway está vacía.")
        val withScheme = if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
            trimmed
        } else {
            "http://$trimmed"
        }
        val uri = try {
            URI(withScheme)
        } catch (_: Exception) {
            throw GatewayException("La URL del gateway no es válida.")
        }
        val scheme = uri.scheme?.lowercase()
        if (scheme != "http" && scheme != "https") {
            throw GatewayException("La URL del gateway tiene que usar http o https.")
        }
        if (uri.host.isNullOrBlank()) throw GatewayException("La URL del gateway no tiene host.")
        val portPart = if (uri.port > 0) ":${uri.port}" else ""
        val path = uri.rawPath?.trimEnd('/') ?: ""
        return "${scheme}://${uri.host}$portPart$path"
    }

    fun resolve(base: String, path: String): String {
        val normalizedBase = normalize(base)
        if (path.startsWith("http://") || path.startsWith("https://")) return path
        val relative = if (path.startsWith("/")) path else "/$path"
        return normalizedBase.trimEnd('/') + relative
    }
}