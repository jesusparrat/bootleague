package es.bootleague.tv.update

object ReleaseSelection {
    const val TAG_PREFIX = "android-tv-v"
    const val LATEST_JSON_ASSET = "latest.json"
    const val BOOTLEAGUE_TV_PACKAGE = "es.bootleague.tv"

    fun isAndroidTvRelease(release: GitHubRelease): Boolean {
        if (release.draft || release.preRelease) return false
        return release.tagName.startsWith(TAG_PREFIX)
    }

    fun pickNewestAndroidTvRelease(releases: List<GitHubRelease>): GitHubRelease? {
        return releases
            .filter { isAndroidTvRelease(it) }
            .maxWithOrNull(compareBy<GitHubRelease> { it.publishedAt }.thenBy { it.tagName })
    }

    fun findLatestJsonUrl(release: GitHubRelease): String? {
        val asset = release.assets.firstOrNull { it.name == LATEST_JSON_ASSET } ?: return null
        return asset.browserDownloadUrl
    }

    fun shouldOfferUpdate(
        installedVersionCode: Long,
        deviceSdkInt: Int,
        remote: OtaLatest,
    ): UpdateOfferResult {
        if (remote.versionCode <= installedVersionCode) {
            return UpdateOfferResult.UpToDate
        }
        if (deviceSdkInt < remote.minSdk) {
            return UpdateOfferResult.IncompatibleSdk(remote.minSdk)
        }
        return UpdateOfferResult.Available(remote)
    }
}

sealed class UpdateOfferResult {
    data object UpToDate : UpdateOfferResult()
    data class IncompatibleSdk(val minSdk: Int) : UpdateOfferResult()
    data class Available(val latest: OtaLatest) : UpdateOfferResult()
}

class UpdateException(message: String) : Exception(message)