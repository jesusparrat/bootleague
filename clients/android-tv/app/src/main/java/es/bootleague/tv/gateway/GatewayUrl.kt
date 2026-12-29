package es.bootleague.tv.gateway

import java.net.URI
import java.util.Locale

data class ServerOrigin(
    val scheme: String,
    val host: String,
    val port: Int,
)

object GatewayUrl {
    private val IPV4_LITERAL = Regex("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$")

    fun normalize(raw: String): String {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) throw GatewayException("La dirección del servidor está vacía.")
        if (trimmed.any { it.code < 0x20 || it.code == 0x7F }) {
            throw GatewayException("La dirección del servidor contiene caracteres no válidos.")
        }
        val withScheme = if (trimmed.contains("://")) {
            trimmed
        } else {
            val probeHost = runCatching { URI("http://$trimmed").host?.trim() }.getOrNull()
            val defaultScheme = if (probeHost != null && isLocalOrPrivateHost(probeHost)) {
                "http"
            } else {
                "https"
            }
            "$defaultScheme://$trimmed"
        }
        val uri = try {
            URI(withScheme)
        } catch (_: Exception) {
            throw GatewayException("La dirección del servidor no es válida.")
        }
        val scheme = uri.scheme?.lowercase(Locale.ROOT)
        if (scheme != "http" && scheme != "https") {
            throw GatewayException("La dirección del servidor tiene que usar http o https.")
        }
        if (uri.rawUserInfo != null) {
            throw GatewayException("La dirección del servidor no puede incluir credenciales.")
        }
        if (uri.rawQuery != null || uri.rawFragment != null) {
            throw GatewayException("La dirección del servidor no puede incluir parámetros ni fragmentos.")
        }
        val host = uri.host?.trim()?.lowercase(Locale.ROOT)
        if (host.isNullOrBlank()) throw GatewayException("La dirección del servidor no tiene host.")
        if (uri.port != -1 && uri.port !in 1..65535) {
            throw GatewayException("El puerto del servidor no es válido.")
        }
        if (scheme == "http" && !isCleartextAllowedHost(host)) {
            throw GatewayException(
                "HTTP solo en red local o Tailscale. Usa https para hosts públicos.",
            )
        }
        val defaultPort = defaultPortFor(scheme)
        val portPart = if (uri.port > 0 && uri.port != defaultPort) ":${uri.port}" else ""
        val path = uri.rawPath?.trimEnd('/') ?: ""
        return "$scheme://$host$portPart$path"
    }

    fun originOf(raw: String): ServerOrigin? {
        val normalized = runCatching { normalize(raw) }.getOrNull() ?: return null
        val uri = runCatching { URI(normalized) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return null
        val host = uri.host?.trim()?.lowercase(Locale.ROOT) ?: return null
        if (host.isBlank()) return null
        val port = if (uri.port > 0) uri.port else defaultPortFor(scheme)
        return ServerOrigin(scheme = scheme, host = host, port = port)
    }

    fun sameOrigin(first: String, second: String): Boolean {
        val left = originOf(first) ?: return false
        val right = originOf(second) ?: return false
        return left == right
    }

    fun resolve(base: String, path: String): String {
        val normalizedBase = normalize(base)
        val trimmedPath = path.trim()
        if (trimmedPath.startsWith("http://", ignoreCase = true) ||
            trimmedPath.startsWith("https://", ignoreCase = true)
        ) {
            val targetUri = try {
                URI(trimmedPath)
            } catch (_: Exception) {
                throw GatewayException("La ruta del servidor no es válida.")
            }
            if (targetUri.rawUserInfo != null) {
                throw GatewayException("La ruta del servidor no puede incluir credenciales.")
            }
            val targetScheme = targetUri.scheme?.lowercase(Locale.ROOT)
            val targetHost = targetUri.host?.trim()?.lowercase(Locale.ROOT)
            if ((targetScheme != "http" && targetScheme != "https") || targetHost.isNullOrBlank()) {
                throw GatewayException("La ruta del servidor no es válida.")
            }
            val targetPort = if (targetUri.port > 0) targetUri.port else defaultPortFor(targetScheme)
            val targetOrigin = ServerOrigin(targetScheme, targetHost, targetPort)
            val baseOrigin = originOf(normalizedBase)
            if (baseOrigin == null || targetOrigin != baseOrigin) {
                throw GatewayException("La ruta apunta a un servidor distinto al configurado.")
            }
            return trimmedPath
        }
        if (trimmedPath.startsWith("//") || trimmedPath.contains("://")) {
            throw GatewayException("La ruta del servidor no es válida.")
        }
        val relative = if (trimmedPath.startsWith("/")) trimmedPath else "/$trimmedPath"
        return normalizedBase.trimEnd('/') + relative
    }

    private fun defaultPortFor(scheme: String): Int = if (scheme == "https") 443 else 80

    internal fun isCleartextAllowedHost(host: String): Boolean {
        val h = host.trim().lowercase().trimEnd('.')
        if (h.endsWith(".ts.net")) return true
        return isLocalOrPrivateHost(h)
    }

    private fun isLocalOrPrivateHost(host: String): Boolean {
        val h = host.trim().lowercase().trimEnd('.')
        if (h == "localhost") return true
        if (h.endsWith(".local")) return true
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
        val stripped = host.trim()
            .removePrefix("[")
            .removeSuffix("]")
            .substringBefore("%")
            .lowercase()
        if (!stripped.contains(":")) return false
        if (stripped == "::1" || stripped == "0:0:0:0:0:0:0:1") return true
        // Cualquier dirección que empieza por "::" (salvo ::1) tiene primer hexteto 0x0000,
        // nunca pertenece a ULA (fc00::/7) ni link-local (fe80::/10).
        if (stripped.startsWith(":")) return false
        val firstHextet = stripped.substringBefore(":")
        if (firstHextet.length !in 1..4) return false
        val value = firstHextet.toIntOrNull(16) ?: return false
        if (value in 0xFC00..0xFDFF) return true
        if (value in 0xFE80..0xFEBF) return true
        return false
    }
}