package es.bootleague.tv.prefs

import android.content.Context
import androidx.annotation.VisibleForTesting
import es.bootleague.tv.gateway.GatewayUrl
import es.bootleague.tv.gateway.ServerOrigin

class ConnectionPreferences(
    context: Context,
    private val cipher: SecretCipher = defaultCipherFactory(),
) {
    private val prefs = context.getSharedPreferences(NAME, Context.MODE_PRIVATE)

    fun readGatewayUrl(): String = prefs.getString(KEY_URL, "").orEmpty()

    @Synchronized
    fun readToken(): String? {
        val encrypted = prefs.getString(KEY_TOKEN_ENC, null)
        if (encrypted != null) {
            if (encrypted.isBlank()) {
                clearTokenKeys()
                return null
            }
            val decrypted = runCatching { cipher.decrypt(encrypted) }.getOrNull()?.trim()
            if (decrypted.isNullOrEmpty()) {
                // Fail-closed ante ciphertext corrupto o fallo/wipe de Keystore.
                clearTokenKeys()
                return null
            }
            if (prefs.contains(KEY_TOKEN_LEGACY)) {
                prefs.edit().remove(KEY_TOKEN_LEGACY).apply()
            }
            return decrypted
        }

        val legacy = prefs.getString(KEY_TOKEN_LEGACY, null) ?: return null
        val cleanLegacy = legacy.trim()
        if (cleanLegacy.isEmpty()) {
            clearTokenKeys()
            return null
        }
        // Migracion transparente desde texto plano legacy a Keystore AES-GCM sin cerrar sesion.
        val migrated = runCatching { cipher.encrypt(cleanLegacy) }.getOrNull()
        if (migrated.isNullOrBlank() || migrated == cleanLegacy) {
            // Fail-closed: nunca continuar ni persistir secretos en texto plano si falla Keystore.
            clearTokenKeys()
            return null
        }
        prefs.edit()
            .putString(KEY_TOKEN_ENC, migrated)
            .remove(KEY_TOKEN_LEGACY)
            .apply()
        return cleanLegacy
    }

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

    @Synchronized
    fun save(gatewayUrl: String, token: String): Boolean {
        val cleanUrl = gatewayUrl.trim()
        val cleanToken = token.trim()
        if (cleanToken.isEmpty()) {
            prefs.edit()
                .putString(KEY_URL, cleanUrl)
                .remove(KEY_TOKEN_ENC)
                .remove(KEY_TOKEN_LEGACY)
                .apply()
            rememberServerUrl(cleanUrl)
            return true
        }
        val encrypted = runCatching { cipher.encrypt(cleanToken) }.getOrNull()
        if (encrypted.isNullOrBlank() || encrypted == cleanToken) {
            // Fail-closed: nunca guardar nuevos tokens en texto plano ante fallo de Keystore.
            clearTokenKeys()
            return false
        }
        prefs.edit()
            .putString(KEY_URL, cleanUrl)
            .putString(KEY_TOKEN_ENC, encrypted)
            .remove(KEY_TOKEN_LEGACY)
            .apply()
        rememberServerUrl(cleanUrl)
        return true
    }

    @Synchronized
    fun clear() {
        prefs.edit()
            .remove(KEY_URL)
            .remove(KEY_TOKEN_ENC)
            .remove(KEY_TOKEN_LEGACY)
            .apply()
    }

    fun isConfigured(): Boolean = readGatewayUrl().isNotBlank() && !readToken().isNullOrBlank()

    private fun clearTokenKeys() {
        prefs.edit()
            .remove(KEY_TOKEN_ENC)
            .remove(KEY_TOKEN_LEGACY)
            .apply()
    }

    companion object {
        const val NAME = "bootleague_connection"
        const val MAX_SERVER_HISTORY = 5
        internal const val KEY_URL = "gateway_url"
        internal const val KEY_TOKEN_LEGACY = "bearer_token"
        internal const val KEY_TOKEN_ENC = "bearer_token_enc"
        private const val KEY_SERVER_HISTORY = "server_history"

        @Volatile
        private var defaultCipherFactory: () -> SecretCipher = { TokenCipher.androidKeystore() }

        @VisibleForTesting
        internal fun setDefaultCipherFactoryForTesting(factory: (() -> SecretCipher)?) {
            defaultCipherFactory = factory ?: { TokenCipher.androidKeystore() }
        }
    }
}
