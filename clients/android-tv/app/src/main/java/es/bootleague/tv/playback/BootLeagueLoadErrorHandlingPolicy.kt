package es.bootleague.tv.playback

import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy

@UnstableApi
class BootLeagueLoadErrorHandlingPolicy : LoadErrorHandlingPolicy {
    private val default = DefaultLoadErrorHandlingPolicy()

    override fun getFallbackSelectionFor(
        fallbackOptions: LoadErrorHandlingPolicy.FallbackOptions,
        loadErrorInfo: LoadErrorHandlingPolicy.LoadErrorInfo,
    ): LoadErrorHandlingPolicy.FallbackSelection? {
        return default.getFallbackSelectionFor(fallbackOptions, loadErrorInfo)
    }

    override fun getRetryDelayMsFor(loadErrorInfo: LoadErrorHandlingPolicy.LoadErrorInfo): Long {
        val responseCode = httpResponseCode(loadErrorInfo)
        if (responseCode == 503) {
            return STARTUP_RETRY_DELAY_MS
        }
        return default.getRetryDelayMsFor(loadErrorInfo)
    }

    override fun getMinimumLoadableRetryCount(dataType: Int): Int {
        if (dataType == C.DATA_TYPE_MANIFEST || dataType == C.DATA_TYPE_MEDIA) {
            return maxOf(default.getMinimumLoadableRetryCount(dataType), STARTUP_MIN_RETRIES)
        }
        return default.getMinimumLoadableRetryCount(dataType)
    }

    private fun httpResponseCode(loadErrorInfo: LoadErrorHandlingPolicy.LoadErrorInfo): Int? {
        var cause: Throwable? = loadErrorInfo.exception
        while (cause != null) {
            if (cause is HttpDataSource.InvalidResponseCodeException) {
                return cause.responseCode
            }
            cause = cause.cause
        }
        return null
    }

    companion object {
        private const val STARTUP_RETRY_DELAY_MS = 1_000L
        private const val STARTUP_MIN_RETRIES = 12
    }
}