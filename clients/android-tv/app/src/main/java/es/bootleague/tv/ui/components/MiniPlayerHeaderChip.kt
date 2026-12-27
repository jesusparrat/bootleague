package es.bootleague.tv.ui.components

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Text
import es.bootleague.tv.gateway.GatewayClient
import es.bootleague.tv.ui.HomeMiniPlayerModel
import es.bootleague.tv.ui.MiniPlayerStatus
import es.bootleague.tv.ui.theme.BootLeagueThemeTokens

/**
 * Chip de mini-reproductor persistente en la cabecera de Home.
 * - Muestra el canal en reproducción con logo de contraste adaptativo e indicador real de estado.
 * - Pulsar OK vuelve al reproductor a pantalla completa sin recrear ExoPlayer ni reabrir sesión.
 * - Incluye un botón explícito "Detener" alcanzable con D-pad para cerrar la sesión en 1 clic.
 * - Usa [TvFullWidthFocusScale] (1.015f) y padding lateral seguro para no recortarse al enfocar.
 */
@Composable
fun MiniPlayerHeaderBar(
    model: HomeMiniPlayerModel,
    client: GatewayClient?,
    onExpand: () -> Unit,
    onStop: () -> Unit,
    onFocusPresenceChanged: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    val palette = BootLeagueThemeTokens.palette
    val reducedMotion = rememberReducedMotion()
    var chipFocused by remember { mutableStateOf(false) }

    val chipScale by animateFloatAsState(
        targetValue = if (chipFocused) TvFullWidthFocusScale else 1f,
        animationSpec = tween(durationMillis = if (reducedMotion) 0 else 120),
        label = "mini_player_chip_scale",
    )

    val statusColor = when (model.status) {
        MiniPlayerStatus.Live -> palette.tierOk
        MiniPlayerStatus.Buffering -> palette.tierWarn
        MiniPlayerStatus.Paused -> palette.tierIdle
    }
    val containerColor = if (chipFocused) {
        palette.ink.copy(alpha = 0.07f).compositeOver(palette.surface)
    } else {
        palette.surface
    }
    val innerBorderColor = when {
        chipFocused -> palette.primary
        model.status == MiniPlayerStatus.Live -> palette.primary.copy(alpha = 0.72f)
        else -> palette.lineStrong
    }
    val focusRingColor = if (chipFocused) palette.primary else Color.Transparent

    Row(
        modifier = modifier
            .fillMaxWidth()
            .onFocusChanged { state -> onFocusPresenceChanged(state.hasFocus) }
            .padding(horizontal = 4.dp, vertical = 2.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .weight(1f)
                .graphicsLayer {
                    scaleX = chipScale
                    scaleY = chipScale
                }
                .border(
                    width = TvFocusBorderWidth,
                    color = focusRingColor,
                    shape = TvFocusOuterShape,
                )
                .padding(TvFocusOffset)
                .onFocusChanged { state ->
                    chipFocused = state.isFocused || state.hasFocus
                }
                .clickable(
                    role = Role.Button,
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    onClick = onExpand,
                ),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(TvControlShape)
                    .background(containerColor)
                    .border(width = 1.dp, color = innerBorderColor, shape = TvControlShape)
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    modifier = Modifier
                        .size(8.dp)
                        .clip(TvShape)
                        .background(statusColor),
                )

                if (!model.logoUrl.isNullOrBlank()) {
                    ChannelLogo(
                        channelName = model.channelName,
                        logoUrl = model.logoUrl,
                        client = client,
                        size = 30.dp,
                    )
                }

                Text(
                    text = model.title,
                    style = MaterialTheme.typography.titleMedium,
                    color = palette.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )

                val badgeText = buildString {
                    append(model.statusLabel)
                    if (!model.sourceLabel.isNullOrBlank()) {
                        append(" · ")
                        append(model.sourceLabel)
                    }
                }
                Text(
                    text = badgeText,
                    style = MaterialTheme.typography.labelMedium,
                    color = palette.ink2,
                    maxLines = 1,
                    modifier = Modifier
                        .clip(TvBadgeShape)
                        .background(palette.bg.copy(alpha = 0.65f))
                        .border(width = 1.dp, color = palette.lineStrong, shape = TvBadgeShape)
                        .padding(horizontal = 10.dp, vertical = 3.dp),
                )

                Text(
                    text = "OK: volver",
                    style = MaterialTheme.typography.bodySmall,
                    color = palette.ink3,
                    maxLines = 1,
                )
            }
        }

        TvButton(
            text = "Detener",
            variant = TvButtonVariant.Secondary,
            contentPadding = PaddingValues(horizontal = 18.dp, vertical = 12.dp),
            focusScale = TvFullWidthFocusScale,
            onClick = onStop,
        )
    }
}
