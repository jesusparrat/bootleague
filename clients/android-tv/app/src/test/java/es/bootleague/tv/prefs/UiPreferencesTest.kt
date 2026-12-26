package es.bootleague.tv.prefs

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import es.bootleague.tv.ui.theme.BootLeaguePalettes
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [28])
class UiPreferencesTest {
    private lateinit var app: Application
    private lateinit var prefs: UiPreferences

    @Before
    fun setup() {
        app = ApplicationProvider.getApplicationContext()
        app.getSharedPreferences(UiPreferences.NAME, Context.MODE_PRIVATE).edit().clear().commit()
        prefs = UiPreferences(app)
    }

    @Test
    fun defaultsToNocheBritanicaWhenUnset() {
        assertEquals("noche-britanica", prefs.readPaletteId())
        assertEquals(BootLeaguePalettes.NocheBritanica, prefs.readPalette())
    }

    @Test
    fun persistsEverySupportedPalette() {
        BootLeaguePalettes.All.forEach { palette ->
            prefs.savePalette(palette)
            assertEquals(palette.id, prefs.readPaletteId())
            assertEquals(palette, prefs.readPalette())
        }
    }

    @Test
    fun unknownStoredIdFallsBackToNocheBritanica() {
        app.getSharedPreferences(UiPreferences.NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(UiPreferences.KEY_PALETTE_ID, "paleta-que-no-existe")
            .commit()
        assertEquals("noche-britanica", prefs.readPaletteId())
        assertEquals(BootLeaguePalettes.NocheBritanica, prefs.readPalette())
    }

    @Test
    fun savingUnknownIdNormalizesToDefault() {
        prefs.savePaletteId("")
        assertEquals("noche-britanica", prefs.readPaletteId())
        prefs.savePaletteId("obsoleta")
        assertEquals("noche-britanica", prefs.readPaletteId())
    }
}
