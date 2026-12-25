package es.bootleague.tv.update

import org.junit.Assert.assertEquals
import org.junit.Test

class UpdateJsonTest {
    @Test
    fun parseaLatestJson() {
        val body = """
            {
              "versionCode": 2,
              "versionName": "0.2.0",
              "apkUrl": "https://github.com/jesusparrat/bootleague/releases/download/android-tv-v0.2.0/bootleague-tv-0.2.0.apk",
              "sha256": "abc123",
              "notes": "Mejoras",
              "minSdk": 26
            }
        """.trimIndent()
        val latest = UpdateJson.parseLatest(body)
        assertEquals(2, latest.versionCode)
        assertEquals("0.2.0", latest.versionName)
        assertEquals(26, latest.minSdk)
        assertEquals("Mejoras", latest.notes)
    }

    @Test
    fun parseaListaReleases() {
        val body = """
            [
              {"tag_name": "android-tv-v0.1.0", "draft": false, "prerelease": false, "assets": []}
            ]
        """.trimIndent()
        val list = UpdateJson.parseReleases(body)
        assertEquals(1, list.size)
        assertEquals("android-tv-v0.1.0", list[0].tagName)
    }
}