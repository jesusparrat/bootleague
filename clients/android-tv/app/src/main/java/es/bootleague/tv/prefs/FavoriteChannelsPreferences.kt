package es.bootleague.tv.prefs

import android.content.Context

/**
 * Persistencia local por dispositivo de canales favoritos (por ID estable de canal).
 * Nunca se sincroniza ni escribe en catalog.json.
 */
class FavoriteChannelsPreferences(context: Context) {
    private val prefs = context.getSharedPreferences(NAME, Context.MODE_PRIVATE)

    fun readFavorites(): Set<String> {
        val stored = prefs.getStringSet(KEY_CHANNEL_IDS, null) ?: return emptySet()
        return sanitize(stored)
    }

    fun saveFavorites(ids: Set<String>): Set<String> {
        val clean = sanitize(ids)
        prefs.edit().putStringSet(KEY_CHANNEL_IDS, LinkedHashSet(clean)).apply()
        return clean
    }

    fun toggleFavorite(channelId: String): Set<String> {
        val cleanId = channelId.trim()
        if (cleanId.isEmpty() || cleanId.length > MAX_ID_LENGTH) return readFavorites()
        val next = LinkedHashSet(readFavorites())
        if (!next.remove(cleanId)) {
            next.add(cleanId)
        }
        return saveFavorites(next)
    }

    fun isFavorite(channelId: String): Boolean {
        val cleanId = channelId.trim()
        return cleanId.isNotEmpty() && readFavorites().contains(cleanId)
    }

    fun clear() {
        prefs.edit().remove(KEY_CHANNEL_IDS).apply()
    }

    companion object {
        const val NAME = "bootleague_favorites"
        const val KEY_CHANNEL_IDS = "favorite_channel_ids"
        private const val MAX_FAVORITES = 500
        private const val MAX_ID_LENGTH = 128

        fun sanitize(raw: Collection<String?>): Set<String> {
            val out = LinkedHashSet<String>()
            for (item in raw) {
                if (out.size >= MAX_FAVORITES) break
                val trimmed = item?.trim() ?: continue
                if (trimmed.isEmpty() || trimmed.length > MAX_ID_LENGTH) continue
                out.add(trimmed)
            }
            return out.toSet()
        }
    }
}
