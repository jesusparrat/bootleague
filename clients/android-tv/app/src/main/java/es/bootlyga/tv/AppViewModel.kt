package es.bootlyga.tv

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import es.bootlyga.tv.domain.AgendaEvent
import es.bootlyga.tv.domain.Catalog
import es.bootlyga.tv.domain.Channel
import es.bootlyga.tv.domain.EventMatching
import es.bootlyga.tv.domain.FailoverCoordinator
import es.bootlyga.tv.domain.Source
import es.bootlyga.tv.domain.SourceOrdering
import es.bootlyga.tv.connection.ConnectionInput
import es.bootlyga.tv.gateway.GatewayClient
import es.bootlyga.tv.gateway.GatewayException
import es.bootlyga.tv.prefs.ConnectionPreferences
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class AppScreen {
    Settings,
    Home,
    Player,
}

data class ConnectionUi(
    val gatewayUrl: String = "",
    val token: String = "",
    val status: String? = null,
    val busy: Boolean = false,
)

data class HomeUi(
    val catalog: Catalog? = null,
    val events: List<AgendaEvent> = emptyList(),
    val selectedTab: HomeTab = HomeTab.Channels,
    val selectedGroup: String = "Todos",
    val loading: Boolean = false,
    val error: String? = null,
)

enum class HomeTab {
    Channels,
    Agenda,
}

data class ActivePlayback(
    val channel: Channel,
    val source: Source,
    val sources: List<Source>,
)

class AppViewModel(application: Application) : AndroidViewModel(application) {
    private val prefs = ConnectionPreferences(application)

    private val _screen = MutableStateFlow(
        if (prefs.isConfigured()) AppScreen.Home else AppScreen.Settings,
    )
    val screen: StateFlow<AppScreen> = _screen.asStateFlow()

    private val _connection = MutableStateFlow(
        ConnectionUi(gatewayUrl = prefs.readGatewayUrl(), token = prefs.readToken()),
    )
    val connection: StateFlow<ConnectionUi> = _connection.asStateFlow()

    private val _home = MutableStateFlow(HomeUi())
    val home: StateFlow<HomeUi> = _home.asStateFlow()

    private val _playback = MutableStateFlow<ActivePlayback?>(null)
    val playback: StateFlow<ActivePlayback?> = _playback.asStateFlow()

    private var client: GatewayClient? = null

    init {
        if (prefs.isConfigured()) {
            reloadHome()
        }
    }

    fun openSettings() {
        _screen.value = AppScreen.Settings
    }

    fun backFromSettings() {
        if (prefs.isConfigured()) {
            _screen.value = AppScreen.Home
        }
    }

    fun updatePlayback(active: ActivePlayback) {
        _playback.value = active
    }

    fun hasSavedConnection(): Boolean = prefs.isConfigured()

    fun updateGatewayUrl(value: String) {
        _connection.value = _connection.value.copy(gatewayUrl = value, status = null)
    }

    fun updateToken(value: String) {
        _connection.value = _connection.value.copy(token = value, status = null)
    }

    fun saveConnection() {
        val ui = _connection.value
        val validated = ConnectionInput.validate(ui.gatewayUrl, ui.token)
        if (validated.isFailure) {
            val message = when (val error = validated.exceptionOrNull()) {
                is GatewayException -> error.message
                else -> error?.message
            } ?: "No se han podido validar los datos de conexión."
            _connection.value = ui.copy(status = message)
            return
        }
        val saved = validated.getOrThrow()
        prefs.save(saved.gatewayUrl, saved.token)
        _connection.value = ui.copy(
            gatewayUrl = saved.gatewayUrl,
            token = saved.token,
            status = "Guardado en este dispositivo.",
        )
        rebuildClient()
        _screen.value = AppScreen.Home
        reloadHome()
    }

    fun testConnection() {
        val ui = _connection.value
        viewModelScope.launch {
            _connection.value = ui.copy(busy = true, status = null)
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    GatewayClient.validateToken(ui.token)
                    val testClient = GatewayClient(ui.gatewayUrl, ui.token)
                    testClient.getCatalog()
                }
            }
            _connection.value = _connection.value.copy(
                busy = false,
                status = result.fold(
                    onSuccess = { catalog -> "Conexión correcta, ${catalog.channels.size} canales." },
                    onFailure = { error ->
                        if (error is GatewayException) error.message else "No se ha podido conectar."
                    },
                ),
            )
        }
    }

    fun selectHomeTab(tab: HomeTab) {
        _home.value = _home.value.copy(selectedTab = tab)
    }

    fun selectGroup(group: String) {
        _home.value = _home.value.copy(selectedGroup = group)
    }

    fun reloadHome() {
        val gateway = clientOrNull() ?: return
        viewModelScope.launch {
            _home.value = _home.value.copy(loading = true, error = null)
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    val catalog = gateway.getCatalog()
                    val events = runCatching { gateway.getEvents() }.getOrElse { catalog.events }
                    catalog to events
                }
            }
            _home.value = result.fold(
                onSuccess = { (catalog, events) ->
                    HomeUi(loading = false, catalog = catalog, events = events, selectedTab = _home.value.selectedTab, selectedGroup = _home.value.selectedGroup)
                },
                onFailure = { error ->
                    _home.value.copy(
                        loading = false,
                        error = if (error is GatewayException) error.message else "No se ha podido cargar.",
                    )
                },
            )
        }
    }

    fun playChannel(channel: Channel, manualSourceId: String? = null, manual: Boolean = false) {
        val catalog = _home.value.catalog ?: return
        val sources = SourceOrdering.sourcesForChannel(catalog.sources, channel.id)
        val source = sources.firstOrNull { it.id == manualSourceId } ?: sources.firstOrNull() ?: return
        _playback.value = ActivePlayback(channel, source, sources)
        _screen.value = AppScreen.Player
        _playerRound = PlaybackRound()
        _playerRound.reset(manual)
    }

    fun closePlayer() {
        _playback.value = null
        _screen.value = AppScreen.Home
        _playerRound = PlaybackRound()
    }

    fun channelsForHome(): List<ChannelRow> {
        val catalog = _home.value.catalog ?: return emptyList()
        val group = _home.value.selectedGroup
        return catalog.channels.mapNotNull { channel ->
            val sources = SourceOrdering.sourcesForChannel(catalog.sources, channel.id)
            val primary = sources.firstOrNull() ?: return@mapNotNull null
            if (group != "Todos" && channel.group != group) return@mapNotNull null
            ChannelRow(channel, primary, sources)
        }.sortedBy { it.channel.name.lowercase() }
    }

    fun groups(): List<String> {
        val catalog = _home.value.catalog ?: return listOf("Todos")
        return listOf("Todos") + catalog.channels.map { it.group }.distinct().sorted()
    }

    fun matchedChannels(event: AgendaEvent): List<Channel> {
        val catalog = _home.value.catalog ?: return emptyList()
        return EventMatching.matchChannelsForEvent(event, catalog.channels)
    }

    fun clientOrNull(): GatewayClient? {
        if (client == null) rebuildClient()
        return client
    }

    private fun rebuildClient() {
        client = if (!prefs.isConfigured()) {
            null
        } else {
            ConnectionInput.buildClientIfValid(prefs.readGatewayUrl(), prefs.readToken())
        }
    }

    fun releaseViewerBestEffort(sessionId: String, playbackId: String) {
        viewModelScope.launch(Dispatchers.IO) {
            val gateway = client ?: ConnectionInput.buildClientIfValid(
                prefs.readGatewayUrl(),
                prefs.readToken(),
            )
            runCatching {
                gateway?.releaseViewer(sessionId, playbackId)
            }
        }
    }

    fun reportSourceHealthBestEffort(sourceId: String, ok: Boolean) {
        val round = _playerRound
        if (round.healthReportedForAttempt) return
        round.healthReportedForAttempt = true
        viewModelScope.launch(Dispatchers.IO) {
            val gateway = client ?: ConnectionInput.buildClientIfValid(
                prefs.readGatewayUrl(),
                prefs.readToken(),
            )
            runCatching {
                gateway?.reportSourceHealth(sourceId, ok)
            }
        }
    }

    fun reportSourceHealthFailureBestEffort(sourceId: String) {
        viewModelScope.launch(Dispatchers.IO) {
            val gateway = client ?: ConnectionInput.buildClientIfValid(
                prefs.readGatewayUrl(),
                prefs.readToken(),
            )
            runCatching {
                gateway?.reportSourceHealth(sourceId, false)
            }
        }
    }

    data class ChannelRow(
        val channel: Channel,
        val primary: Source,
        val sources: List<Source>,
    )

    // Estado de failover compartido con la pantalla de reproductor.
    var playerRound: PlaybackRound
        get() = _playerRound
        set(value) { _playerRound = value }

    private var _playerRound = PlaybackRound()

    data class PlaybackRound(
        val attemptedSourceIds: MutableSet<String> = mutableSetOf(),
        val failedSourceIds: MutableSet<String> = mutableSetOf(),
        var manualSourcePick: Boolean = false,
        var healthReportedForAttempt: Boolean = false,
        var failoverInFlight: Boolean = false,
    ) {
        fun reset(manual: Boolean) {
            attemptedSourceIds.clear()
            failedSourceIds.clear()
            manualSourcePick = manual
            healthReportedForAttempt = false
            failoverInFlight = false
        }
    }

    fun pickFailover(active: ActivePlayback): Source? {
        return FailoverCoordinator.pickFailoverSource(
            FailoverCoordinator.Context(
                sources = active.sources,
                attemptedSourceIds = _playerRound.attemptedSourceIds,
                failedSourceIds = _playerRound.failedSourceIds,
                manualSourcePick = _playerRound.manualSourcePick,
            ),
        )
    }

    fun markAttempt(sourceId: String) {
        _playerRound.attemptedSourceIds.add(sourceId)
        _playerRound.healthReportedForAttempt = false
    }
}