package es.bootleague.tv.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.tv.material3.Button
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.OutlinedButton
import androidx.tv.material3.Tab
import androidx.tv.material3.TabRow
import androidx.tv.material3.Text
import es.bootleague.tv.AppViewModel
import es.bootleague.tv.HomeTab
import es.bootleague.tv.HomeUi
import es.bootleague.tv.domain.AgendaEvent
import es.bootleague.tv.domain.Channel
import es.bootleague.tv.domain.EventAgendaFormat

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
    val showAgenda = ui.events.isNotEmpty()

    LaunchedEffect(showAgenda, ui.selectedTab) {
        if (!showAgenda && ui.selectedTab == HomeTab.Agenda) {
            onTab(HomeTab.Channels)
        }
    }

    val selectedTabIndex = when {
        !showAgenda -> 0
        ui.selectedTab == HomeTab.Channels -> 0
        else -> 1
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 48.dp, vertical = 32.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(text = "BootLeague")
            OutlinedButton(onClick = onOpenSettings) { Text("Ajustes") }
        }
        TabRow(selectedTabIndex = selectedTabIndex) {
            Tab(
                selected = ui.selectedTab == HomeTab.Channels,
                onFocus = { onTab(HomeTab.Channels) },
            ) { Text("Canales") }
            if (showAgenda) {
                Tab(
                    selected = ui.selectedTab == HomeTab.Agenda,
                    onFocus = { onTab(HomeTab.Agenda) },
                ) { Text("Agenda") }
            }
        }
        when {
            ui.loading -> Text(text = "Abriendo la mesa.", modifier = Modifier.padding(top = 24.dp))
            ui.error != null -> {
                Text(text = ui.error, modifier = Modifier.padding(top = 24.dp))
                Button(onClick = onReload, modifier = Modifier.padding(top = 16.dp)) {
                    Text("Reintentar")
                }
            }
            ui.selectedTab == HomeTab.Agenda && showAgenda ->
                AgendaTab(ui.events, matchedChannels, onPlayEventChannel)
            else -> ChannelsTab(groups, ui.selectedGroup, channels, onGroup, onPlayChannel)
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
    Column(modifier = Modifier.padding(top = 16.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            groups.forEach { group ->
                val selected = group == selectedGroup
                if (selected) {
                    Button(onClick = { onGroup(group) }) { Text(group) }
                } else {
                    OutlinedButton(onClick = { onGroup(group) }) { Text(group) }
                }
            }
        }
        LazyColumn(
            modifier = Modifier.padding(top = 16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            items(channels, key = { it.channel.id }) { row ->
                OutlinedButton(
                    onClick = { onPlayChannel(row.channel) },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    val quality = row.primary.quality ?: "?"
                    Text("${row.channel.name} · $quality · ${row.sources.size} fuente(s)")
                }
            }
        }
    }
}

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
private fun AgendaTab(
    events: List<AgendaEvent>,
    matchedChannels: (AgendaEvent) -> List<Channel>,
    onPlayEventChannel: (AgendaEvent, Channel) -> Unit,
) {
    LazyColumn(
        modifier = Modifier.padding(top = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        items(events.sortedBy { it.startsAt }, key = { it.id }) { event ->
            val matches = matchedChannels(event)
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val whenText = EventAgendaFormat.formatWhenLabel(event)
                Text(text = "$whenText · ${event.title} (${event.competition})")
                if (matches.isEmpty()) {
                    Text(text = "Sin canal enlazado en tu catálogo.")
                } else {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        matches.take(3).forEach { channel ->
                            Button(onClick = { onPlayEventChannel(event, channel) }) {
                                Text(channel.name)
                            }
                        }
                    }
                }
            }
        }
    }
}