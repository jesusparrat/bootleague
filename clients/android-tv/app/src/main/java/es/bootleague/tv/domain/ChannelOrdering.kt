package es.bootleague.tv.domain

import java.text.Collator
import java.util.Locale

/**
 * Ordenación determinista de canales para visualización, paridad 1:1 con
 * sortChannelsForDisplay en packages/domain/src/playback.ts:
 * 1. Favoritos primero.
 * 2. `order` explícito ascendente (si existe).
 * 3. Posición original en el catálogo (preservando el orden del catálogo antes que A-Z ciego).
 * 4. Desempate final por nombre (`es-ES` collator).
 */
object ChannelOrdering {
    private val ES_LOCALE: Locale = Locale("es", "ES")

    fun compareChannelsForDisplay(
        a: Channel,
        b: Channel,
        favoriteIds: Set<String>,
        indexA: Int? = null,
        indexB: Int? = null,
        collator: Collator = spanishCollator(),
    ): Int {
        val favA = favoriteIds.contains(a.id)
        val favB = favoriteIds.contains(b.id)
        if (favA != favB) return if (favA) -1 else 1

        val orderDiff = compareOrder(a.order, b.order)
        if (orderDiff != 0) return orderDiff

        if (indexA != null && indexB != null && indexA != indexB) {
            return indexA.compareTo(indexB)
        }

        return collator.compare(a.name, b.name)
    }

    fun compareOrder(orderA: Long?, orderB: Long?): Int {
        return when {
            orderA != null && orderB != null -> orderA.compareTo(orderB)
            orderA != null -> -1
            orderB != null -> 1
            else -> 0
        }
    }

    fun sortChannelsForDisplay(
        channels: List<Channel>,
        favoriteIds: Set<String> = emptySet(),
    ): List<Channel> {
        val collator = spanishCollator()
        return channels
            .mapIndexed { index, channel -> IndexedChannel(channel, index) }
            .sortedWith { a, b ->
                compareChannelsForDisplay(
                    a = a.channel,
                    b = b.channel,
                    favoriteIds = favoriteIds,
                    indexA = a.index,
                    indexB = b.index,
                    collator = collator,
                )
            }
            .map { it.channel }
    }

    fun spanishCollator(): Collator {
        return Collator.getInstance(ES_LOCALE).apply {
            strength = Collator.PRIMARY
        }
    }

    private data class IndexedChannel(
        val channel: Channel,
        val index: Int,
    )
}
