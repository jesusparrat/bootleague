package es.bootleague.tv.update

import java.net.URI

object HttpsUrls {
    private const val HTTPS = "https"

    fun requireHttps(url: String, label: String = "URL"): String {
        val trimmed = url.trim()
        val scheme = try {
            URI(trimmed).scheme?.lowercase()
        } catch (_: Exception) {
            null
        }
        if (scheme != HTTPS) {
            throw UpdateException("$label tiene que usar https.")
        }
        return trimmed
    }

    fun isHttps(url: String): Boolean {
        return try {
            URI(url.trim()).scheme?.equals(HTTPS, ignoreCase = true) == true
        } catch (_: Exception) {
            false
        }
    }
}