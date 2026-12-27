package es.bootleague.tv.ui.components

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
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
import es.bootleague.tv.ui.theme.BootLeagueThemeTokens

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun TvCard(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    selected: Boolean = false,
    contentPadding: PaddingValues = PaddingValues(horizontal = 20.dp, vertical = 16.dp),
    focusScale: Float = TvFocusScale,
    onLongClick: (() -> Unit)? = null,
    onFocusChanged: ((Boolean) -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val palette = BootLeagueThemeTokens.palette
    val reducedMotion = rememberReducedMotion()
    var focused by remember { mutableStateOf(false) }

    val scale by animateFloatAsState(
        targetValue = if (focused && enabled) focusScale else 1f,
        animationSpec = tween(durationMillis = if (reducedMotion) 0 else 120),
        label = "tv_card_scale",
    )

    val focusRingColor = if (focused && enabled) palette.primary else Color.Transparent
    val containerColor = if (focused && enabled) {
        palette.ink.copy(alpha = 0.07f).compositeOver(palette.surface)
    } else {
        palette.surface
    }
    val innerBorderColor = when {
        focused && enabled -> palette.primary
        selected -> palette.primary
        else -> palette.lineStrong
    }
    val innerBorderWidth = if (selected || (focused && enabled)) 2.dp else 1.dp

    val interactionSource = remember { MutableInteractionSource() }
    val clickModifier = if (onLongClick != null) {
        Modifier.combinedClickable(
            enabled = enabled,
            role = Role.Button,
            interactionSource = interactionSource,
            indication = null,
            onClick = onClick,
            onLongClick = onLongClick,
        )
    } else {
        Modifier.clickable(
            enabled = enabled,
            role = Role.Button,
            interactionSource = interactionSource,
            indication = null,
            onClick = onClick,
        )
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
            .then(clickModifier),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(TvControlShape)
                .background(containerColor)
                .border(width = innerBorderWidth, color = innerBorderColor, shape = TvControlShape)
                .padding(contentPadding),
            content = content,
        )
    }
}
