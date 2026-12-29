package es.bootleague.tv.prefs

import android.content.Context
import es.bootleague.tv.gateway.GatewayUrl
import es.bootleague.tv.gateway.ServerOrigin

class ConnectionPreferences(context: Context) {
    private val prefs = context.getSharedPreferences(NAME, Context.MODE_PRIVATE)

    fun readGatewayUrl(): String = prefs.getString(KEY_URL, "").orEmpty()

    fun readToken(): String = prefs.getString(KEY_TOKEN, "").orEmpty()

    fun readServerHistory(): List<String> {
        val raw = prefs.getString(KEY_SERVER_HISTORY, "").orEmpty()
        if (raw.isBlank()) return emptyList()
        val seen = mutableSetOf<ServerOrigin>()
        val result = mutableListOf<String>()
        for (line in raw.lineSequence()) {
            val normalized = runCatching { GatewayUrl.normalize(line) }.getOrNull() ?: continue
            val origin = GatewayUrl.originOf(normalized) ?: continue
            if (seen.add(origin)) {
                result += normalized
                if (result.size >= MAX_SERVER_HISTORY) break
            }
        }
        return result
    }

    fun rememberServerUrl(gatewayUrl: String) {
        val normalized = runCatching { GatewayUrl.normalize(gatewayUrl) }.getOrNull() ?: return
        val newOrigin = GatewayUrl.originOf(normalized) ?: return
        val updated = buildList {
            add(normalized)
            for (existing in readServerHistory()) {
                val existingOrigin = GatewayUrl.originOf(existing) ?: continue
                if (existingOrigin != newOrigin) {
                    add(existing)
                    if (size >= MAX_SERVER_HISTORY) break
                }
            }
        }
        prefs.edit()
            .putString(KEY_SERVER_HISTORY, updated.joinToString("\n"))
            .apply()
    }

    fun save(gatewayUrl: String, token: String) {
        val cleanUrl = gatewayUrl.trim()
        val cleanToken = token.trim()
        prefs.edit()
            .putString(KEY_URL, cleanUrl)
            .putString(KEY_TOKEN, cleanToken)
            .apply()
        rememberServerUrl(cleanUrl)
    }

    fun clear() {
        prefs.edit()
            .remove(KEY_URL)
            .remove(KEY_TOKEN)
            .apply()
    }

    fun isConfigured(): Boolean = readGatewayUrl().isNotBlank() && readToken().isNotBlank()

    companion object {
        const val NAME = "bootleague_connection"
        const val MAX_SERVER_HISTORY = 5
        private const val KEY_URL = "gateway_url"
        private const val KEY_TOKEN = "bearer_token"
        private const val KEY_SERVER_HISTORY = "server_history"
    }
}