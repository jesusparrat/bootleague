package es.bootleague.tv.gateway

import java.net.URI

object GatewayUrl {
    private val IPV4_LITERAL = Regex("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$")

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
        parseIpv4Octets(h)?.let { return isPrivateOrLoopbackIpv4(it) }
        if (isPrivateOrLoopbackIpv6(h)) return true
        return false
    }

    private fun parseIpv4Octets(host: String): List<Int>? {
        val match = IPV4_LITERAL.matchEntire(host) ?: return null
        val octets = match.groupValues.drop(1).map { part ->
            val value = part.toIntOrNull() ?: return null
            if (value !in 0..255) return null
            value
        }
        return octets
    }

    private fun isPrivateOrLoopbackIpv4(octets: List<Int>): Boolean {
        val a = octets[0]
        val b = octets[1]
        if (a == 127) return true
        if (a == 10) return true
        if (a == 172 && b in 16..31) return true
        if (a == 192 && b == 168) return true
        if (a == 100 && b in 64..127) return true
        return false
    }

    private fun isPrivateOrLoopbackIpv6(host: String): Boolean {
        val stripped = host.trim().removePrefix("[").removeSuffix("]").lowercase()
        if (stripped == "::1") return true
        val firstHextet = stripped.split(":").firstOrNull { it.isNotEmpty() } ?: return false
        val value = firstHextet.toIntOrNull(16) ?: return false
        if (value in 0xFC00..0xFDFF) return true
        if (value in 0xFE80..0xFEBF) return true
        return false
    }
}