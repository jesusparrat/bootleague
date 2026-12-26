package es.bootleague.tv.prefs

import android.content.Context
import es.bootleague.tv.ui.theme.BootLeaguePalette
import es.bootleague.tv.ui.theme.BootLeaguePalettes

class UiPreferences(context: Context) {
    private val prefs = context.getSharedPreferences(NAME, Context.MODE_PRIVATE)

    fun readPaletteId(): String = BootLeaguePalettes.normalizeId(prefs.getString(KEY_PALETTE_ID, null))

    fun readPalette(): BootLeaguePalette = BootLeaguePalettes.fromId(prefs.getString(KEY_PALETTE_ID, null))

    fun savePaletteId(id: String) {
        val normalized = BootLeaguePalettes.normalizeId(id)
        prefs.edit().putString(KEY_PALETTE_ID, normalized).apply()
    }

    fun savePalette(palette: BootLeaguePalette) {
        savePaletteId(palette.id)
    }

    companion object {
        const val NAME = "bootleague_ui"
        const val KEY_PALETTE_ID = "palette_id"
    }
}
