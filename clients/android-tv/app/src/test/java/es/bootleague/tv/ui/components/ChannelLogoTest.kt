package es.bootleague.tv.ui.components

import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChannelLogoTest {
    private fun argb(a: Int, r: Int, g: Int, b: Int): Int {
        return ((a and 0xFF) shl 24) or
            ((r and 0xFF) shl 16) or
            ((g and 0xFF) shl 8) or
            (b and 0xFF)
    }

    @Test
    fun averageLuminanceIgnoresTransparentPixels() {
        val fullyTransparent = intArrayOf(
            argb(0, 255, 255, 255),
            argb(32, 0, 0, 0),
        )
        assertNull(ChannelLogoCache.averageLuminanceForPixels(fullyTransparent))

        val whiteWithTransparentBg = intArrayOf(
            argb(0, 0, 0, 0),
            argb(10, 0, 0, 0),
            argb(255, 255, 255, 255),
            argb(255, 255, 255, 255),
        )
        val lum = ChannelLogoCache.averageLuminanceForPixels(whiteWithTransparentBg)
        assertNotNull(lum)
        assertTrue("Expected luminance near 1.0, got $lum", lum!! > 0.99)

        val blackOpaque = intArrayOf(
            argb(0, 255, 255, 255),
            argb(255, 0, 0, 0),
        )
        val blackLum = ChannelLogoCache.averageLuminanceForPixels(blackOpaque)
        assertNotNull(blackLum)
        assertTrue("Expected luminance near 0.0, got $blackLum", blackLum!! < 0.01)
    }

    @Test
    fun logoBackingForHandlesAllThemeAndLuminanceCombinations() {
        // Logo muy claro en tema claro -> backing oscuro
        assertEquals(LogoBacking.DarkPill, ChannelLogoCache.logoBackingFor(0.92, isLightTheme = true))
        // Logo muy oscuro en tema oscuro -> backing claro
        assertEquals(LogoBacking.LightPill, ChannelLogoCache.logoBackingFor(0.05, isLightTheme = false))
        // Logo muy claro en tema oscuro -> transparente sin caja
        assertEquals(LogoBacking.None, ChannelLogoCache.logoBackingFor(0.92, isLightTheme = false))
        // Logo muy oscuro en tema claro -> transparente sin caja
        assertEquals(LogoBacking.None, ChannelLogoCache.logoBackingFor(0.05, isLightTheme = true))
        // Logo de tono medio -> transparente en ambos temas
        assertEquals(LogoBacking.None, ChannelLogoCache.logoBackingFor(0.45, isLightTheme = true))
        assertEquals(LogoBacking.None, ChannelLogoCache.logoBackingFor(0.45, isLightTheme = false))
        // Luminancia desconocida -> sin caja
        assertEquals(LogoBacking.None, ChannelLogoCache.logoBackingFor(null, isLightTheme = true))
        assertEquals(LogoBacking.None, ChannelLogoCache.logoBackingFor(null, isLightTheme = false))
    }

    @Test
    fun defaultLogoSlotWidthRemainsConstantForAllStates() {
        assertEquals(44.dp, DefaultChannelLogoSize)
    }
}
