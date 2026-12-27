package es.bootleague.tv.ui.components

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import es.bootleague.tv.gateway.GatewayClient
import es.bootleague.tv.gateway.LogoFetchResult
import es.bootleague.tv.runSuspendCatchingSuspend
import es.bootleague.tv.ui.theme.BootLeagueThemeTokens
import es.bootleague.tv.ui.theme.ContrastMath
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import java.util.Locale

enum class LogoBacking {
    None,
    DarkPill,
    LightPill,
}

data class CachedChannelLogo(
    val bitmap: ImageBitmap,
    val averageLuminance: Double?,
)

private val DarkLogoBacking = Color(0xFF141816).copy(alpha = 0.85f)
private val LightLogoBacking = Color(0xFFF8FAFC).copy(alpha = 0.90f)

object ChannelLogoCache {
    private const val MAX_ENTRIES = 64
    private const val TARGET_DECODE_PX = 128
    private const val DEFAULT_ALPHA_THRESHOLD = 32
    private const val LIGHT_LOGO_THRESHOLD = 0.75
    private const val DARK_LOGO_THRESHOLD = 0.15

    private val entries = object : LruCache<String, CachedChannelLogo>(MAX_ENTRIES) {}
    private val failedKeys = linkedSetOf<String>()
    internal val downloadSemaphore = Semaphore(3)

    @Synchronized
    fun get(key: String): ImageBitmap? = entries.get(key)?.bitmap

    @Synchronized
    fun getEntry(key: String): CachedChannelLogo? = entries.get(key)

    @Synchronized
    fun isKnownFailure(key: String): Boolean = failedKeys.contains(key)

    @Synchronized
    fun put(key: String, bitmap: ImageBitmap, averageLuminance: Double? = null) {
        putEntry(key, CachedChannelLogo(bitmap = bitmap, averageLuminance = averageLuminance))
    }

    @Synchronized
    fun putEntry(key: String, entry: CachedChannelLogo) {
        failedKeys.remove(key)
        entries.put(key, entry)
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
        entries.evictAll()
        failedKeys.clear()
    }

    fun cacheKey(baseUrl: String, logoUrl: String): String = "${baseUrl.trimEnd('/')}|${logoUrl.trim()}"

    fun averageLuminanceForPixels(
        argbPixels: IntArray,
        alphaThreshold: Int = DEFAULT_ALPHA_THRESHOLD,
    ): Double? {
        var sum = 0.0
        var count = 0
        for (pixel in argbPixels) {
            val alpha = (pixel ushr 24) and 0xFF
            if (alpha <= alphaThreshold) continue
            val r = ((pixel ushr 16) and 0xFF) / 255f
            val g = ((pixel ushr 8) and 0xFF) / 255f
            val b = (pixel and 0xFF) / 255f
            sum += ContrastMath.relativeLuminance(Color(red = r, green = g, blue = b, alpha = 1f))
            count += 1
        }
        return if (count == 0) null else sum / count
    }

    internal fun computeAverageLuminance(
        bitmap: Bitmap,
        alphaThreshold: Int = DEFAULT_ALPHA_THRESHOLD,
    ): Double? {
        val width = bitmap.width
        val height = bitmap.height
        if (width <= 0 || height <= 0) return null
        val pixels = IntArray(width * height)
        bitmap.getPixels(pixels, 0, width, 0, 0, width, height)
        return averageLuminanceForPixels(pixels, alphaThreshold)
    }

    fun logoBackingFor(averageLuminance: Double?, isLightTheme: Boolean): LogoBacking {
        if (averageLuminance == null) return LogoBacking.None
        return when {
            isLightTheme && averageLuminance >= LIGHT_LOGO_THRESHOLD -> LogoBacking.DarkPill
            !isLightTheme && averageLuminance <= DARK_LOGO_THRESHOLD -> LogoBacking.LightPill
            else -> LogoBacking.None
        }
    }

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

val DefaultChannelLogoSize: Dp = 44.dp

@Composable
fun ChannelLogo(
    channelName: String,
    logoUrl: String?,
    client: GatewayClient?,
    modifier: Modifier = Modifier,
    size: Dp = DefaultChannelLogoSize,
) {
    val palette = BootLeagueThemeTokens.palette
    val cleanUrl = logoUrl?.trim().orEmpty()
    val cacheKey = if (client != null && cleanUrl.isNotEmpty()) {
        ChannelLogoCache.cacheKey(client.baseUrl, cleanUrl)
    } else {
        null
    }

    var cachedEntry by remember(cacheKey) {
        mutableStateOf(cacheKey?.let { ChannelLogoCache.getEntry(it) })
    }

    LaunchedEffect(cacheKey) {
        if (cacheKey == null || client == null) {
            cachedEntry = null
            return@LaunchedEffect
        }
        ChannelLogoCache.getEntry(cacheKey)?.let { existing ->
            cachedEntry = existing
            return@LaunchedEffect
        }
        if (ChannelLogoCache.isKnownFailure(cacheKey)) {
            cachedEntry = null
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
                        val bmp = ChannelLogoCache.decodeSampledBitmap(result.bytes) ?: return@runCatching null
                        val luminance = ChannelLogoCache.computeAverageLuminance(bmp)
                        CachedChannelLogo(bitmap = bmp.asImageBitmap(), averageLuminance = luminance)
                    }.getOrNull()
                }
                if (decoded != null) {
                    ChannelLogoCache.putEntry(cacheKey, decoded)
                    cachedEntry = decoded
                } else {
                    ChannelLogoCache.markFailed(cacheKey)
                    cachedEntry = null
                }
            }
            LogoFetchResult.PermanentFailure -> {
                ChannelLogoCache.markFailed(cacheKey)
                cachedEntry = null
            }
            LogoFetchResult.TransientFailure -> {
                // Errores transitorios (429/503/red) no se marcan como fallo permanente.
                cachedEntry = null
            }
        }
    }

    // Slot de ancho fijo para evitar saltos horizontales entre carga, error y éxito.
    Box(
        modifier = modifier.size(size),
        contentAlignment = Alignment.Center,
    ) {
        val loaded = cachedEntry
        if (loaded != null) {
            val backing = ChannelLogoCache.logoBackingFor(
                averageLuminance = loaded.averageLuminance,
                isLightTheme = !palette.isDark,
            )
            val containerModifier = when (backing) {
                LogoBacking.DarkPill -> Modifier
                    .fillMaxSize()
                    .clip(TvShape)
                    .background(DarkLogoBacking)
                    .padding(4.dp)
                LogoBacking.LightPill -> Modifier
                    .fillMaxSize()
                    .clip(TvShape)
                    .background(LightLogoBacking)
                    .padding(4.dp)
                LogoBacking.None -> Modifier.fillMaxSize()
            }
            Box(
                modifier = containerModifier,
                contentAlignment = Alignment.Center,
            ) {
                Image(
                    bitmap = loaded.bitmap,
                    contentDescription = channelName,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.fillMaxSize(),
                )
            }
        }
    }
}
