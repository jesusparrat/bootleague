package es.bootleague.tv.update

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
data class OtaLatest(
    val versionCode: Int,
    val versionName: String,
    val apkUrl: String,
    val sha256: String,
    val notes: String = "",
    val minSdk: Int,
)

@Serializable
data class GitHubReleaseAsset(
    val name: String,
    @SerialName("browser_download_url") val browserDownloadUrl: String,
)

@Serializable
data class GitHubRelease(
    @SerialName("tag_name") val tagName: String,
    val draft: Boolean = false,
    @SerialName("prerelease") val preRelease: Boolean = false,
    @SerialName("published_at") val publishedAt: String? = null,
    val assets: List<GitHubReleaseAsset> = emptyList(),
)

object UpdateJson {
    val parser = Json {
        ignoreUnknownKeys = true
        isLenient = true
    }

    fun parseLatest(body: String): OtaLatest = parser.decodeFromString<OtaLatest>(body)

    fun parseReleases(body: String): List<GitHubRelease> =
        parser.decodeFromString<List<GitHubRelease>>(body)
}