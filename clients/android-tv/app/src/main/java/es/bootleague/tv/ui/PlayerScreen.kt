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
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Text
import es.bootleague.tv.domain.HealthTier
import es.bootleague.tv.domain.Source
import es.bootleague.tv.domain.SourceHealthLabel
import es.bootleague.tv.gateway.GatewayClient
import es.bootleague.tv.playback.PlaybackPhase
import es.bootleague.tv.playback.PlaybackUiState
import es.bootleague.tv.playback.PlayerBackAction
import es.bootleague.tv.playback.PlayerHudStateMachine
import es.bootleague.tv.playback.TelemetryFormat
import es.bootleague.tv.ui.components.BootLeagueMark
import es.bootleague.tv.ui.components.ChannelLogo
import es.bootleague.tv.ui.components.TvBadgeShape
import es.bootleague.tv.ui.components.TvButton
import es.bootleague.tv.ui.components.TvButtonVariant
import es.bootleague.tv.ui.components.TvChip
import es.bootleague.tv.ui.components.TvFullWidthFocusScale
import es.bootleague.tv.ui.components.TvShape
import es.bootleague.tv.ui.components.rememberReducedMotion
import es.bootleague.tv.ui.theme.BootLeagueThemeTokens
import kotlinx.coroutines.delay

/**
 * Capa declarativa de HUD y control D-pad sobre [PlaybackUiState].
 * El ciclo de vida del motor [androidx.media3.exoplayer.ExoPlayer] y de la sesión
 * viven en [es.bootleague.tv.playback.PlaybackController] y [PlayerSurfaceHost].
 *
 * Semántica de Atrás / Minimizar / Detener en Fire TV:
 * - Selector de fuentes abierto -> Atrás cierra el selector.
 * - HUD visible en directo -> Atrás oculta el HUD.
 * - HUD oculto en directo con audio -> Atrás minimiza a Home manteniendo la sesión activa
 *   y mostrando el chip de mini-reproductor con acceso directo a volver o detener.
 * - Antes del primer fotograma, en pausa silenciosa o con error terminal -> Atrás detiene
 *   la reproducción y libera la sesión remota para no dejar nunca streams silenciosos.
 * - "Minimizar" y "Detener" están siempre disponibles de forma explícita en la barra del HUD.
 */
@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
fun PlayerScreen(
    state: PlaybackUiState,
    client: GatewayClient? = null,
    isFavorite: Boolean = false,
    onToggleFavorite: () -> Unit = {},
    onSelectSource: (Source) -> Unit,
    onTryNextSource: () -> Unit,
    onTogglePlayPause: () -> Unit,
    onSetPlayWhenReady: (Boolean) -> Unit,
    onMinimizeToHome: () -> Unit = {},
    onStopAndClose: () -> Unit,
) {
    val channel = state.channel ?: return
    val activeSource = state.source ?: return
    val sources = state.sources

    val palette = BootLeagueThemeTokens.palette
    val reducedMotion = rememberReducedMotion()
    val currentOnMinimizeToHome by rememberUpdatedState(onMinimizeToHome)
    val currentOnStopAndClose by rememberUpdatedState(onStopAndClose)

    val rootFocus = remember { FocusRequester() }
    val hudPrimaryFocus = remember { FocusRequester() }
    val sourcePickerFocus = remember { FocusRequester() }
    val rebufferNextSourceFocus = remember { FocusRequester() }

    var lastGeneration by remember { mutableLongStateOf(state.generation) }
    var hudState by remember {
        mutableStateOf(
            PlayerHudStateMachine.fromPlaybackState(
                playback = state,
                nowMs = SystemClock.elapsedRealtime(),
            ),
        )
    }
    var consumeNextWakeKeyUp by remember { mutableStateOf(false) }

    val hasAlternativeSource = state.hasAlternativeSource

    // Sincroniza cambios de generación (nuevo canal, failover o cambio manual de fuente)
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

    LaunchedEffect(state.playWhenReady) {
        if (state.playWhenReady != hudState.playWhenReady) {
            hudState = PlayerHudStateMachine.onPlayWhenReadyChanged(
                state = hudState,
                playWhenReady = state.playWhenReady,
            )
        }
    }

    LaunchedEffect(state.hasTerminalError) {
        if (state.hasTerminalError && !hudState.hasTerminalError) {
            hudState = PlayerHudStateMachine.onTerminalError(hudState)
        }
    }

    // Auto-ocultado del HUD tras iniciar vídeo (nunca oculta en pausa ni en error terminal)
    LaunchedEffect(
        hudState.autoHideToken,
        hudState.hudVisible,
        hudState.hasRenderedFirstFrame,
        hudState.playWhenReady,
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

    val canMinimize = PlayerHudStateMachine.canMinimize(hudState)
    val hudFocusKey = PlayerHudStateMachine.hudFocusKey(
        state = hudState,
        activeSourceId = activeSource.id,
        hasAlternativeSource = hasAlternativeSource,
    )

    // Gestión explícita del foco entre vídeo, HUD, selector de fuentes y píldora de rebuffering.
    // Re-enfoca también al llegar el primer fotograma, al entrar en error terminal o cuando
    // aparece/desaparece la píldora de rebuffering con el HUD oculto (devolviendo foco a rootFocus).
    LaunchedEffect(hudFocusKey) {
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

    fun minimizeToHomeCleanly() {
        consumeNextWakeKeyUp = false
        currentOnMinimizeToHome()
    }

    fun closePlayerCleanly() {
        consumeNextWakeKeyUp = false
        hudState = PlayerHudStateMachine.onStopOrExit(hudState)
        currentOnStopAndClose()
    }

    BackHandler {
        val (next, action) = PlayerHudStateMachine.onBackPressed(hudState)
        hudState = next
        when (action) {
            PlayerBackAction.Consume -> Unit
            PlayerBackAction.MinimizeToHome -> minimizeToHomeCleanly()
            PlayerBackAction.ExitPlayer -> closePlayerCleanly()
        }
    }

    val fadeDuration = if (reducedMotion) 0 else 180
    val telemetryLine = TelemetryFormat.format(state.telemetry)
    val showRebufferPill = PlayerHudStateMachine.shouldShowRebufferPill(hudState)
    val activeSourceIndex = sources.indexOfFirst { it.id == activeSource.id }.coerceAtLeast(0)
    val activeHealth = SourceHealthLabel.format(activeSource.health)

    val phasePillLabel = when {
        state.hasTerminalError || state.phase == PlaybackPhase.Error -> "Sin señal"
        !state.playWhenReady && state.hasRenderedFirstFrame -> "En pausa"
        state.phase == PlaybackPhase.Playing && !state.isBuffering -> "En directo"
        state.hasRenderedFirstFrame && state.isBuffering -> "Cargando señal"
        else -> "Conectando"
    }
    val phaseAccentColor = when {
        state.hasTerminalError || state.phase == PlaybackPhase.Error -> palette.tierBad
        !state.playWhenReady && state.hasRenderedFirstFrame -> palette.tierIdle
        state.phase == PlaybackPhase.Playing && !state.isBuffering -> palette.tierOk
        else -> palette.tierWarn
    }
    val healthDotColor = when (activeHealth.tier) {
        HealthTier.Ok -> palette.tierOk
        HealthTier.Warn -> palette.tierWarn
        HealthTier.Bad -> palette.tierBad
        HealthTier.Idle -> palette.tierIdle
    }

    val hudActionPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp)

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
                            // Si la píldora ofrece "Probar siguiente fuente" con el HUD oculto,
                            // dejar pasar OK/Enter para activar el botón enfocado sin taparlo.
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
        // Capa hermana bajo los controles: solo recibe toques sobre el área de vídeo,
        // sin competir nunca con TvButton, TvChip ni la píldora de rebuffering.
        Box(
            modifier = Modifier
                .fillMaxSize()
                .pointerInput(Unit) {
                    detectTapGestures {
                        hudState = PlayerHudStateMachine.onPointerTap(hudState)
                    }
                },
        )

        // Píldora discreta de rebuffering (mantiene último fotograma, visible con o sin HUD)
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
                    .background(palette.surface.copy(alpha = 0.90f), TvShape)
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
                        contentPadding = hudActionPadding,
                        focusScale = TvFullWidthFocusScale,
                        onClick = { onTryNextSource() },
                        modifier = Modifier.focusRequester(rebufferNextSourceFocus),
                    )
                }
            }
        }

        // HUD inferior de consola sobre scrim oscuro funcional para legibilidad sobre el césped
        AnimatedVisibility(
            visible = hudState.hudVisible,
            enter = fadeIn(animationSpec = tween(fadeDuration)),
            exit = fadeOut(animationSpec = tween(fadeDuration)),
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth(),
        ) {
            Box(
                modifier = Modifier.fillMaxWidth(),
            ) {
                // Fondo y detector de toque hermanos del Column de controles: los toques en
                // huecos del HUD refrescan el auto-ocultado sin interceptar botones ni chips.
                Box(
                    modifier = Modifier
                        .matchParentSize()
                        .background(
                            Brush.verticalGradient(
                                colors = listOf(
                                    Color.Transparent,
                                    Color.Black.copy(alpha = 0.50f),
                                    Color.Black.copy(alpha = 0.84f),
                                ),
                            ),
                        )
                        .pointerInput(Unit) {
                            detectTapGestures {
                                hudState = PlayerHudStateMachine.onDpadInteraction(hudState)
                            }
                        },
                )
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 36.dp, end = 36.dp, top = 48.dp, bottom = 26.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                // Selector rápido de fuentes desplegable (sin clip en el contenedor para no recortar 1.015f)
                if (hudState.sourcePickerOpen && sources.size > 1) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(palette.surface.copy(alpha = 0.90f), TvShape)
                            .border(1.dp, palette.lineStrong, TvShape)
                            .padding(horizontal = 18.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = "Fuentes",
                                style = MaterialTheme.typography.labelLarge,
                                color = palette.ink,
                            )
                            Text(
                                text = "${activeSourceIndex + 1}/${sources.size}",
                                style = MaterialTheme.typography.bodySmall,
                                color = palette.ink3,
                            )
                        }
                        Spacer(modifier = Modifier.width(4.dp))
                        LazyRow(
                            modifier = Modifier.weight(1f),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            itemsIndexed(sources, key = { _, s -> s.id }) { index, source ->
                                val isSelected = source.id == activeSource.id
                                val health = SourceHealthLabel.format(source.health)
                                val labelBase = source.label?.takeIf { it.isNotBlank() }
                                    ?: source.quality?.takeIf { it.isNotBlank() }
                                    ?: "Fuente ${index + 1}"
                                val qualitySuffix = source.quality
                                    ?.takeIf { it.isNotBlank() && !it.equals(labelBase, ignoreCase = true) }
                                val chipText = buildString {
                                    append(labelBase)
                                    if (qualitySuffix != null) {
                                        append(" · ")
                                        append(qualitySuffix)
                                    }
                                    append(" · ")
                                    append(health.label)
                                }
                                val chipModifier = if (
                                    isSelected ||
                                    (index == 0 && sources.none { it.id == activeSource.id })
                                ) {
                                    Modifier.focusRequester(sourcePickerFocus)
                                } else {
                                    Modifier
                                }
                                TvChip(
                                    text = chipText,
                                    selected = isSelected,
                                    focusScale = TvFullWidthFocusScale,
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

                // Consola principal de canal, señal/fuente y controles explícitos
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(palette.surface.copy(alpha = 0.90f), TvShape)
                        .border(1.dp, palette.lineStrong, TvShape),
                ) {
                    // Filete superior de estado real de la emisión
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(2.dp)
                            .background(phaseAccentColor),
                    )

                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 20.dp, vertical = 14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        // Fila superior: identidad del canal + píldora de señal/fuente
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Row(
                                modifier = Modifier.weight(1f),
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                if (!channel.logoUrl.isNullOrBlank()) {
                                    ChannelLogo(
                                        channelName = channel.name,
                                        logoUrl = channel.logoUrl,
                                        client = client,
                                        size = 38.dp,
                                    )
                                } else {
                                    BootLeagueMark(
                                        palette = palette,
                                        barWidth = 4.dp,
                                        barGap = 2.dp,
                                        shortBarHeight = 10.dp,
                                        tallBarHeight = 18.dp,
                                    )
                                }

                                Row(
                                    modifier = Modifier.weight(1f),
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = channel.name,
                                        style = MaterialTheme.typography.titleLarge,
                                        color = palette.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f, fill = false),
                                    )
                                    Row(
                                        modifier = Modifier
                                            .clip(TvBadgeShape)
                                            .background(palette.bg.copy(alpha = 0.72f))
                                            .border(1.dp, phaseAccentColor.copy(alpha = 0.75f), TvBadgeShape)
                                            .padding(horizontal = 8.dp, vertical = 3.dp),
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Box(
                                            modifier = Modifier
                                                .size(7.dp)
                                                .clip(TvShape)
                                                .background(phaseAccentColor),
                                        )
                                        Text(
                                            text = phasePillLabel,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = palette.ink,
                                            maxLines = 1,
                                        )
                                    }
                                    val groupLabel = channel.group.trim()
                                    if (groupLabel.isNotEmpty()) {
                                        Text(
                                            text = groupLabel,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = palette.ink3,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                            }

                            // Píldora de señal y fuente activa (solo datos reales)
                            val sourceLabel = activeSource.label?.takeIf { it.isNotBlank() }
                                ?: activeSource.quality?.takeIf { it.isNotBlank() }
                                ?: "Fuente ${activeSourceIndex + 1}"
                            val sourceQuality = activeSource.quality
                                ?.takeIf { it.isNotBlank() && !it.equals(sourceLabel, ignoreCase = true) }
                            val signalPillParts = buildList {
                                add(sourceLabel)
                                if (sourceQuality != null) add(sourceQuality)
                                add(activeHealth.label)
                                if (sources.size > 1) add("${activeSourceIndex + 1}/${sources.size}")
                            }
                            Row(
                                modifier = Modifier
                                    .padding(start = 12.dp)
                                    .clip(TvBadgeShape)
                                    .background(palette.bg.copy(alpha = 0.65f))
                                    .border(1.dp, palette.lineStrong, TvBadgeShape)
                                    .padding(horizontal = 10.dp, vertical = 5.dp),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(8.dp)
                                        .clip(TvShape)
                                        .background(healthDotColor),
                                )
                                Text(
                                    text = signalPillParts.joinToString(" · "),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = palette.ink2,
                                    maxLines = 1,
                                )
                            }
                        }

                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(1.dp)
                                .background(palette.line),
                        )

                        // Fila inferior: telemetría real + botones de control (sin recorte a 1.015f)
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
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
                                modifier = Modifier
                                    .weight(1f)
                                    .padding(end = 14.dp),
                            )

                            Row(
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                if (canMinimize) {
                                    val playPauseGetsPrimary = !state.playWhenReady || sources.size <= 1
                                    TvButton(
                                        text = if (state.playWhenReady) "Pausar" else "Reanudar",
                                        variant = if (state.playWhenReady) {
                                            TvButtonVariant.Secondary
                                        } else {
                                            TvButtonVariant.Primary
                                        },
                                        contentPadding = hudActionPadding,
                                        focusScale = TvFullWidthFocusScale,
                                        onClick = {
                                            onTogglePlayPause()
                                            hudState = PlayerHudStateMachine.onDpadInteraction(hudState)
                                        },
                                        modifier = if (playPauseGetsPrimary) {
                                            Modifier.focusRequester(hudPrimaryFocus)
                                        } else {
                                            Modifier
                                        },
                                    )
                                    if (sources.size > 1) {
                                        TvButton(
                                            text = if (hudState.sourcePickerOpen) {
                                                "Cerrar fuentes"
                                            } else {
                                                "Fuentes (${sources.size})"
                                            },
                                            variant = TvButtonVariant.Secondary,
                                            selected = hudState.sourcePickerOpen,
                                            contentPadding = hudActionPadding,
                                            focusScale = TvFullWidthFocusScale,
                                            onClick = {
                                                hudState = PlayerHudStateMachine.onToggleSourcePicker(hudState)
                                            },
                                            modifier = if (!playPauseGetsPrimary) {
                                                Modifier.focusRequester(hudPrimaryFocus)
                                            } else {
                                                Modifier
                                            },
                                        )
                                    }
                                    TvButton(
                                        text = if (isFavorite) "★ Favorito" else "☆ Favorito",
                                        variant = TvButtonVariant.Secondary,
                                        selected = isFavorite,
                                        contentPadding = hudActionPadding,
                                        focusScale = TvFullWidthFocusScale,
                                        onClick = {
                                            onToggleFavorite()
                                            hudState = PlayerHudStateMachine.onDpadInteraction(hudState)
                                        },
                                    )
                                    TvButton(
                                        text = "Minimizar",
                                        variant = TvButtonVariant.Secondary,
                                        contentPadding = hudActionPadding,
                                        focusScale = TvFullWidthFocusScale,
                                        onClick = { minimizeToHomeCleanly() },
                                    )
                                    TvButton(
                                        text = "Detener",
                                        variant = TvButtonVariant.Secondary,
                                        contentPadding = hudActionPadding,
                                        focusScale = TvFullWidthFocusScale,
                                        onClick = { closePlayerCleanly() },
                                    )
                                } else {
                                    val showRetryNext = hudState.hasTerminalError && hasAlternativeSource
                                    if (showRetryNext) {
                                        TvButton(
                                            text = "Probar siguiente fuente",
                                            variant = TvButtonVariant.Primary,
                                            contentPadding = hudActionPadding,
                                            focusScale = TvFullWidthFocusScale,
                                            onClick = { onTryNextSource() },
                                            modifier = Modifier.focusRequester(hudPrimaryFocus),
                                        )
                                    }
                                    if (sources.size > 1) {
                                        TvButton(
                                            text = if (hudState.sourcePickerOpen) {
                                                "Cerrar fuentes"
                                            } else {
                                                "Fuentes (${sources.size})"
                                            },
                                            variant = TvButtonVariant.Secondary,
                                            selected = hudState.sourcePickerOpen,
                                            contentPadding = hudActionPadding,
                                            focusScale = TvFullWidthFocusScale,
                                            onClick = {
                                                hudState = PlayerHudStateMachine.onToggleSourcePicker(hudState)
                                            },
                                            modifier = if (!showRetryNext) {
                                                Modifier.focusRequester(hudPrimaryFocus)
                                            } else {
                                                Modifier
                                            },
                                        )
                                    }
                                    TvButton(
                                        text = if (isFavorite) "★ Favorito" else "☆ Favorito",
                                        variant = TvButtonVariant.Secondary,
                                        selected = isFavorite,
                                        contentPadding = hudActionPadding,
                                        focusScale = TvFullWidthFocusScale,
                                        onClick = {
                                            onToggleFavorite()
                                            hudState = PlayerHudStateMachine.onDpadInteraction(hudState)
                                        },
                                    )
                                    TvButton(
                                        text = if (hudState.hasTerminalError) "Detener" else "Cancelar",
                                        variant = TvButtonVariant.Secondary,
                                        contentPadding = hudActionPadding,
                                        focusScale = TvFullWidthFocusScale,
                                        onClick = { closePlayerCleanly() },
                                        modifier = if (!showRetryNext && sources.size <= 1) {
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
            }
        }
    }
}
