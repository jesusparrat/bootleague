package es.bootleague.tv.ui.theme

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.darkColorScheme

val PaperDark = Color(0xFF0E0F11)
val SurfaceDark = Color(0xFF17181B)
val InkLight = Color(0xFFF2F2EF)
val InkMuted = Color(0xFFA6A8AF)
val RuleDark = Color(0xFF2A2B30)
val FlagYellow = Color(0xFFFFD60A)
val OnFlag = Color(0xFF101113)

private val DarkColors = darkColorScheme(
    primary = FlagYellow,
    onPrimary = OnFlag,
    background = PaperDark,
    onBackground = InkLight,
    surface = SurfaceDark,
    onSurface = InkLight,
    surfaceVariant = RuleDark,
    onSurfaceVariant = InkMuted,
)

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
fun BootLeagueTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = DarkColors,
        content = content,
    )
}