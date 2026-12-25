package es.bootleague.tv.update

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ReleaseSelectionTest {
    @Test
    fun ignoraBorradoresPrereleaseYTagsAjenos() {
        val releases = listOf(
            release("android-tv-v0.1.0", draft = true),
            release("android-tv-v0.2.0", preRelease = true),
            release("v1.0.0-web"),
            release("android-tv-v0.3.0", publishedAt = "2025-01-02T00:00:00Z"),
            release("android-tv-v0.2.5", publishedAt = "2025-01-01T00:00:00Z"),
        )
        val picked = ReleaseSelection.pickNewestAndroidTvRelease(releases)
        assertEquals("android-tv-v0.3.0", picked?.tagName)
    }

    @Test
    fun latestJsonAssetHttps() {
        val release = release(
            "android-tv-v1.0.0",
            assets = listOf(
                GitHubReleaseAsset("notes.txt", "https://example.com/notes.txt"),
                GitHubReleaseAsset("latest.json", "https://example.com/latest.json"),
            ),
        )
        assertEquals("https://example.com/latest.json", ReleaseSelection.findLatestJsonUrl(release))
        assertNull(ReleaseSelection.findLatestJsonUrl(release("android-tv-v1.0.0")))
    }

    @Test
    fun noOfreceDowngrade() {
        val remote = sampleLatest(versionCode = 2)
        assertTrue(ReleaseSelection.shouldOfferUpdate(2, 26, remote) is UpdateOfferResult.UpToDate)
        assertTrue(ReleaseSelection.shouldOfferUpdate(3, 26, remote) is UpdateOfferResult.UpToDate)
    }

    @Test
    fun ofreceSoloSiVersionMayorYMinSdk() {
        val remote = sampleLatest(versionCode = 5, minSdk = 28)
        assertTrue(
            ReleaseSelection.shouldOfferUpdate(4, 28, remote) is UpdateOfferResult.Available,
        )
        assertTrue(
            ReleaseSelection.shouldOfferUpdate(4, 27, remote) is UpdateOfferResult.IncompatibleSdk,
        )
    }

    private fun release(
        tag: String,
        draft: Boolean = false,
        preRelease: Boolean = false,
        publishedAt: String? = "2025-06-01T00:00:00Z",
        assets: List<GitHubReleaseAsset> = emptyList(),
    ) = GitHubRelease(tag, draft, preRelease, publishedAt, assets)

    private fun sampleLatest(versionCode: Int, minSdk: Int = 26) = OtaLatest(
        versionCode = versionCode,
        versionName = "0.$versionCode.0",
        apkUrl = "https://github.com/jesusparrat/bootleague/releases/download/android-tv-v0.1.0/bootleague-tv-0.1.0.apk",
        sha256 = "a".repeat(64),
        notes = "prueba",
        minSdk = minSdk,
    )
}