package es.bootleague.tv.prefs

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [28])
class FavoriteChannelsPreferencesTest {
    private lateinit var app: Application

    @Before
    fun reset() {
        app = ApplicationProvider.getApplicationContext()
        app.getSharedPreferences(FavoriteChannelsPreferences.NAME, Context.MODE_PRIVATE)
            .edit()
            .clear()
            .commit()
    }

    @Test
    fun persisteAlternaYSaneaFavoritosLocales() {
        val prefs = FavoriteChannelsPreferences(app)
        assertEquals(emptySet<String>(), prefs.readFavorites())

        val afterFirst = prefs.toggleFavorite("ch-1")
        assertEquals(setOf("ch-1"), afterFirst)
        assertTrue(prefs.isFavorite("ch-1"))

        val afterSecond = prefs.toggleFavorite(" ch-2 ")
        assertEquals(setOf("ch-1", "ch-2"), afterSecond)

        // Ignora IDs vacíos
        assertEquals(setOf("ch-1", "ch-2"), prefs.toggleFavorite("   "))

        // Nueva instancia lee exactamente lo persistido en el dispositivo
        val reloaded = FavoriteChannelsPreferences(app)
        assertEquals(setOf("ch-1", "ch-2"), reloaded.readFavorites())

        // Desmarcar elimina solo ese ID
        val afterRemove = reloaded.toggleFavorite("ch-1")
        assertEquals(setOf("ch-2"), afterRemove)
        assertFalse(reloaded.isFavorite("ch-1"))

        reloaded.clear()
        assertEquals(emptySet<String>(), reloaded.readFavorites())
    }
}
