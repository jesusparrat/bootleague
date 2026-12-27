package es.bootleague.tv.ui

import android.os.SystemClock
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Text
import es.bootleague.tv.domain.HealthTier
import es.bootleague.tv.domain.Source
import es.bootleague.tv.domain.SourceHealthLabel
import es.bootleague.tv.playback.PlaybackUiState
import es.bootleague.tv.playback.PlayerBackAction
import es.bootleague.tv.playback.PlayerHudState
import es.bootleague.tv.playback.PlayerHudStateMachine
import es.bootleague.tv.playback.TelemetryFormat
import es.bootleague.tv.ui.components.BootLeagueMark
import es.bootleague.tv.ui.components.TvButton
import es.bootleague.tv.ui.components.TvButtonVariant
import es.bootleague.tv.ui.components.TvChip
import es.bootleague.tv.ui.components.TvShape
import es.bootleague.tv.ui.components.rememberReducedMotion
import es.bootleague.tv.ui.theme.BootLeagueThemeTokens
import kotlinx.coroutines.delay

/**
 * Capa declarativa de HUD y control D-pad sobre [PlaybackUiState].
 * El ciclo de vida del motor [androidx.media3.exoplayer.ExoPlayer] y de la sesion
 * viven en [es.bootleague.tv.playback.PlaybackController] y [PlayerSurfaceHost].
 */
@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
fun PlayerScreen(
    state: PlaybackUiState,
    onSelectSource: (Source) -> Unit,
    onTryNextSource: () -> Unit,
    onTogglePlayPause: () -> Unit,
    onSetPlayWhenReady: (Boolean) -> Unit,
    onStopAndClose: () -> Unit,
) {
    val channel = state.channel ?: return
    val activeSource = state.source ?: return
    val sources = state.sources

    val palette = BootLeagueThemeTokens.palette
    val reducedMotion = rememberReducedMotion()
    val currentOnStopAndClose by rememberUpdatedState(onStopAndClose)

    val rootFocus = remember { FocusRequester() }
    val hudPrimaryFocus = remember { FocusRequester() }
    val sourcePickerFocus = remember { FocusRequester() }
    val rebufferNextSourceFocus = remember { FocusRequester() }

    var lastGeneration by remember { mutableLongStateOf(state.generation) }
    var hudState by remember {
        mutableStateOf(
            PlayerHudState(
                hudVisible = true,
                isBuffering = state.isBuffering,
                hasRenderedFirstFrame = state.hasRenderedFirstFrame,
                hasTerminalError = state.hasTerminalError,
                rebufferStartedAtMs = if (state.isBuffering && state.hasRenderedFirstFrame) {
                    SystemClock.elapsedRealtime()
                } else {
                    null
                },
            ),
        )
    }
    var consumeNextWakeKeyUp by remember { mutableStateOf(false) }

    val hasAlternativeSource = state.hasAlternativeSource

    // Sincroniza cambios de generacion (nuevo canal, failover o cambio manual de fuente)
    LaunchedEffect(state.generation) {
        if (state.generation != lastGeneration) {
            lastGeneration = state.generation
            hudState = PlayerHudStateMachine.onSourcePicked(hudState)
        }
    }

    LaunchedEffect(state.hasRenderedFirstFrame) {
        if (state.hasRenderedFirstFrame && !hudState.hasRenderedFirstFrame) {
            hudState = PlayerHudStateMachine.onFirstFrame(hudState)
        }
    }

    LaunchedEffect(state.isBuffering) {
        if (state.isBuffering != hudState.isBuffering) {
            hudState = PlayerHudStateMachine.onBufferingChanged(
                state = hudState,
                buffering = state.isBuffering,
                nowMs = SystemClock.elapsedRealtime(),
            )
        }
    }

    LaunchedEffect(state.hasTerminalError) {
        if (state.hasTerminalError && !hudState.hasTerminalError) {
            hudState = PlayerHudStateMachine.onTerminalError(hudState)
        }
    }

    // Auto-ocultado del HUD tras iniciar video (nunca oculta errores terminales)
    LaunchedEffect(
        hudState.autoHideToken,
        hudState.hudVisible,
        hudState.hasRenderedFirstFrame,
        hudState.sourcePickerOpen,
        hudState.hasTerminalError,
    ) {
        if (PlayerHudStateMachine.shouldAutoHide(hudState)) {
            delay(PlayerHudStateMachine.AUTO_HIDE_MS)
            hudState = PlayerHudStateMachine.onAutoHideTimeout(hudState)
        }
    }

    // Temporizador de 4,5 s para ofrecer "Probar siguiente fuente" en rebuffering prolongado.
    // Calcula el tiempo restante frente a SystemClock.elapsedRealtime() para no doblar la espera.
    LaunchedEffect(
        hudState.isBuffering,
        hudState.hasRenderedFirstFrame,
        hudState.rebufferStartedAtMs,
        activeSource.id,
        hasAlternativeSource,
    ) {
        val startedAt = hudState.rebufferStartedAtMs
        if (hudState.isBuffering && hudState.hasRenderedFirstFrame && hasAlternativeSource && startedAt != null) {
            val remaining = (
                PlayerHudStateMachine.NEXT_SOURCE_AFTER_MS -
                    (SystemClock.elapsedRealtime() - startedAt)
                ).coerceAtLeast(0L)
            if (remaining > 0L) {
                delay(remaining)
            }
            hudState = PlayerHudStateMachine.onRebufferElapsed(
                state = hudState,
                nowMs = SystemClock.elapsedRealtime(),
                hasAlternativeSource = hasAlternativeSource,
            )
        }
    }

    // Gestion explicita del foco entre video, HUD y selector de fuentes.
    LaunchedEffect(
        hudState.hudVisible,
        hudState.sourcePickerOpen,
        activeSource.id,
    ) {
        withFrameNanos { }
        when {
            hudState.hudVisible && hudState.sourcePickerOpen -> {
                runCatching { sourcePickerFocus.requestFocus() }
            }
            hudState.hudVisible -> {
                runCatching { hudPrimaryFocus.requestFocus() }
            }
            hudState.showNextSourceAction && hasAlternativeSource -> {
                runCatching { rebufferNextSourceFocus.requestFocus() }
            }
            else -> {
                runCatching { rootFocus.requestFocus() }
            }
        }
    }

    LaunchedEffect(
        hudState.showNextSourceAction,
        hudState.hudVisible,
        hasAlternativeSource,
    ) {
        if (!hudState.hudVisible && hudState.showNextSourceAction && hasAlternativeSource) {
            withFrameNanos { }
            runCatching { rebufferNextSourceFocus.requestFocus() }
        }
    }

    fun closePlayerCleanly() {
        consumeNextWakeKeyUp = false
        hudState = PlayerHudStateMachine.onStopOrExit(hudState)
        currentOnStopAndClose()
    }

    BackHandler {
        val (next, action) = PlayerHudStateMachine.onBackPressed(hudState)
        hudState = next
        if (action == PlayerBackAction.ExitPlayer) {
            closePlayerCleanly()
        }
    }

    val fadeDuration = if (reducedMotion) 0 else 180
    val telemetryLine = TelemetryFormat.format(state.telemetry)
    val showRebufferPill = PlayerHudStateMachine.shouldShowRebufferPill(hudState)

    Box(
        modifier = Modifier
            .fillMaxSize()
            .focusRequester(rootFocus)
            .focusable()
            .onPreviewKeyEvent { event ->
                val isSelectKey = event.key == Key.DirectionCenter ||
                    event.key == Key.Enter ||
                    event.key == Key.NumPadEnter

                if (event.type == KeyEventType.KeyUp && consumeNextWakeKeyUp && isSelectKey) {
                    consumeNextWakeKeyUp = false
                    return@onPreviewKeyEvent true
                }

                if (event.type == KeyEventType.KeyDown) {
                    if (event.key == Key.MediaPlayPause) {
                        onTogglePlayPause()
                        hudState = PlayerHudStateMachine.onDpadInteraction(hudState)
                        return@onPreviewKeyEvent true
                    }
                    if (event.key == Key.MediaPlay) {
                        onSetPlayWhenReady(true)
                        hudState = PlayerHudStateMachine.onDpadInteraction(hudState)
                        return@onPreviewKeyEvent true
                    }
                    if (event.key == Key.MediaPause) {
                        onSetPlayWhenReady(false)
                        hudState = PlayerHudStateMachine.onDpadInteraction(hudState)
                        return@onPreviewKeyEvent true
                    }
                    if (event.key == Key.MediaStop) {
                        closePlayerCleanly()
                        return@onPreviewKeyEvent true
                    }
                    if (event.key != Key.Back) {
                        val isWakeKey = isSelectKey ||
                            event.key == Key.DirectionUp ||
                            event.key == Key.DirectionDown ||
                            event.key == Key.DirectionLeft ||
                            event.key == Key.DirectionRight ||
                            event.key == Key.Menu ||
                            event.key == Key.Info
                        if (isWakeKey) {
                            // Si la pildora ofrece "Probar siguiente fuente" con el HUD oculto,
                            // dejar pasar OK/Enter para activar el boton enfocado sin taparlo.
                            if (!hudState.hudVisible && hudState.showNextSourceAction && hasAlternativeSource && isSelectKey) {
                                return@onPreviewKeyEvent false
                            }
                            val wasHidden = !hudState.hudVisible
                            hudState = PlayerHudStateMachine.onDpadInteraction(hudState)
                            if (wasHidden) {
                                if (isSelectKey) {
                                    consumeNextWakeKeyUp = true
                                }
                                return@onPreviewKeyEvent true
                            }
                        }
                    }
                }
                false
            },
    ) {
        // Pildora discreta de rebuffering (mantiene ultimo fotograma, visible con o sin HUD)
        AnimatedVisibility(
            visible = showRebufferPill,
            enter = fadeIn(animationSpec = tween(fadeDuration)),
            exit = fadeOut(animationSpec = tween(fadeDuration)),
            modifier = Modifier
                .align(Alignment.TopEnd)
                .padding(28.dp),
        ) {
            Row(
                modifier = Modifier
                    .clip(TvShape)
                    .background(palette.surface.copy(alpha = 0.92f))
                    .border(1.dp, palette.lineStrong, TvShape)
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                BootLeagueMark(
                    palette = palette,
                    barWidth = 3.dp,
                    barGap = 2.dp,
                    shortBarHeight = 8.dp,
                    tallBarHeight = 14.dp,
                )
                Text(
                    text = "Cargando señal...",
                    style = MaterialTheme.typography.bodySmall,
                    color = palette.ink,
                )
                if (hudState.showNextSourceAction && hasAlternativeSource) {
                    TvButton(
                        text = "Probar siguiente fuente",
                        variant = TvButtonVariant.Primary,
                        onClick = { onTryNextSource() },
                        modifier = Modifier.focusRequester(rebufferNextSourceFocus),
                    )
                }
            }
        }

        // HUD inferior que se oculta solo tras AUTO_HIDE_MS
        AnimatedVisibility(
            visible = hudState.hudVisible,
            enter = fadeIn(animationSpec = tween(fadeDuration)),
            exit = fadeOut(animationSpec = tween(fadeDuration)),
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .padding(horizontal = 36.dp, vertical = 28.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                // Selector de fuentes desplegable (solo si el usuario lo abre)
                if (hudState.sourcePickerOpen && sources.size > 1) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(TvShape)
                            .background(palette.surface.copy(alpha = 0.94f))
                            .border(1.dp, palette.lineStrong, TvShape)
                            .padding(horizontal = 18.dp, vertical = 12.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "Fuentes",
                            style = MaterialTheme.typography.labelLarge,
                            color = palette.ink2,
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        LazyRow(
                            modifier = Modifier.weight(1f),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            itemsIndexed(sources, key = { _, s -> s.id }) { index, source ->
                                val isSelected = source.id == activeSource.id
                                val health = SourceHealthLabel.format(source.health)
                                val labelBase = source.label ?: source.quality ?: "Alt"
                                val chipModifier = if (
                                    isSelected ||
                                    (index == 0 && sources.none { it.id == activeSource.id })
                                ) {
                                    Modifier.focusRequester(sourcePickerFocus)
                                } else {
                                    Modifier
                                }
                                TvChip(
                                    text = "$labelBase · ${health.label}",
                                    selected = isSelected,
                                    onClick = {
                                        if (isSelected && !state.hasTerminalError) {
                                            hudState = PlayerHudStateMachine.onToggleSourcePicker(hudState)
                                        } else {
                                            hudState = hudState.copy(sourcePickerOpen = false)
                                            onSelectSource(source)
                                        }
                                    },
                                    modifier = chipModifier,
                                )
                            }
                        }
                    }
                }

                // Barra principal compacta
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(TvShape)
                        .background(palette.surface.copy(alpha = 0.92f))
                        .border(1.dp, palette.lineStrong, TvShape)
                        .padding(horizontal = 24.dp, vertical = 16.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                        modifier = Modifier.weight(1f),
                    ) {
                        BootLeagueMark(
                            palette = palette,
                            barWidth = 4.dp,
                            barGap = 2.dp,
                            shortBarHeight = 10.dp,
                            tallBarHeight = 18.dp,
                        )
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            val sourceLabel = activeSource.label ?: activeSource.quality ?: "Fuente"
                            val health = SourceHealthLabel.format(activeSource.health)
                            val dotColor = when (health.tier) {
                                HealthTier.Ok -> palette.tierOk
                                HealthTier.Warn -> palette.tierWarn
                                HealthTier.Bad -> palette.tierBad
                                HealthTier.Idle -> palette.tierIdle
                            }
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Text(
                                    text = channel.name,
                                    style = MaterialTheme.typography.titleLarge,
                                    color = palette.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f, fill = false),
                                )
                                Box(
                                    modifier = Modifier
                                        .size(8.dp)
                                        .clip(TvShape)
                                        .background(dotColor),
                                )
                                Text(
                                    text = sourceLabel,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = palette.ink2,
                                )
                            }
                            val detailLine = if (telemetryLine.isNotEmpty()) {
                                "${state.statusMessage} · $telemetryLine"
                            } else {
                                state.statusMessage
                            }
                            Text(
                                text = detailLine,
                                style = MaterialTheme.typography.bodySmall,
                                color = palette.ink2,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }

                    Row(
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(start = 16.dp),
                    ) {
                        if (sources.size > 1) {
                            TvButton(
                                text = if (hudState.sourcePickerOpen) "Cerrar fuentes" else "Fuentes (${sources.size})",
                                variant = TvButtonVariant.Secondary,
                                selected = hudState.sourcePickerOpen,
                                onClick = {
                                    hudState = PlayerHudStateMachine.onToggleSourcePicker(hudState)
                                },
                                modifier = Modifier.focusRequester(hudPrimaryFocus),
                            )
                        }
                        TvButton(
                            text = if (hudState.hasRenderedFirstFrame) "Salir" else "Cancelar",
                            variant = TvButtonVariant.Secondary,
                            onClick = { closePlayerCleanly() },
                            modifier = if (sources.size <= 1) {
                                Modifier.focusRequester(hudPrimaryFocus)
                            } else {
                                Modifier
                            },
                        )
                    }
                }
            }
        }
    }
}
