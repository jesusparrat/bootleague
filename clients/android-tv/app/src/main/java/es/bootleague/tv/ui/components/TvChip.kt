package es.bootleague.tv.ui.components

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.tv.material3.LocalContentColor
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.ProvideTextStyle
import androidx.tv.material3.Text
import es.bootleague.tv.ui.theme.BootLeagueThemeTokens

@Composable
fun TvChip(
    text: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    focusScale: Float = TvFocusScale,
    onFocusChanged: ((Boolean) -> Unit)? = null,
) {
    val palette = BootLeagueThemeTokens.palette
    val reducedMotion = rememberReducedMotion()
    var focused by remember { mutableStateOf(false) }

    val scale by animateFloatAsState(
        targetValue = if (focused) focusScale else 1f,
        animationSpec = tween(durationMillis = if (reducedMotion) 0 else 120),
        label = "tv_chip_scale",
    )

    val containerColor = when {
        selected -> palette.primary
        focused -> palette.ink.copy(alpha = 0.08f).compositeOver(palette.surface)
        else -> palette.surface
    }
    val contentColor = if (selected) palette.onPrimary else palette.ink
    val innerBorderColor = if (selected || focused) palette.primary else palette.lineStrong
    val focusRingColor = when {
        !focused -> Color.Transparent
        selected -> palette.ink
        else -> palette.primary
    }

    Box(
        modifier = modifier
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .border(
                width = TvFocusBorderWidth,
                color = focusRingColor,
                shape = TvFocusOuterShape,
            )
            .padding(TvFocusOffset)
            .semantics { this.selected = selected }
            .onFocusChanged { state ->
                val isFocused = state.isFocused || state.hasFocus
                focused = isFocused
                onFocusChanged?.invoke(isFocused)
            }
            .clickable(
                role = Role.Tab,
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = onClick,
            ),
    ) {
        Row(
            modifier = Modifier
                .clip(TvControlShape)
                .background(containerColor)
                .border(width = 1.dp, color = innerBorderColor, shape = TvControlShape)
                .padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ProvideTextStyle(MaterialTheme.typography.labelLarge.copy(color = contentColor)) {
                CompositionLocalProvider(LocalContentColor provides contentColor) {
                    Text(text = text)
                }
            }
        }
    }
}
