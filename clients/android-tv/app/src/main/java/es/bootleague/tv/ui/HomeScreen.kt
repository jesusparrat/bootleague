package es.bootleague.tv.ui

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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Text
import es.bootleague.tv.AppViewModel
import es.bootleague.tv.HomeTab
import es.bootleague.tv.HomeUi
import es.bootleague.tv.domain.AgendaEvent
import es.bootleague.tv.domain.Channel
import es.bootleague.tv.domain.EventAgendaFormat
import es.bootleague.tv.domain.HealthTier
import es.bootleague.tv.domain.SourceHealthBadge
import es.bootleague.tv.domain.SourceHealthLabel
import es.bootleague.tv.ui.components.BootLeagueMark
import es.bootleague.tv.ui.components.TvButton
import es.bootleague.tv.ui.components.TvButtonVariant
import es.bootleague.tv.ui.components.TvCard
import es.bootleague.tv.ui.components.TvChip
import es.bootleague.tv.ui.components.TvShape
import es.bootleague.tv.ui.theme.BootLeagueThemeTokens
import kotlinx.coroutines.launch

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
fun HomeScreen(
    ui: HomeUi,
    groups: List<String>,
    channels: List<AppViewModel.ChannelRow>,
    onTab: (HomeTab) -> Unit,
    onGroup: (String) -> Unit,
    onPlayChannel: (Channel) -> Unit,
    onPlayEventChannel: (AgendaEvent, Channel) -> Unit,
    onOpenSettings: () -> Unit,
    matchedChannels: (AgendaEvent) -> List<Channel>,
    onReload: () -> Unit,
) {
    val palette = BootLeagueThemeTokens.palette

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
                )
                TvChip(
                    text = "Agenda",
                    selected = ui.selectedTab == HomeTab.Agenda,
                    onClick = { onTab(HomeTab.Agenda) },
                )
                Spacer(modifier = Modifier.width(8.dp))
                TvButton(
                    text = "Ajustes",
                    variant = TvButtonVariant.Secondary,
                    onClick = onOpenSettings,
                )
            }
        }

        // Separador decorativo
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(1.dp)
                .background(palette.line),
        )

        when {
            ui.loading -> {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(top = 48.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    BootLeagueMark(
                        palette = palette,
                        barWidth = 7.dp,
                        barGap = 4.dp,
                        shortBarHeight = 16.dp,
                        tallBarHeight = 30.dp,
                    )
                    Spacer(modifier = Modifier.height(16.dp))
                    Text(
                        text = "Abriendo la mesa.",
                        style = MaterialTheme.typography.titleLarge,
                        color = palette.ink,
                    )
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
                    matchedChannels = matchedChannels,
                    onPlayEventChannel = onPlayEventChannel,
                )
            }
            else -> {
                ChannelsTab(
                    groups = groups,
                    selectedGroup = ui.selectedGroup,
                    channels = channels,
                    onGroup = onGroup,
                    onPlayChannel = onPlayChannel,
                )
            }
        }
    }
}

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
private fun ChannelsTab(
    groups: List<String>,
    selectedGroup: String,
    channels: List<AppViewModel.ChannelRow>,
    onGroup: (String) -> Unit,
    onPlayChannel: (Channel) -> Unit,
) {
    val palette = BootLeagueThemeTokens.palette
    val listState = rememberLazyListState()
    val scope = rememberCoroutineScope()

    LaunchedEffect(selectedGroup, groups) {
        val selectedIndex = groups.indexOf(selectedGroup)
        if (selectedIndex >= 0) {
            listState.animateScrollToItem(selectedIndex)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(top = 20.dp),
    ) {
        LazyRow(
            state = listState,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            contentPadding = PaddingValues(vertical = 4.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            itemsIndexed(groups, key = { _, group -> group }) { index, group ->
                val selected = group == selectedGroup
                TvChip(
                    text = group,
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
                    text = "Elige otro grupo o añade canales desde la PWA.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = palette.ink2,
                )
            }
        } else {
            LazyVerticalGrid(
                columns = GridCells.Adaptive(minSize = 320.dp),
                modifier = Modifier
                    .fillMaxSize()
                    .padding(top = 18.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                contentPadding = PaddingValues(bottom = 24.dp),
            ) {
                items(channels, key = { it.channel.id }) { row ->
                    val health = SourceHealthLabel.formatChannelSummary(row.sources)
                    TvCard(
                        onClick = { onPlayChannel(row.channel) },
                        modifier = Modifier.fillMaxWidth(),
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
                            val quality = row.primary.quality
                            if (!quality.isNullOrBlank()) {
                                Text(
                                    text = quality,
                                    style = MaterialTheme.typography.labelMedium,
                                    color = palette.primary,
                                    modifier = Modifier
                                        .padding(start = 10.dp)
                                        .clip(TvShape)
                                        .border(1.dp, palette.lineStrong, TvShape)
                                        .padding(horizontal = 8.dp, vertical = 2.dp),
                                )
                            }
                        }

                        Spacer(modifier = Modifier.height(10.dp))

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            val sourceCountLabel = if (row.sources.size == 1) "1 fuente" else "${row.sources.size} fuentes"
                            Text(
                                text = "${row.channel.group} · $sourceCountLabel",
                                style = MaterialTheme.typography.bodySmall,
                                color = palette.ink2,
                            )
                            HealthIndicator(badge = health)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun HealthIndicator(badge: SourceHealthBadge) {
    val palette = BootLeagueThemeTokens.palette
    val dotColor = when (badge.tier) {
        HealthTier.Ok -> palette.tierOk
        HealthTier.Warn -> palette.tierWarn
        HealthTier.Bad -> palette.tierBad
        HealthTier.Idle -> palette.tierIdle
    }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Box(
            modifier = Modifier
                .size(8.dp)
                .clip(TvShape)
                .background(dotColor),
        )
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
    matchedChannels: (AgendaEvent) -> List<Channel>,
    onPlayEventChannel: (AgendaEvent, Channel) -> Unit,
) {
    val palette = BootLeagueThemeTokens.palette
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
                text = "Cuando añadas partidos desde el gateway aparecerán aquí en hora de Madrid.",
                style = MaterialTheme.typography.bodyMedium,
                color = palette.ink2,
            )
        }
        return
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .padding(top = 20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
        contentPadding = PaddingValues(bottom = 24.dp),
    ) {
        items(events.sortedBy { it.startsAt }, key = { it.id }) { event ->
            val matches = matchedChannels(event)
            val whenText = EventAgendaFormat.formatWhenLabel(event)
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(TvShape)
                    .background(palette.surface)
                    .border(1.dp, palette.lineStrong, TvShape)
                    .padding(horizontal = 20.dp, vertical = 16.dp),
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = whenText,
                            style = MaterialTheme.typography.labelLarge,
                            color = palette.primary,
                        )
                        Text(
                            text = event.competition,
                            style = MaterialTheme.typography.bodySmall,
                            color = palette.ink2,
                        )
                    }
                    Text(
                        text = event.title,
                        style = MaterialTheme.typography.titleMedium,
                        color = palette.ink,
                    )
                    if (matches.isEmpty()) {
                        Text(
                            text = "Sin canal enlazado en tu catálogo.",
                            style = MaterialTheme.typography.bodySmall,
                            color = palette.ink2,
                        )
                    } else {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            matches.take(3).forEach { channel ->
                                TvButton(
                                    text = channel.name,
                                    variant = TvButtonVariant.Primary,
                                    onClick = { onPlayEventChannel(event, channel) },
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}