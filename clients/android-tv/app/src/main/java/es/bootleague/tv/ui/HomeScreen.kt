package es.bootleague.tv.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Text
import es.bootleague.tv.AppViewModel
import es.bootleague.tv.HomeFocusResolver
import es.bootleague.tv.HomeFocusTarget
import es.bootleague.tv.HomeTab
import es.bootleague.tv.HomeUi
import es.bootleague.tv.domain.AgendaEvent
import es.bootleague.tv.domain.AgendaEventTemporalStatus
import es.bootleague.tv.domain.Channel
import es.bootleague.tv.domain.EventAgendaFormat
import es.bootleague.tv.domain.MadridServiceDay
import es.bootleague.tv.domain.SignalSegment
import es.bootleague.tv.domain.SourceHealth
import es.bootleague.tv.domain.SourceHealthLabel
import es.bootleague.tv.gateway.GatewayClient
import es.bootleague.tv.ui.components.BootLeagueMark
import es.bootleague.tv.ui.components.ChannelLogo
import es.bootleague.tv.ui.components.MiniPlayerHeaderBar
import es.bootleague.tv.ui.components.TvButton
import es.bootleague.tv.ui.components.TvButtonVariant
import es.bootleague.tv.ui.components.TvCard
import es.bootleague.tv.ui.components.TvChip
import es.bootleague.tv.ui.components.TvFocusOffset
import es.bootleague.tv.ui.components.TvFullWidthFocusScale
import es.bootleague.tv.ui.components.TvShape
import es.bootleague.tv.ui.theme.BootLeagueThemeTokens
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant

private const val AGENDA_CLOCK_REFRESH_MS = 60_000L

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
fun HomeScreen(
    ui: HomeUi,
    client: GatewayClient?,
    groups: List<String>,
    groupCounts: Map<String, Int>,
    channels: List<AppViewModel.ChannelRow>,
    lastFocusTarget: HomeFocusTarget?,
    miniPlayer: HomeMiniPlayerModel? = null,
    onExpandMiniPlayer: () -> Unit = {},
    onStopMiniPlayer: () -> Unit = {},
    onTab: (HomeTab) -> Unit,
    onGroup: (String) -> Unit,
    onSelectAgendaSport: (String) -> Unit = {},
    onToggleShowFinished: () -> Unit = {},
    onToggleFavorite: (String) -> Unit = {},
    onToggleEditingFavorites: () -> Unit = {},
    onExitEditingFavorites: () -> Unit = {},
    onPlayChannel: (Channel) -> Unit,
    onPlayEventChannel: (AgendaEvent, Channel) -> Unit,
    onOpenSettings: () -> Unit,
    matchedChannels: (AgendaEvent) -> List<Channel>,
    onReload: () -> Unit,
    onResumeRefresh: () -> Unit = {},
) {
    val palette = BootLeagueThemeTokens.palette
    val lifecycleOwner = LocalLifecycleOwner.current
    val currentOnResumeRefresh = rememberUpdatedState(onResumeRefresh)
    val errorRetryFocus = remember { FocusRequester() }
    val fallbackHeaderFocus = remember { FocusRequester() }
    val isMiniPlayerVisible = miniPlayer != null
    val currentMiniPlayerVisible by rememberUpdatedState(isMiniPlayerVisible)
    var previousMiniPlayerVisible by remember { mutableStateOf(isMiniPlayerVisible) }
    var focusWasInMiniPlayer by remember { mutableStateOf(false) }

    // Seguridad de foco D-pad: si el mini-reproductor desaparece mientras tenía el foco
    // (pulsar Detener, tecla Stop o error de red), mover el foco a la pestaña activa de
    // la cabecera en el siguiente frame. Nunca roba el foco al aparecer ni en ticks de reloj.
    LaunchedEffect(isMiniPlayerVisible) {
        val shouldRestore = HomeMiniPlayerFocusPolicy.shouldRestoreFallbackFocus(
            wasVisible = previousMiniPlayerVisible,
            isVisible = isMiniPlayerVisible,
            hadFocus = focusWasInMiniPlayer,
        )
        previousMiniPlayerVisible = isMiniPlayerVisible
        if (shouldRestore) {
            focusWasInMiniPlayer = false
            withFrameNanos { }
            runCatching { fallbackHeaderFocus.requestFocus() }
        } else if (!isMiniPlayerVisible) {
            focusWasInMiniPlayer = false
        }
    }

    // Atrás sale primero del modo de edición de favoritos; desde Agenda vuelve a Canales;
    // desde un grupo filtrado vuelve a "Todos".
    BackHandler(
        enabled = ui.editingFavorites || ui.selectedTab == HomeTab.Agenda || ui.selectedGroup != "Todos",
    ) {
        when {
            ui.editingFavorites -> onExitEditingFavorites()
            ui.selectedTab == HomeTab.Agenda -> onTab(HomeTab.Channels)
            ui.selectedGroup != "Todos" -> onGroup("Todos")
        }
    }

    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_START) {
                currentOnResumeRefresh.value()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
        }
    }

    LaunchedEffect(ui.error) {
        if (ui.error != null) {
            withFrameNanos { }
            runCatching { errorRetryFocus.requestFocus() }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(palette.bg)
            .padding(horizontal = 48.dp, vertical = 28.dp),
    ) {
        // Cabecera limpia con marca dinámica de 5 barras y navegación TV
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(bottom = 18.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                BootLeagueMark(palette = palette)
                Text(
                    text = "BootLeague",
                    style = MaterialTheme.typography.headlineSmall,
                    color = palette.ink,
                )
            }

            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TvChip(
                    text = "Canales",
                    selected = ui.selectedTab == HomeTab.Channels,
                    onClick = { onTab(HomeTab.Channels) },
                    modifier = if (ui.selectedTab == HomeTab.Channels) {
                        Modifier.focusRequester(fallbackHeaderFocus)
                    } else {
                        Modifier
                    },
                )
                TvChip(
                    text = "Agenda",
                    selected = ui.selectedTab == HomeTab.Agenda,
                    onClick = { onTab(HomeTab.Agenda) },
                    modifier = if (ui.selectedTab == HomeTab.Agenda) {
                        Modifier.focusRequester(fallbackHeaderFocus)
                    } else {
                        Modifier
                    },
                )
                Spacer(modifier = Modifier.width(8.dp))
                TvButton(
                    text = "Actualizar",
                    variant = TvButtonVariant.Secondary,
                    enabled = !ui.loading,
                    onClick = onReload,
                )
                TvButton(
                    text = "Ajustes",
                    variant = TvButtonVariant.Secondary,
                    onClick = onOpenSettings,
                )
            }
        }

        if (miniPlayer != null) {
            MiniPlayerHeaderBar(
                model = miniPlayer,
                client = client,
                onExpand = onExpandMiniPlayer,
                onStop = {
                    focusWasInMiniPlayer = true
                    onStopMiniPlayer()
                },
                onFocusPresenceChanged = { hasFocus ->
                    focusWasInMiniPlayer = HomeMiniPlayerFocusPolicy.nextTrackedFocus(
                        isVisible = currentMiniPlayerVisible,
                        currentHasFocus = hasFocus,
                        previousHadFocus = focusWasInMiniPlayer,
                    )
                },
                modifier = Modifier.padding(bottom = 12.dp),
            )
        }

        // Separador decorativo
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(1.dp)
                .background(palette.line),
        )

        when {
            ui.loading && ui.catalog == null -> {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(top = 24.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    Text(
                        text = "Cargando canales...",
                        style = MaterialTheme.typography.titleMedium,
                        color = palette.ink2,
                    )
                    repeat(2) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(16.dp),
                        ) {
                            repeat(3) {
                                Box(
                                    modifier = Modifier
                                        .weight(1f)
                                        .height(104.dp)
                                        .clip(TvShape)
                                        .background(palette.surface)
                                        .border(1.dp, palette.line, TvShape),
                                )
                            }
                        }
                    }
                }
            }
            ui.error != null -> {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 36.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    Text(
                        text = "No se ha podido cargar el catálogo",
                        style = MaterialTheme.typography.titleLarge,
                        color = palette.ink,
                    )
                    Text(
                        text = ui.error,
                        style = MaterialTheme.typography.bodyLarge,
                        color = palette.ink2,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        TvButton(
                            text = "Reintentar",
                            variant = TvButtonVariant.Primary,
                            onClick = onReload,
                            modifier = Modifier.focusRequester(errorRetryFocus),
                        )
                        TvButton(
                            text = "Ajustes",
                            variant = TvButtonVariant.Secondary,
                            onClick = onOpenSettings,
                        )
                    }
                }
            }
            ui.selectedTab == HomeTab.Agenda -> {
                AgendaTab(
                    events = ui.events,
                    selectedSport = ui.selectedAgendaSport,
                    onSelectSport = onSelectAgendaSport,
                    showFinished = ui.showFinishedEvents,
                    onToggleShowFinished = onToggleShowFinished,
                    lastFocusTarget = lastFocusTarget,
                    matchedChannels = matchedChannels,
                    onPlayEventChannel = onPlayEventChannel,
                )
            }
            else -> {
                ChannelsTab(
                    client = client,
                    groups = groups,
                    groupCounts = groupCounts,
                    selectedGroup = ui.selectedGroup,
                    channels = channels,
                    favoriteChannelIds = ui.favoriteChannelIds,
                    editingFavorites = ui.editingFavorites,
                    activePlayingChannelId = miniPlayer?.channelId,
                    lastFocusTarget = lastFocusTarget,
                    onGroup = onGroup,
                    onToggleFavorite = onToggleFavorite,
                    onToggleEditingFavorites = onToggleEditingFavorites,
                    onPlayChannel = onPlayChannel,
                )
            }
        }
    }
}

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
private fun ChannelsTab(
    client: GatewayClient?,
    groups: List<String>,
    groupCounts: Map<String, Int>,
    selectedGroup: String,
    channels: List<AppViewModel.ChannelRow>,
    favoriteChannelIds: Set<String>,
    editingFavorites: Boolean,
    activePlayingChannelId: String?,
    lastFocusTarget: HomeFocusTarget?,
    onGroup: (String) -> Unit,
    onToggleFavorite: (String) -> Unit,
    onToggleEditingFavorites: () -> Unit,
    onPlayChannel: (Channel) -> Unit,
) {
    val palette = BootLeagueThemeTokens.palette
    val listState = rememberLazyListState()
    val gridState = rememberLazyGridState()
    val scope = rememberCoroutineScope()
    val targetChannelFocus = remember { FocusRequester() }
    val targetChannelId = remember(channels, lastFocusTarget) {
        HomeFocusResolver.resolveChannelId(channels, lastFocusTarget)
    }

    LaunchedEffect(selectedGroup, groups) {
        val selectedIndex = groups.indexOf(selectedGroup)
        if (selectedIndex >= 0) {
            listState.animateScrollToItem(selectedIndex)
        }
    }

    // Foco inicial en la primera tarjeta de canal o restauración al canal de origen al volver
    LaunchedEffect(targetChannelId, channels.size) {
        if (targetChannelId != null) {
            val targetIndex = channels.indexOfFirst { it.channel.id == targetChannelId }
            if (targetIndex >= 0) {
                gridState.scrollToItem(targetIndex)
                withFrameNanos { }
                runCatching { targetChannelFocus.requestFocus() }
            }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(top = 20.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            LazyRow(
                state = listState,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                modifier = Modifier.weight(1f),
            ) {
                itemsIndexed(groups, key = { _, group -> group }) { index, group ->
                    val selected = group == selectedGroup
                    val count = groupCounts[group]
                    val chipLabel = if (count != null) "$group ($count)" else group
                    TvChip(
                        text = chipLabel,
                        selected = selected,
                        onClick = { onGroup(group) },
                        onFocusChanged = { isFocused ->
                            if (isFocused) {
                                scope.launch {
                                    listState.animateScrollToItem(index)
                                }
                            }
                        },
                    )
                }
            }
            TvChip(
                text = if (editingFavorites) "Listo favoritos" else "Fijar favoritos",
                selected = editingFavorites,
                onClick = onToggleEditingFavorites,
            )
        }

        if (editingFavorites) {
            Text(
                text = "Pulsa OK en un canal para marcarlo o quitarlo de favoritos. Pulsa Atrás al terminar.",
                style = MaterialTheme.typography.bodySmall,
                color = palette.primary,
                modifier = Modifier.padding(start = 8.dp, top = 8.dp),
            )
        }

        if (channels.isEmpty()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 36.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = "Sin canales en este grupo.",
                    style = MaterialTheme.typography.titleMedium,
                    color = palette.ink,
                )
                Text(
                    text = "Elige otro grupo o añade canales desde la web de BootLeague.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = palette.ink2,
                )
            }
        } else {
            LazyVerticalGrid(
                columns = GridCells.Adaptive(minSize = 260.dp),
                state = gridState,
                modifier = Modifier
                    .fillMaxSize()
                    .padding(top = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                contentPadding = PaddingValues(start = 8.dp, top = 8.dp, end = 8.dp, bottom = 24.dp),
            ) {
                items(channels, key = { it.channel.id }) { row ->
                    val aggregatedHealth = SourceHealthLabel.aggregateChannelHealth(row.sources)
                    val isFavorite = favoriteChannelIds.contains(row.channel.id)
                    val isPlayingNow = row.channel.id == activePlayingChannelId
                    val cardModifier = if (row.channel.id == targetChannelId) {
                        Modifier
                            .fillMaxWidth()
                            .focusRequester(targetChannelFocus)
                    } else {
                        Modifier.fillMaxWidth()
                    }
                    TvCard(
                        onClick = {
                            if (editingFavorites) {
                                onToggleFavorite(row.channel.id)
                            } else {
                                onPlayChannel(row.channel)
                            }
                        },
                        onLongClick = { onToggleFavorite(row.channel.id) },
                        selected = isFavorite,
                        modifier = cardModifier,
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            ChannelLogo(
                                channelName = row.channel.name,
                                logoUrl = row.channel.logoUrl,
                                client = client,
                            )
                            Column(
                                modifier = Modifier.weight(1f),
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = row.channel.name,
                                        style = MaterialTheme.typography.titleMedium,
                                        color = palette.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    if (isPlayingNow) {
                                        Text(
                                            text = "En emisión",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = palette.onPrimary,
                                            maxLines = 1,
                                            modifier = Modifier
                                                .padding(start = 8.dp)
                                                .clip(TvShape)
                                                .background(palette.primary)
                                                .padding(horizontal = 7.dp, vertical = 2.dp),
                                        )
                                    }
                                    if (isFavorite) {
                                        Text(
                                            text = "★",
                                            style = MaterialTheme.typography.labelMedium,
                                            color = palette.onPrimary,
                                            modifier = Modifier
                                                .padding(start = 8.dp)
                                                .clip(TvShape)
                                                .background(palette.primary)
                                                .padding(horizontal = 7.dp, vertical = 2.dp),
                                        )
                                    }
                                }
                                val sourceCountLabel = if (row.sources.size == 1) {
                                    "1 fuente"
                                } else {
                                    "${row.sources.size} fuentes"
                                }
                                val groupName = row.channel.group.trim()
                                val metaParts = buildList {
                                    if (isFavorite) add("Favorito")
                                    if (groupName.isNotEmpty()) add(groupName)
                                    add(sourceCountLabel)
                                }
                                val quality = row.primary.quality
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = metaParts.joinToString(" · "),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = palette.ink2,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    if (!quality.isNullOrBlank()) {
                                        Text(
                                            text = quality,
                                            style = MaterialTheme.typography.labelMedium,
                                            color = palette.primary,
                                            maxLines = 1,
                                            modifier = Modifier
                                                .clip(TvShape)
                                                .border(1.dp, palette.lineStrong, TvShape)
                                                .padding(horizontal = 8.dp, vertical = 2.dp),
                                        )
                                    }
                                }
                            }
                        }

                        Spacer(modifier = Modifier.height(12.dp))

                        SignalBarIndicator(health = aggregatedHealth)
                    }
                }
            }
        }
    }
}

@Composable
private fun SignalBarIndicator(health: SourceHealth) {
    val palette = BootLeagueThemeTokens.palette
    val segments = remember(health) { SourceHealthLabel.signalBarSegments(health) }
    val badge = remember(health) { SourceHealthLabel.format(health) }

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(3.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            segments.forEach { segment ->
                val color = when (segment) {
                    SignalSegment.Ok -> palette.tierOk
                    SignalSegment.Fail -> palette.tierBad
                    SignalSegment.Unchecked -> palette.tierIdle.copy(alpha = 0.35f)
                }
                Box(
                    modifier = Modifier
                        .width(10.dp)
                        .height(6.dp)
                        .clip(TvShape)
                        .background(color),
                )
            }
        }
        Text(
            text = badge.label,
            style = MaterialTheme.typography.bodySmall,
            color = palette.ink2,
        )
    }
}

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
private fun AgendaTab(
    events: List<AgendaEvent>,
    selectedSport: String,
    onSelectSport: (String) -> Unit,
    showFinished: Boolean,
    onToggleShowFinished: () -> Unit,
    lastFocusTarget: HomeFocusTarget?,
    matchedChannels: (AgendaEvent) -> List<Channel>,
    onPlayEventChannel: (AgendaEvent, Channel) -> Unit,
) {
    val palette = BootLeagueThemeTokens.palette
    var now by remember { mutableStateOf(Instant.now()) }

    // Refresco local del reloj cada 60 s mientras la pestaña Agenda está visible,
    // sin volver a pedir el catálogo ni los eventos al gateway.
    LaunchedEffect(Unit) {
        while (true) {
            delay(AGENDA_CLOCK_REFRESH_MS)
            now = Instant.now()
        }
    }

    if (events.isEmpty()) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 36.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "No hay eventos en la agenda.",
                style = MaterialTheme.typography.titleMedium,
                color = palette.ink,
            )
            Text(
                text = "Cuando se añadan partidos al servidor aparecerán aquí en hora de Madrid.",
                style = MaterialTheme.typography.bodyMedium,
                color = palette.ink2,
            )
        }
        return
    }

    val availableSports = remember(events) {
        AgendaListModel.availableSports(events)
    }
    val sportFilteredEvents = remember(events, selectedSport) {
        AgendaListModel.filterBySport(events, selectedSport)
    }
    val visibleEvents = remember(sportFilteredEvents, now, showFinished) {
        MadridServiceDay.filterVisibleAgendaEvents(
            events = sportFilteredEvents,
            now = now,
            showFinished = showFinished,
        )
    }
    val grouped = remember(visibleEvents, now) {
        MadridServiceDay.groupEvents(visibleEvents, now = now)
    }
    val agendaRows = remember(grouped, matchedChannels) {
        AgendaListModel.buildRows(grouped, matchedChannels)
    }
    val currentAgendaRows by rememberUpdatedState(agendaRows)
    val agendaListState = rememberLazyListState()
    val sportChipListState = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val targetAgendaFocus = remember { FocusRequester() }
    val eventFocusRequesters = remember { mutableMapOf<String, FocusRequester>() }
    val pickerPrimaryFocus = remember { FocusRequester() }
    val targetEventId = remember(agendaRows, lastFocusTarget) {
        AgendaListModel.resolveTargetEventId(agendaRows, lastFocusTarget)
    }
    val hasActionableFocusTarget = remember(agendaRows, lastFocusTarget) {
        AgendaListModel.planFocusScroll(agendaRows, lastFocusTarget) != null
    }
    var restoredTarget by remember { mutableStateOf<HomeFocusTarget?>(null) }
    var didInitialFocus by remember { mutableStateOf(false) }
    var pickerState by remember { mutableStateOf(AgendaChannelPickerState()) }

    val activePickerRow = remember(pickerState.eventId, agendaRows) {
        val activeId = pickerState.eventId ?: return@remember null
        agendaRows
            .filterIsInstance<AgendaListRow.EventRow>()
            .firstOrNull { it.item.event.id == activeId && it.matches.size > 1 }
    }

    LaunchedEffect(agendaRows) {
        val reconciled = AgendaChannelPickerStateMachine.reconcile(pickerState, agendaRows)
        if (reconciled != pickerState) {
            pickerState = reconciled
        }
    }

    LaunchedEffect(activePickerRow?.item?.event?.id) {
        if (activePickerRow != null) {
            withFrameNanos { }
            runCatching { pickerPrimaryFocus.requestFocus() }
        }
    }

    LaunchedEffect(pickerState.restoreFocusEventId) {
        val restoreId = pickerState.restoreFocusEventId ?: return@LaunchedEffect
        val requester = if (restoreId == targetEventId) targetAgendaFocus else eventFocusRequesters[restoreId]
        withFrameNanos { }
        if (requester != null) {
            runCatching { requester.requestFocus() }
        }
        pickerState = AgendaChannelPickerStateMachine.consumeFocusRestore(pickerState)
    }

    BackHandler(enabled = activePickerRow != null) {
        pickerState = AgendaChannelPickerStateMachine.dismiss(pickerState)
    }

    // Restauración de foco al volver del reproductor o al entrar en Agenda desde otro tab.
    // Reacciona si cambia `lastFocusTarget` o si la disponibilidad de un objetivo accionable
    // pasa de false a true, pero no depende de `now`, `visibleEvents` ni `grouped.size`, y
    // `shouldRestoreFocus` impide robar el foco una vez completado el foco inicial.
    LaunchedEffect(lastFocusTarget, hasActionableFocusTarget) {
        if (!AgendaListModel.shouldRestoreFocus(lastFocusTarget, restoredTarget, didInitialFocus)) {
            return@LaunchedEffect
        }

        val plan = AgendaListModel.planFocusScroll(currentAgendaRows, lastFocusTarget) ?: return@LaunchedEffect
        agendaListState.scrollToItem(plan.scrollIndex)
        withFrameNanos { }
        runCatching { targetAgendaFocus.requestFocus() }
        if (lastFocusTarget is HomeFocusTarget.AgendaEventChannel) {
            restoredTarget = lastFocusTarget
        }
        didInitialFocus = true
    }

    Box(modifier = Modifier.fillMaxSize()) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(top = 16.dp),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                LazyRow(
                    state = sportChipListState,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    contentPadding = PaddingValues(horizontal = 4.dp, vertical = 2.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    itemsIndexed(availableSports, key = { _, sport -> sport }) { index, sport ->
                        TvChip(
                            text = AgendaListModel.sportLabel(sport),
                            selected = sport == selectedSport,
                            onClick = { onSelectSport(sport) },
                            onFocusChanged = { isFocused ->
                                if (isFocused) {
                                    scope.launch {
                                        sportChipListState.animateScrollToItem(index)
                                    }
                                }
                            },
                        )
                    }
                }
                val countLabel = if (visibleEvents.size == 1) {
                    "1 evento"
                } else {
                    "${visibleEvents.size} eventos"
                }
                Text(
                    text = countLabel,
                    style = MaterialTheme.typography.bodyMedium,
                    color = palette.ink2,
                    maxLines = 1,
                )
                TvChip(
                    text = "Ver terminados",
                    selected = showFinished,
                    onClick = onToggleShowFinished,
                )
            }

            if (visibleEvents.isEmpty()) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 24.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    val emptyTitle = if (sportFilteredEvents.isEmpty()) {
                        "No hay eventos para este deporte."
                    } else {
                        "No hay eventos próximos ni en directo."
                    }
                    val emptySubtitle = if (sportFilteredEvents.isEmpty()) {
                        "Elige otro deporte o pulsa «Todos» para ver la agenda completa."
                    } else {
                        "Activa «Ver terminados» para consultar los eventos anteriores."
                    }
                    Text(
                        text = emptyTitle,
                        style = MaterialTheme.typography.titleMedium,
                        color = palette.ink,
                    )
                    Text(
                        text = emptySubtitle,
                        style = MaterialTheme.typography.bodyMedium,
                        color = palette.ink2,
                    )
                }
            } else {
                LazyColumn(
                    state = agendaListState,
                    modifier = Modifier.fillMaxSize(),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                    contentPadding = PaddingValues(start = 16.dp, top = 12.dp, end = 16.dp, bottom = 24.dp),
                ) {
                    items(agendaRows, key = { it.key }) { row ->
                        when (row) {
                            is AgendaListRow.DayHeader -> {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(top = 6.dp, bottom = 2.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    Text(
                                        text = row.label,
                                        style = MaterialTheme.typography.titleLarge,
                                        color = palette.ink,
                                    )
                                    Box(
                                        modifier = Modifier
                                            .weight(1f)
                                            .height(1.dp)
                                            .background(palette.line),
                                    )
                                }
                            }

                            is AgendaListRow.SlotHeader -> {
                                Text(
                                    text = row.slot.label,
                                    style = MaterialTheme.typography.labelMedium,
                                    color = palette.ink3,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(start = 4.dp, top = 4.dp, bottom = 2.dp),
                                )
                            }

                            is AgendaListRow.EventRow -> {
                                val event = row.item.event
                                val matches = row.matches
                                val primaryChannel = row.primaryChannel
                                val temporalStatus = MadridServiceDay.agendaEventTemporalStatus(event, now)
                                val timeLabel = if (event.timeKnown) {
                                    EventAgendaFormat.formatWhenLabel(event)
                                } else {
                                    "Hora por confirmar"
                                }
                                val sportCompetition = AgendaListModel.formatSportCompetition(event)
                                val isProvisional = AgendaListModel.isProvisional(event)
                                val hasAlternatives = AgendaListModel.hasAlternativeChannels(matches)
                                val secondaryMeta = AgendaListModel.formatSecondaryMeta(
                                    event = event,
                                    matches = matches,
                                    emptyChannelLabel = "Sin canal asignado",
                                )
                                val rowContent: @Composable () -> Unit = {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(
                                            text = timeLabel,
                                            style = MaterialTheme.typography.titleMedium,
                                            color = if (primaryChannel != null) palette.primary else palette.ink3,
                                            maxLines = 1,
                                        )
                                        if (temporalStatus == AgendaEventTemporalStatus.Live) {
                                            Text(
                                                text = "En directo",
                                                style = MaterialTheme.typography.labelMedium,
                                                color = palette.onPrimary,
                                                maxLines = 1,
                                                modifier = Modifier
                                                    .clip(TvShape)
                                                    .background(palette.primary)
                                                    .padding(horizontal = 8.dp, vertical = 2.dp),
                                            )
                                        } else if (temporalStatus == AgendaEventTemporalStatus.Finished) {
                                            Text(
                                                text = "Terminado",
                                                style = MaterialTheme.typography.labelMedium,
                                                color = palette.ink2,
                                                maxLines = 1,
                                                modifier = Modifier
                                                    .clip(TvShape)
                                                    .border(1.dp, palette.lineStrong, TvShape)
                                                    .padding(horizontal = 8.dp, vertical = 2.dp),
                                            )
                                        }
                                        if (isProvisional) {
                                            Text(
                                                text = "provisional",
                                                style = MaterialTheme.typography.labelSmall,
                                                color = palette.ink2,
                                                maxLines = 1,
                                                modifier = Modifier
                                                    .clip(TvShape)
                                                    .border(1.dp, palette.lineStrong, TvShape)
                                                    .padding(horizontal = 6.dp, vertical = 2.dp),
                                            )
                                        }
                                        Text(
                                            text = event.title,
                                            style = MaterialTheme.typography.titleMedium,
                                            color = if (primaryChannel != null) palette.ink else palette.ink2,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.weight(1f),
                                        )
                                        Text(
                                            text = sportCompetition,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = palette.ink2,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                    Spacer(modifier = Modifier.height(4.dp))
                                    Text(
                                        text = secondaryMeta,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = if (primaryChannel != null) palette.ink2 else palette.ink3,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }

                                if (primaryChannel != null) {
                                    val rowFocusRequester = if (event.id == targetEventId) {
                                        targetAgendaFocus
                                    } else {
                                        eventFocusRequesters.getOrPut(event.id) { FocusRequester() }
                                    }
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        TvCard(
                                            onClick = { onPlayEventChannel(event, primaryChannel) },
                                            onLongClick = if (hasAlternatives) {
                                                {
                                                    pickerState = AgendaChannelPickerStateMachine.open(
                                                        eventId = event.id,
                                                        matches = matches,
                                                    )
                                                }
                                            } else {
                                                null
                                            },
                                            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
                                            focusScale = TvFullWidthFocusScale,
                                            modifier = Modifier
                                                .weight(1f)
                                                .heightIn(min = 68.dp)
                                                .focusRequester(rowFocusRequester),
                                        ) {
                                            rowContent()
                                        }
                                        if (hasAlternatives) {
                                            TvButton(
                                                text = "Canales (${matches.size})",
                                                variant = TvButtonVariant.Secondary,
                                                onClick = {
                                                    pickerState = AgendaChannelPickerStateMachine.open(
                                                        eventId = event.id,
                                                        matches = matches,
                                                    )
                                                },
                                            )
                                        }
                                    }
                                } else {
                                    Box(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .heightIn(min = 68.dp)
                                            .padding(TvFocusOffset),
                                    ) {
                                        Column(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clip(TvShape)
                                                .background(palette.surface.copy(alpha = 0.6f))
                                                .border(width = 1.dp, color = palette.line, shape = TvShape)
                                                .padding(horizontal = 16.dp, vertical = 10.dp),
                                        ) {
                                            rowContent()
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        if (activePickerRow != null) {
            val pickerEvent = activePickerRow.item.event
            val pickerTime = if (pickerEvent.timeKnown) {
                EventAgendaFormat.formatWhenLabel(pickerEvent)
            } else {
                "Hora por confirmar"
            }
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(palette.bg.copy(alpha = 0.86f)),
                contentAlignment = Alignment.Center,
            ) {
                Column(
                    modifier = Modifier
                        .widthIn(min = 380.dp, max = 560.dp)
                        .clip(TvShape)
                        .background(palette.surface)
                        .border(width = 1.dp, color = palette.lineStrong, shape = TvShape)
                        .padding(24.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Text(
                        text = "Elegir canal",
                        style = MaterialTheme.typography.titleLarge,
                        color = palette.ink,
                    )
                    Text(
                        text = "${pickerEvent.title} · $pickerTime",
                        style = MaterialTheme.typography.bodyMedium,
                        color = palette.ink2,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        activePickerRow.matches.forEachIndexed { index, channel ->
                            val label = if (index == 0) {
                                "${channel.name} (Principal)"
                            } else {
                                channel.name
                            }
                            TvButton(
                                text = label,
                                variant = if (index == 0) {
                                    TvButtonVariant.Primary
                                } else {
                                    TvButtonVariant.Secondary
                                },
                                onClick = {
                                    pickerState = AgendaChannelPickerStateMachine.onChannelSelected()
                                    onPlayEventChannel(pickerEvent, channel)
                                },
                                modifier = if (index == 0) {
                                    Modifier
                                        .fillMaxWidth()
                                        .focusRequester(pickerPrimaryFocus)
                                } else {
                                    Modifier.fillMaxWidth()
                                },
                            )
                        }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.End,
                    ) {
                        TvButton(
                            text = "Cerrar",
                            variant = TvButtonVariant.Secondary,
                            onClick = {
                                pickerState = AgendaChannelPickerStateMachine.dismiss(pickerState)
                            },
                        )
                    }
                }
            }
        }
    }
}