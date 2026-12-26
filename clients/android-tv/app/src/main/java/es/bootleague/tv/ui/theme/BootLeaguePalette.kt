package es.bootleague.tv.ui.theme

import androidx.compose.ui.graphics.Color
import kotlin.math.pow

enum class ThemeMode {
    Dark,
    Light,
}

data class BootLeaguePalette(
    val id: String,
    val label: String,
    val mode: ThemeMode,
    val bg: Color,
    val surface: Color,
    val primary: Color,
    val secondary: Color,
    val logoAccent: Color,
    val onPrimary: Color,
    val ink: Color,
    val ink2: Color,
    val ink3: Color,
    val line: Color,
    val lineStrong: Color,
    val tierOk: Color,
    val tierWarn: Color,
    val tierIdle: Color,
    val tierBad: Color,
    /** Indice 0..4 de la barra alta y acentuada en el logo de 5 barras. */
    val accentBarIndex: Int,
) {
    val isDark: Boolean
        get() = mode == ThemeMode.Dark
}

object BootLeaguePalettes {
    val NocheBritanica = BootLeaguePalette(
        id = "noche-britanica",
        label = "Noche Británica",
        mode = ThemeMode.Dark,
        bg = Color(0xFF061310),
        surface = Color(0xFF0B201B),
        primary = Color(0xFF6FD3C1),
        secondary = Color(0xFFFFD60A),
        logoAccent = Color(0xFFFFD60A),
        onPrimary = Color(0xFF061310),
        ink = Color(0xFFF1F5F3),
        ink2 = Color(0xFFB0BEB9),
        ink3 = Color(0xFF899B95),
        line = Color(0xFFF1F5F3).copy(alpha = 0.14f),
        lineStrong = Color(0xFFF1F5F3).copy(alpha = 0.38f),
        tierOk = Color(0xFF4CC994),
        tierWarn = Color(0xFFF0B44C),
        tierIdle = Color(0xFF9AA8A3),
        tierBad = Color(0xFFE36565),
        accentBarIndex = 2,
    )

    val OledPuro = BootLeaguePalette(
        id = "oled-puro",
        label = "OLED Puro",
        mode = ThemeMode.Dark,
        bg = Color(0xFF000000),
        surface = Color(0xFF0A0C0E),
        primary = Color(0xFFA3E635),
        secondary = Color(0xFF22D3EE),
        logoAccent = Color(0xFFA3E635),
        onPrimary = Color(0xFF050A02),
        ink = Color(0xFFF5F7F5),
        ink2 = Color(0xFFB4BCC0),
        ink3 = Color(0xFF8D969B),
        line = Color(0xFFF5F7F5).copy(alpha = 0.16f),
        lineStrong = Color(0xFFF5F7F5).copy(alpha = 0.38f),
        tierOk = Color(0xFF4ADE80),
        tierWarn = Color(0xFFFACC15),
        tierIdle = Color(0xFF9AA4AA),
        tierBad = Color(0xFFF87171),
        accentBarIndex = 0,
    )

    val PizarraNocturna = BootLeaguePalette(
        id = "pizarra-nocturna",
        label = "Pizarra Nocturna",
        mode = ThemeMode.Dark,
        bg = Color(0xFF0A1220),
        surface = Color(0xFF121E33),
        primary = Color(0xFFF59E0B),
        secondary = Color(0xFFFB923C),
        logoAccent = Color(0xFFF59E0B),
        onPrimary = Color(0xFF0A1220),
        ink = Color(0xFFEEF2F7),
        ink2 = Color(0xFFB1BCCD),
        ink3 = Color(0xFF8C9CB5),
        line = Color(0xFFEEF2F7).copy(alpha = 0.14f),
        lineStrong = Color(0xFFEEF2F7).copy(alpha = 0.38f),
        tierOk = Color(0xFF34D399),
        tierWarn = Color(0xFFFBBF24),
        tierIdle = Color(0xFF94A3B8),
        tierBad = Color(0xFFF87171),
        accentBarIndex = 1,
    )

    val DiaDeGrada = BootLeaguePalette(
        id = "dia-de-grada",
        label = "Día de Grada",
        mode = ThemeMode.Light,
        bg = Color(0xFFF1EFEA),
        surface = Color(0xFFFAF8F4),
        primary = Color(0xFF0E4D40),
        secondary = Color(0xFFB45309),
        logoAccent = Color(0xFF0E4D40),
        onPrimary = Color(0xFFF7F9F8),
        ink = Color(0xFF161816),
        ink2 = Color(0xFF4B524E),
        ink3 = Color(0xFF636B66),
        line = Color(0xFF161816).copy(alpha = 0.15f),
        lineStrong = Color(0xFF161816).copy(alpha = 0.48f),
        tierOk = Color(0xFF156D45),
        tierWarn = Color(0xFF8A5607),
        tierIdle = Color(0xFF525C58),
        tierBad = Color(0xFFA52A33),
        accentBarIndex = 3,
    )

    val PapelDeportivo = BootLeaguePalette(
        id = "papel-deportivo",
        label = "Papel Deportivo",
        mode = ThemeMode.Light,
        bg = Color(0xFFF4EDE1),
        surface = Color(0xFFFBF6EE),
        primary = Color(0xFF7F1D1D),
        secondary = Color(0xFF9A3412),
        logoAccent = Color(0xFF9A3412),
        onPrimary = Color(0xFFFDF8F4),
        ink = Color(0xFF1F1916),
        ink2 = Color(0xFF52443E),
        ink3 = Color(0xFF695952),
        line = Color(0xFF1F1916).copy(alpha = 0.16f),
        lineStrong = Color(0xFF1F1916).copy(alpha = 0.48f),
        tierOk = Color(0xFF166534),
        tierWarn = Color(0xFF92400E),
        tierIdle = Color(0xFF5C504A),
        tierBad = Color(0xFF991B1B),
        accentBarIndex = 4,
    )

    val NubeFria = BootLeaguePalette(
        id = "nube-fria",
        label = "Nube Fría",
        mode = ThemeMode.Light,
        bg = Color(0xFFEAF0F6),
        surface = Color(0xFFF4F8FC),
        primary = Color(0xFF1D4ED8),
        secondary = Color(0xFF0369A1),
        logoAccent = Color(0xFF1D4ED8),
        onPrimary = Color(0xFFF8FAFC),
        ink = Color(0xFF0F172A),
        ink2 = Color(0xFF3B4B63),
        ink3 = Color(0xFF52647D),
        line = Color(0xFF0F172A).copy(alpha = 0.15f),
        lineStrong = Color(0xFF0F172A).copy(alpha = 0.48f),
        tierOk = Color(0xFF166534),
        tierWarn = Color(0xFF92400E),
        tierIdle = Color(0xFF475569),
        tierBad = Color(0xFFB91C1C),
        accentBarIndex = 2,
    )

    val Default: BootLeaguePalette = NocheBritanica

    val All: List<BootLeaguePalette> = listOf(
        NocheBritanica,
        OledPuro,
        PizarraNocturna,
        DiaDeGrada,
        PapelDeportivo,
        NubeFria,
    )

    private val byId: Map<String, BootLeaguePalette> = All.associateBy { it.id }

    fun fromId(id: String?): BootLeaguePalette {
        if (id.isNullOrBlank()) return Default
        return byId[id.trim()] ?: Default
    }

    fun normalizeId(id: String?): String = fromId(id).id
}

object ContrastMath {
    fun compositeOver(foreground: Color, background: Color): Color {
        val alpha = foreground.alpha
        val inv = 1f - alpha
        return Color(
            red = foreground.red * alpha + background.red * inv,
            green = foreground.green * alpha + background.green * inv,
            blue = foreground.blue * alpha + background.blue * inv,
            alpha = 1f,
        )
    }

    fun relativeLuminance(color: Color): Double {
        fun channel(c: Float): Double {
            val v = c.toDouble()
            return if (v <= 0.03928) v / 12.92 else ((v + 0.055) / 1.055).pow(2.4)
        }
        return 0.2126 * channel(color.red) + 0.7152 * channel(color.green) + 0.0722 * channel(color.blue)
    }

    fun contrastRatio(foreground: Color, background: Color): Double {
        val effectiveFg = if (foreground.alpha < 1f) compositeOver(foreground, background) else foreground
        val l1 = relativeLuminance(effectiveFg)
        val l2 = relativeLuminance(background)
        val lighter = maxOf(l1, l2)
        val darker = minOf(l1, l2)
        return (lighter + 0.05) / (darker + 0.05)
    }
}
