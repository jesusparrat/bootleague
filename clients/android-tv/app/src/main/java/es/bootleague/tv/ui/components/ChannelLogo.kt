package es.bootleague.tv.ui.components

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Text
import es.bootleague.tv.gateway.GatewayClient
import es.bootleague.tv.gateway.LogoFetchResult
import es.bootleague.tv.runSuspendCatchingSuspend
import es.bootleague.tv.ui.theme.BootLeagueThemeTokens
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import java.util.Locale

object ChannelLogoCache {
    private const val MAX_ENTRIES = 64
    private const val TARGET_DECODE_PX = 128
    private val bitmaps = object : LruCache<String, ImageBitmap>(MAX_ENTRIES) {}
    private val failedKeys = linkedSetOf<String>()
    internal val downloadSemaphore = Semaphore(3)

    @Synchronized
    fun get(key: String): ImageBitmap? = bitmaps.get(key)

    @Synchronized
    fun isKnownFailure(key: String): Boolean = failedKeys.contains(key)

    @Synchronized
    fun put(key: String, bitmap: ImageBitmap) {
        failedKeys.remove(key)
        bitmaps.put(key, bitmap)
    }

    @Synchronized
    fun markFailed(key: String) {
        if (failedKeys.size >= MAX_ENTRIES * 2) {
            failedKeys.iterator().let {
                if (it.hasNext()) {
                    it.next()
                    it.remove()
                }
            }
        }
        failedKeys.add(key)
    }

    @Synchronized
    fun clear() {
        bitmaps.evictAll()
        failedKeys.clear()
    }

    fun cacheKey(baseUrl: String, logoUrl: String): String = "${baseUrl.trimEnd('/')}|${logoUrl.trim()}"

    internal fun decodeSampledBitmap(bytes: ByteArray, targetPx: Int = TARGET_DECODE_PX): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        val width = bounds.outWidth
        val height = bounds.outHeight
        if (width <= 0 || height <= 0) return null
        var sampleSize = 1
        val maxDim = maxOf(width, height)
        while (maxDim / (sampleSize * 2) >= targetPx) {
            sampleSize *= 2
        }
        val opts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
    }

    fun channelInitials(name: String): String {
        val parts = name.trim()
            .split(Regex("\\s+"))
            .filter { it.isNotEmpty() }
        if (parts.isEmpty()) return "?"
        if (parts.size == 1) {
            val clean = parts[0].filter { it.isLetterOrDigit() }
            return (clean.ifEmpty { parts[0] }).take(2).uppercase(Locale.ROOT)
        }
        val first = parts[0].firstOrNull { it.isLetterOrDigit() } ?: parts[0].first()
        val second = parts[1].firstOrNull { it.isLetterOrDigit() } ?: parts[1].first()
        return "$first$second".uppercase(Locale.ROOT)
    }
}

@Composable
fun ChannelLogo(
    channelName: String,
    logoUrl: String?,
    client: GatewayClient?,
    modifier: Modifier = Modifier,
    size: Dp = 44.dp,
) {
    val palette = BootLeagueThemeTokens.palette
    val cleanUrl = logoUrl?.trim().orEmpty()
    val cacheKey = if (client != null && cleanUrl.isNotEmpty()) {
        ChannelLogoCache.cacheKey(client.baseUrl, cleanUrl)
    } else {
        null
    }

    var bitmap by remember(cacheKey) {
        mutableStateOf(cacheKey?.let { ChannelLogoCache.get(it) })
    }

    LaunchedEffect(cacheKey) {
        if (cacheKey == null || client == null) {
            bitmap = null
            return@LaunchedEffect
        }
        ChannelLogoCache.get(cacheKey)?.let { cached ->
            bitmap = cached
            return@LaunchedEffect
        }
        if (ChannelLogoCache.isKnownFailure(cacheKey)) {
            bitmap = null
            return@LaunchedEffect
        }
        val result = withContext(Dispatchers.IO) {
            ChannelLogoCache.downloadSemaphore.withPermit {
                runSuspendCatchingSuspend {
                    client.fetchLogo(cleanUrl)
                }.getOrElse { LogoFetchResult.TransientFailure }
            }
        }
        when (result) {
            is LogoFetchResult.Ok -> {
                val decoded = withContext(Dispatchers.IO) {
                    runCatching {
                        ChannelLogoCache.decodeSampledBitmap(result.bytes)?.asImageBitmap()
                    }.getOrNull()
                }
                if (decoded != null) {
                    ChannelLogoCache.put(cacheKey, decoded)
                    bitmap = decoded
                } else {
                    ChannelLogoCache.markFailed(cacheKey)
                    bitmap = null
                }
            }
            LogoFetchResult.PermanentFailure -> {
                ChannelLogoCache.markFailed(cacheKey)
                bitmap = null
            }
            LogoFetchResult.TransientFailure -> {
                // Errores transitorios (429/503/red) no se marcan como fallo permanente.
                bitmap = null
            }
        }
    }

    Box(
        modifier = modifier
            .size(size)
            .clip(TvShape)
            .background(palette.surface)
            .border(1.dp, palette.lineStrong, TvShape)
            .padding(4.dp),
        contentAlignment = Alignment.Center,
    ) {
        val loaded = bitmap
        if (loaded != null) {
            Image(
                bitmap = loaded,
                contentDescription = channelName,
                contentScale = ContentScale.Fit,
                modifier = Modifier.fillMaxSize(),
            )
        } else {
            Text(
                text = ChannelLogoCache.channelInitials(channelName),
                style = MaterialTheme.typography.labelLarge,
                color = palette.ink2,
                maxLines = 1,
            )
        }
    }
}
