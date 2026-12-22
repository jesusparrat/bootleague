package es.bootlyga.tv.gateway

import java.net.InetAddress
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
        val host = uri.host?.trim()
        if (host.isNullOrBlank()) throw GatewayException("La URL del gateway no tiene host.")
        if (scheme == "http" && !isCleartextAllowedHost(host)) {
            throw GatewayException(
                "HTTP solo en red local o Tailscale. Usa https para hosts públicos.",
            )
        }
        val portPart = if (uri.port > 0) ":${uri.port}" else ""
        val path = uri.rawPath?.trimEnd('/') ?: ""
        return "${scheme}://$host$portPart$path"
    }

    fun resolve(base: String, path: String): String {
        val normalizedBase = normalize(base)
        if (path.startsWith("http://") || path.startsWith("https://")) return path
        val relative = if (path.startsWith("/")) path else "/$path"
        return normalizedBase.trimEnd('/') + relative
    }

    internal fun isCleartextAllowedHost(host: String): Boolean {
        val h = host.trim().lowercase().trimEnd('.')
        if (h == "localhost") return true
        if (h.endsWith(".local")) return true
        if (h.endsWith(".ts.net")) return true
        val numeric = host.trim().removePrefix("[").removeSuffix("]")
        val address = runCatching { InetAddress.getByName(numeric) }.getOrNull() ?: return false
        if (!address.isLoopbackAddress && !address.isSiteLocalAddress) {
            val bytes = address.address
            if (bytes.size == 4) {
                val b0 = bytes[0].toInt() and 0xff
                val b1 = bytes[1].toInt() and 0xff
                if (b0 == 10) return true
                if (b0 == 172 && b1 in 16..31) return true
                if (b0 == 192 && b1 == 168) return true
                if (b0 == 100 && b1 in 64..127) return true
            }
            return false
        }
        return true
    }
}