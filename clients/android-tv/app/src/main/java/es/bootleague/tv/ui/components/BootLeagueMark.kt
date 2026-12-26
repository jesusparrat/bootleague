package es.bootleague.tv.ui.components

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import es.bootleague.tv.ui.theme.BootLeaguePalette
import es.bootleague.tv.ui.theme.BootLeagueThemeTokens

/**
 * Logo dinámico de 5 barras de BootLeague.
 * La barra acentuada cambia de posición y color según la paleta activa,
 * igual que en la PWA (proporción 12/22).
 */
@Composable
fun BootLeagueMark(
    modifier: Modifier = Modifier,
    palette: BootLeaguePalette = BootLeagueThemeTokens.palette,
    barWidth: Dp = 5.dp,
    barGap: Dp = 3.dp,
    shortBarHeight: Dp = 12.dp,
    tallBarHeight: Dp = 22.dp,
) {
    val reducedMotion = rememberReducedMotion()
    val durationMs = if (reducedMotion) 0 else 180

    Row(
        modifier = modifier.height(tallBarHeight),
        horizontalArrangement = Arrangement.spacedBy(barGap),
        verticalAlignment = Alignment.Bottom,
    ) {
        for (index in 0 until 5) {
            val isAccent = index == palette.accentBarIndex
            val targetHeight = if (isAccent) tallBarHeight else shortBarHeight
            val targetColor = if (isAccent) palette.logoAccent else palette.ink

            val barHeight by animateDpAsState(
                targetValue = targetHeight,
                animationSpec = tween(durationMillis = durationMs),
                label = "bootleague_bar_height_$index",
            )
            val barColor by animateColorAsState(
                targetValue = targetColor,
                animationSpec = tween(durationMillis = durationMs),
                label = "bootleague_bar_color_$index",
            )

            Box(
                modifier = Modifier
                    .width(barWidth)
                    .height(barHeight)
                    .clip(TvShape)
                    .background(barColor),
            )
        }
    }
}
