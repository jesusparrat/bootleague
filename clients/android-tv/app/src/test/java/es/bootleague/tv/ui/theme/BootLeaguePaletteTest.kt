package es.bootleague.tv.ui.theme

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BootLeaguePaletteTest {
    @Test
    fun allSixPalettesAreDefinedWithUniqueIdsAndBarIndices() {
        assertEquals(6, BootLeaguePalettes.All.size)
        val ids = BootLeaguePalettes.All.map { it.id }.toSet()
        assertEquals(6, ids.size)
        BootLeaguePalettes.All.forEach { palette ->
            assertTrue("accentBarIndex out of range for ${palette.id}", palette.accentBarIndex in 0..4)
        }
    }

    @Test
    fun accentBarMatchesPwaSpecification() {
        assertEquals(2, BootLeaguePalettes.NocheBritanica.accentBarIndex)
        assertEquals(0, BootLeaguePalettes.OledPuro.accentBarIndex)
        assertEquals(1, BootLeaguePalettes.PizarraNocturna.accentBarIndex)
        assertEquals(3, BootLeaguePalettes.DiaDeGrada.accentBarIndex)
        assertEquals(4, BootLeaguePalettes.PapelDeportivo.accentBarIndex)
        assertEquals(2, BootLeaguePalettes.NubeFria.accentBarIndex)
    }

    @Test
    fun unknownOrBlankPaletteIdFallsBackToNocheBritanica() {
        assertEquals(BootLeaguePalettes.NocheBritanica, BootLeaguePalettes.fromId(null))
        assertEquals(BootLeaguePalettes.NocheBritanica, BootLeaguePalettes.fromId(""))
        assertEquals(BootLeaguePalettes.NocheBritanica, BootLeaguePalettes.fromId("   "))
        assertEquals(BootLeaguePalettes.NocheBritanica, BootLeaguePalettes.fromId("tema-inventado"))
        assertEquals("noche-britanica", BootLeaguePalettes.normalizeId("invalido"))
    }

    @Test
    fun textContrastMeetsWcagAaInAllSixPalettes() {
        BootLeaguePalettes.All.forEach { p ->
            val inkOnBg = ContrastMath.contrastRatio(p.ink, p.bg)
            val inkOnSurface = ContrastMath.contrastRatio(p.ink, p.surface)
            val ink2OnBg = ContrastMath.contrastRatio(p.ink2, p.bg)
            val ink2OnSurface = ContrastMath.contrastRatio(p.ink2, p.surface)
            val onPrimaryOnPrimary = ContrastMath.contrastRatio(p.onPrimary, p.primary)

            assertTrue("${p.id}: ink/bg = $inkOnBg < 4.5", inkOnBg >= 4.5)
            assertTrue("${p.id}: ink/surface = $inkOnSurface < 4.5", inkOnSurface >= 4.5)
            assertTrue("${p.id}: ink2/bg = $ink2OnBg < 4.5", ink2OnBg >= 4.5)
            assertTrue("${p.id}: ink2/surface = $ink2OnSurface < 4.5", ink2OnSurface >= 4.5)
            assertTrue("${p.id}: onPrimary/primary = $onPrimaryOnPrimary < 4.5", onPrimaryOnPrimary >= 4.5)
        }
    }

    @Test
    fun bordersAndFocusRingMeetNonTextContrastInAllSixPalettes() {
        BootLeaguePalettes.All.forEach { p ->
            val borderOnBg = ContrastMath.contrastRatio(p.lineStrong, p.bg)
            val borderOnSurface = ContrastMath.contrastRatio(p.lineStrong, p.surface)
            val focusOnBg = ContrastMath.contrastRatio(p.primary, p.bg)
            val focusOnSurface = ContrastMath.contrastRatio(p.primary, p.surface)

            assertTrue("${p.id}: lineStrong/bg = $borderOnBg < 3.0", borderOnBg >= 3.0)
            assertTrue("${p.id}: lineStrong/surface = $borderOnSurface < 3.0", borderOnSurface >= 3.0)
            assertTrue("${p.id}: primary/bg = $focusOnBg < 3.0", focusOnBg >= 3.0)
            assertTrue("${p.id}: primary/surface = $focusOnSurface < 3.0", focusOnSurface >= 3.0)
        }
    }
}
