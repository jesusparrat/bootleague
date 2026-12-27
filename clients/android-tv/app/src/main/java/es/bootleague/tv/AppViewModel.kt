package es.bootleague.tv

import android.app.Application
import android.os.SystemClock
import androidx.annotation.VisibleForTesting
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import es.bootleague.tv.domain.AgendaEvent
import es.bootleague.tv.domain.Catalog
import es.bootleague.tv.domain.Channel
import es.bootleague.tv.domain.ChannelOrdering
import es.bootleague.tv.domain.EventMatching
import es.bootleague.tv.domain.FailoverCoordinator
import es.bootleague.tv.domain.ServiceDayGroup
import es.bootleague.tv.domain.Source
import es.bootleague.tv.domain.SourceOrdering
import es.bootleague.tv.connection.ConnectionInput
import es.bootleague.tv.connection.ValidatedConnection
import es.bootleague.tv.gateway.GatewayClient
import es.bootleague.tv.gateway.GatewayException
import es.bootleague.tv.gateway.GatewayUrl
import es.bootleague.tv.prefs.ConnectionPreferences
import es.bootleague.tv.prefs.FavoriteChannelsPreferences
import es.bootleague.tv.prefs.UiPreferences
import es.bootleague.tv.ui.components.ChannelLogoCache
import es.bootleague.tv.ui.theme.BootLeaguePalette
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import java.text.Collator
import java.util.Locale

enum class AppScreen {
    Settings,
    Home,
    Player,
}

enum class ConnectionAuthMode {
    Pairing,
    Token,
}

data class ConnectionUi(
    val gatewayUrl: String = "",
    val token: String = "",
    val pairingCode: String = "",
    val authMode: ConnectionAuthMode = ConnectionAuthMode.Pairing,
    val status: String? = null,
    val busy: Boolean = false,
)

data class HomeUi(
    val catalog: Catalog? = null,
    val events: List<AgendaEvent> = emptyList(),
    val selectedTab: HomeTab = HomeTab.Channels,
    val selectedGroup: String = "Todos",
    val showFinishedEvents: Boolean = false,
    val favoriteChannelIds: Set<String> = emptySet(),
    val editingFavorites: Boolean = false,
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

sealed interface HomeFocusTarget {
    data class ChannelCard(val channelId: String) : HomeFocusTarget
    data class AgendaEventChannel(val eventId: String, val channelId: String) : HomeFocusTarget
}

object HomeFocusResolver {
    fun resolveChannelId(
        channels: List<AppViewModel.ChannelRow>,
        target: HomeFocusTarget?,
    ): String? {
        if (channels.isEmpty()) return null
        if (target is HomeFocusTarget.ChannelCard) {
            if (channels.any { it.channel.id == target.channelId }) {
                return target.channelId
            }
        }
        return channels.first().channel.id
    }

    fun resolveAgendaActionKey(
        groups: List<ServiceDayGroup>,
        matchedChannels: (AgendaEvent) -> List<Channel>,
        target: HomeFocusTarget?,
    ): Pair<String, String>? {
        val allEvents = groups.flatMap { it.items }.map { it.event }
        if (allEvents.isEmpty()) return null
        if (target is HomeFocusTarget.AgendaEventChannel) {
            val event = allEvents.firstOrNull { it.id == target.eventId }
            if (event != null) {
                val matched = matchedChannels(event).take(3)
                if (matched.any { it.id == target.channelId }) {
                    return target.eventId to target.channelId
                }
                matched.firstOrNull()?.let { return event.id to it.id }
            }
        }
        for (event in allEvents) {
            val firstChannel = matchedChannels(event).firstOrNull()
            if (firstChannel != null) {
                return event.id to firstChannel.id
            }
        }
        return null
    }
}

class AppViewModel(application: Application) : AndroidViewModel(application) {
    private val prefs = ConnectionPreferences(application)
    private val uiPrefs = UiPreferences(application)
    private val favoritePrefs = FavoriteChannelsPreferences(application)
    private val sharedHttpClient: OkHttpClient = GatewayClient.defaultHttp(application.cacheDir)

    private val _palette = MutableStateFlow(uiPrefs.readPalette())
    val palette: StateFlow<BootLeaguePalette> = _palette.asStateFlow()

    private val _screen = MutableStateFlow(
        if (prefs.isConfigured()) AppScreen.Home else AppScreen.Settings,
    )
    val screen: StateFlow<AppScreen> = _screen.asStateFlow()

    private val _connection = MutableStateFlow(
        ConnectionUi(
            gatewayUrl = prefs.readGatewayUrl(),
            token = prefs.readToken(),
            authMode = if (prefs.isConfigured()) {
                ConnectionAuthMode.Token
            } else {
                ConnectionAuthMode.Pairing
            },
        ),
    )
    val connection: StateFlow<ConnectionUi> = _connection.asStateFlow()

    private val _home = MutableStateFlow(
        HomeUi(favoriteChannelIds = favoritePrefs.readFavorites()),
    )
    val home: StateFlow<HomeUi> = _home.asStateFlow()

    private val _playback = MutableStateFlow<ActivePlayback?>(null)
    val playback: StateFlow<ActivePlayback?> = _playback.asStateFlow()

    private val _lastHomeFocusTarget = MutableStateFlow<HomeFocusTarget?>(null)
    val lastHomeFocusTarget: StateFlow<HomeFocusTarget?> = _lastHomeFocusTarget.asStateFlow()

    private var client: GatewayClient? = null
    private var lastHomeReloadAtMs: Long = 0L

    internal var ioDispatcher: CoroutineDispatcher = Dispatchers.IO

    /**
     * Sustituye el canje HTTP en tests JVM.
     */
    @VisibleForTesting
    internal var redeemPairingOverride: (suspend (gatewayUrl: String, pairingCode: String) -> String)? = null

    /**
     * Sustituye la comprobación de catálogo posterior al canje en tests JVM.
     */
    @VisibleForTesting
    internal var pairingCatalogCheckOverride: (suspend (gatewayUrl: String, token: String) -> Unit)? = null

    init {
        if (prefs.isConfigured()) {
            reloadHome()
        }
    }

    fun selectPalette(palette: BootLeaguePalette) {
        uiPrefs.savePalette(palette)
        _palette.value = palette
    }

    fun openSettings() {
        _screen.value = AppScreen.Settings
    }

    fun backFromSettings() {
        if (prefs.isConfigured()) {
            _screen.value = AppScreen.Home
            if (_home.value.catalog == null && !_home.value.loading) {
                reloadHome()
            }
        }
    }

    fun updatePlayback(active: ActivePlayback) {
        _playback.value = active
    }

    fun hasSavedConnection(): Boolean = prefs.isConfigured()

    fun unlinkDevice() {
        prefs.clear()
        client = null
        lastHomeReloadAtMs = 0L
        ChannelLogoCache.clear()
        _playback.value = null
        _lastHomeFocusTarget.value = null
        _home.value = HomeUi(favoriteChannelIds = favoritePrefs.readFavorites())
        _playerRound = PlaybackRound()
        _connection.value = ConnectionUi(
            gatewayUrl = "",
            token = "",
            pairingCode = "",
            authMode = ConnectionAuthMode.Pairing,
            status = null,
            busy = false,
        )
        _screen.value = AppScreen.Settings
    }

    fun updateGatewayUrl(value: String) {
        _connection.value = _connection.value.copy(gatewayUrl = value, status = null)
    }

    fun updateToken(value: String) {
        _connection.value = _connection.value.copy(token = value, status = null)
    }

    fun updatePairingCode(value: String) {
        val digits = value.filter { it.isDigit() }.take(6)
        _connection.value = _connection.value.copy(pairingCode = digits, status = null)
    }

    fun setConnectionAuthMode(mode: ConnectionAuthMode) {
        _connection.value = _connection.value.copy(authMode = mode, status = null)
    }

    fun saveConnection() {
        val ui = _connection.value
        if (ui.authMode != ConnectionAuthMode.Token) return
        viewModelScope.launch {
            _connection.value = ui.copy(busy = true, status = null)
            try {
                val tokenResult = withContext(ioDispatcher) {
                    runSuspendCatchingSuspend {
                        GatewayClient.validateToken(ui.token)
                        ui.token.trim()
                    }
                }
                if (tokenResult.isFailure) {
                    _connection.value = ui.copy(
                        busy = false,
                        status = connectionFailureMessage(tokenResult.exceptionOrNull()),
                    )
                    return@launch
                }
                applySavedConnection(ui, tokenResult.getOrThrow())
            } finally {
                clearBusyIfStillSet()
            }
        }
    }

    private fun connectionFailureMessage(error: Throwable?): String {
        if (error is GatewayException) return error.message ?: "No se ha podido conectar."
        return error?.message ?: "No se ha podido conectar."
    }

    private fun pairingFailureMessage(error: Throwable?): String {
        if (error is GatewayException) {
            return when (error.statusCode) {
                401 -> "El código ha caducado o la sesión de emparejamiento no es válida."
                429 -> "Demasiados intentos. Espera un momento antes de volver a probar."
                400 -> pairingCodeErrorDetail(error.message)
                else -> error.message ?: "No se ha podido canjear el código."
            }
        }
        return error?.message ?: "No se ha podido canjear el código."
    }

    private fun pairingCodeErrorDetail(apiError: String?): String {
        return when (apiError) {
            "invalid_code" -> "Código incorrecto. Comprueba los 6 dígitos."
            "pairing_invalid_or_expired" -> "El código ha caducado o la sesión de emparejamiento no es válida."
            "too_many_attempts" -> "Demasiados intentos. Espera un momento antes de volver a probar."
            else -> apiError ?: "Código incorrecto."
        }
    }

    fun testConnection() {
        val ui = _connection.value
        if (ui.authMode != ConnectionAuthMode.Token) return
        viewModelScope.launch {
            _connection.value = ui.copy(busy = true, status = null)
            try {
                val result = withContext(ioDispatcher) {
                    runSuspendCatchingSuspend {
                        GatewayClient.validateToken(ui.token)
                        val testClient = GatewayClient(ui.gatewayUrl, ui.token.trim(), sharedHttpClient)
                        testClient.getCatalog()
                    }
                }
                _connection.value = _connection.value.copy(
                    busy = false,
                    status = result.fold(
                        onSuccess = { catalog -> "Conexión correcta, ${catalog.channels.size} canales." },
                        onFailure = { error -> connectionFailureMessage(error) },
                    ),
                )
            } finally {
                clearBusyIfStillSet()
            }
        }
    }

    fun redeemPairingAndSave() {
        val ui = _connection.value
        viewModelScope.launch {
            _connection.value = ui.copy(busy = true, status = null)
            try {
                val redeem = withContext(ioDispatcher) {
                    runSuspendCatchingSuspend { redeemTokenForPairing(ui) }
                }
                val tokenResult = redeem.fold(
                    onSuccess = { token -> Result.success(token) },
                    onFailure = { error -> Result.failure(error) },
                )
                if (tokenResult.isFailure) {
                    _connection.value = ui.copy(
                        busy = false,
                        status = pairingFailureMessage(tokenResult.exceptionOrNull()),
                    )
                    return@launch
                }
                val token = tokenResult.getOrThrow()
                val saved = persistPairedConnection(ui, token) ?: return@launch
                val verify = withContext(ioDispatcher) {
                    runSuspendCatchingSuspend {
                        checkCatalogAfterPairing(saved.gatewayUrl, saved.token)
                    }
                }
                if (verify.isFailure) {
                    _connection.value = ui.copy(
                        gatewayUrl = saved.gatewayUrl,
                        token = saved.token,
                        pairingCode = "",
                        authMode = ConnectionAuthMode.Token,
                        busy = false,
                        status = pairingCatalogCheckFailureMessage(verify.exceptionOrNull()),
                    )
                    return@launch
                }
                applySavedConnection(
                    ui.copy(
                        gatewayUrl = saved.gatewayUrl,
                        token = saved.token,
                        pairingCode = "",
                        authMode = ConnectionAuthMode.Token,
                    ),
                    saved.token,
                )
            } finally {
                clearBusyIfStillSet()
            }
        }
    }

    private fun clearBusyIfStillSet() {
        if (_connection.value.busy) {
            _connection.value = _connection.value.copy(busy = false)
        }
    }

    private suspend fun redeemTokenForPairing(ui: ConnectionUi): String {
        val override = redeemPairingOverride
        if (override != null) {
            return override(ui.gatewayUrl, ui.pairingCode)
        }
        val normalized = GatewayUrl.normalize(ui.gatewayUrl)
        val pairingClient = GatewayClient(normalized, "", sharedHttpClient)
        return pairingClient.redeemPairingCode(ui.pairingCode)
    }

    private suspend fun checkCatalogAfterPairing(gatewayUrl: String, token: String) {
        val override = pairingCatalogCheckOverride
        if (override != null) {
            override(gatewayUrl, token)
            return
        }
        val normalized = GatewayUrl.normalize(gatewayUrl)
        GatewayClient(normalized, token, sharedHttpClient).getCatalog()
    }

    /**
     * Guarda URL y token en cuanto el canje responde, antes de comprobar el catálogo.
     * Así un fallo o una cancelación posteriores no dejan el dispositivo huérfano.
     */
    private fun persistPairedConnection(ui: ConnectionUi, token: String): ValidatedConnection? {
        val validated = ConnectionInput.validate(ui.gatewayUrl, token)
        if (validated.isFailure) {
            val message = when (val error = validated.exceptionOrNull()) {
                is GatewayException -> error.message
                else -> error?.message
            } ?: "No se han podido validar los datos de conexión."
            _connection.value = ui.copy(busy = false, status = message)
            return null
        }
        val saved = validated.getOrThrow()
        prefs.save(saved.gatewayUrl, saved.token)
        _connection.value = ui.copy(
            gatewayUrl = saved.gatewayUrl,
            token = saved.token,
            pairingCode = "",
            authMode = ConnectionAuthMode.Token,
            busy = true,
            status = null,
        )
        rebuildClient()
        return saved
    }

    private fun pairingCatalogCheckFailureMessage(error: Throwable?): String {
        val detail = connectionFailureMessage(error)
        return "El dispositivo se ha vinculado y la clave se ha guardado, pero ha fallado la comprobación inicial del catálogo. $detail Puedes reintentar sin pedir otro código."
    }

    private fun applySavedConnection(ui: ConnectionUi, token: String) {
        val validated = ConnectionInput.validate(ui.gatewayUrl, token)
        if (validated.isFailure) {
            val message = when (val error = validated.exceptionOrNull()) {
                is GatewayException -> error.message
                else -> error?.message
            } ?: "No se han podido validar los datos de conexión."
            _connection.value = ui.copy(busy = false, status = message)
            return
        }
        val saved = validated.getOrThrow()
        prefs.save(saved.gatewayUrl, saved.token)
        _connection.value = ui.copy(
            gatewayUrl = saved.gatewayUrl,
            token = saved.token,
            pairingCode = "",
            busy = false,
            status = "Guardado en este dispositivo.",
        )
        rebuildClient()
        _screen.value = AppScreen.Home
        reloadHome()
    }

    fun selectHomeTab(tab: HomeTab) {
        _home.value = _home.value.copy(
            selectedTab = tab,
            editingFavorites = if (tab == HomeTab.Channels) _home.value.editingFavorites else false,
        )
    }

    fun selectGroup(group: String) {
        _home.value = _home.value.copy(selectedGroup = group)
    }

    fun toggleShowFinishedEvents() {
        _home.value = _home.value.copy(showFinishedEvents = !_home.value.showFinishedEvents)
    }

    fun toggleFavoriteChannel(channelId: String) {
        val updated = favoritePrefs.toggleFavorite(channelId)
        _home.value = _home.value.copy(favoriteChannelIds = updated)
    }

    fun toggleEditingFavorites() {
        _home.value = _home.value.copy(editingFavorites = !_home.value.editingFavorites)
    }

    fun setEditingFavorites(editing: Boolean) {
        if (_home.value.editingFavorites != editing) {
            _home.value = _home.value.copy(editingFavorites = editing)
        }
    }

    @VisibleForTesting
    internal fun setCatalogForTesting(catalog: Catalog) {
        _home.value = _home.value.copy(catalog = catalog, events = catalog.events)
    }

    fun reloadHomeIfStale(minIntervalMs: Long = HOME_STALE_RELOAD_MS) {
        if (_home.value.loading) return
        val now = SystemClock.elapsedRealtime()
        if (_home.value.catalog != null && now - lastHomeReloadAtMs < minIntervalMs) return
        reloadHome()
    }

    fun reloadHome() {
        val gateway = clientOrNull() ?: return
        lastHomeReloadAtMs = SystemClock.elapsedRealtime()
        viewModelScope.launch {
            _home.value = _home.value.copy(loading = true, error = null)
            val result = withContext(ioDispatcher) {
                runSuspendCatchingSuspend {
                    val catalog = gateway.getCatalog()
                    val events = runSuspendCatchingSuspend { gateway.getEvents() }
                        .getOrElse { catalog.events }
                    catalog to events
                }
            }
            _home.value = result.fold(
                onSuccess = { (catalog, events) ->
                    val availableGroups = playableGroupsFor(catalog)
                    val currentGroup = _home.value.selectedGroup
                    val validGroup = if (currentGroup == "Todos" || availableGroups.contains(currentGroup)) {
                        currentGroup
                    } else {
                        "Todos"
                    }
                    HomeUi(
                        loading = false,
                        catalog = catalog,
                        events = events,
                        selectedTab = _home.value.selectedTab,
                        selectedGroup = validGroup,
                        showFinishedEvents = _home.value.showFinishedEvents,
                        favoriteChannelIds = _home.value.favoriteChannelIds,
                        editingFavorites = _home.value.editingFavorites,
                    )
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
        _lastHomeFocusTarget.value = HomeFocusTarget.ChannelCard(channel.id)
        startChannelPlayback(channel, manualSourceId, manual)
    }

    fun playEventChannel(event: AgendaEvent, channel: Channel) {
        _lastHomeFocusTarget.value = HomeFocusTarget.AgendaEventChannel(event.id, channel.id)
        startChannelPlayback(channel)
    }

    private fun startChannelPlayback(
        channel: Channel,
        manualSourceId: String? = null,
        manual: Boolean = false,
    ) {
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

    fun catalogChannelCount(): Int = _home.value.catalog?.channels?.size ?: 0

    fun catalogSourceCount(): Int = _home.value.catalog?.sources?.size ?: 0

    fun channelsForHome(): List<ChannelRow> {
        val catalog = _home.value.catalog ?: return emptyList()
        val group = _home.value.selectedGroup
        val orderedChannels = ChannelOrdering.sortChannelsForDisplay(
            catalog.channels,
            _home.value.favoriteChannelIds,
        )
        return orderedChannels.mapNotNull { channel ->
            val sources = SourceOrdering.sourcesForChannel(catalog.sources, channel.id)
            val primary = sources.firstOrNull() ?: return@mapNotNull null
            if (group != "Todos" && channel.group.trim() != group) return@mapNotNull null
            ChannelRow(channel, primary, sources)
        }
    }

    fun groups(): List<String> {
        val catalog = _home.value.catalog ?: return listOf("Todos")
        return playableGroupsFor(catalog)
    }

    fun groupCounts(): Map<String, Int> {
        val catalog = _home.value.catalog ?: return mapOf("Todos" to 0)
        val playable = catalog.channels.filter { channel ->
            SourceOrdering.sourcesForChannel(catalog.sources, channel.id).isNotEmpty()
        }
        val counts = linkedMapOf("Todos" to playable.size)
        playable.map { it.group.trim() }
            .filter { it.isNotEmpty() }
            .groupingBy { it }
            .eachCount()
            .forEach { (group, count) ->
                counts[group] = count
            }
        return counts
    }

    private fun playableGroupsFor(catalog: Catalog): List<String> {
        val collator = spanishCollator()
        val distinct = catalog.channels
            .filter { channel ->
                SourceOrdering.sourcesForChannel(catalog.sources, channel.id).isNotEmpty()
            }
            .map { it.group.trim() }
            .filter { it.isNotEmpty() }
            .distinct()
            .sortedWith { a, b -> collator.compare(a, b) }
        return listOf("Todos") + distinct
    }

    private fun spanishCollator(): Collator {
        return Collator.getInstance(Locale("es", "ES")).apply {
            strength = Collator.PRIMARY
        }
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
            ConnectionInput.buildClientIfValid(prefs.readGatewayUrl(), prefs.readToken(), sharedHttpClient)
        }
    }

    fun releaseViewerBestEffort(sessionId: String, playbackId: String) {
        viewModelScope.launch(Dispatchers.IO) {
            val gateway = client ?: ConnectionInput.buildClientIfValid(
                prefs.readGatewayUrl(),
                prefs.readToken(),
                sharedHttpClient,
            )
            runSuspendCatchingSuspend {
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
                sharedHttpClient,
            )
            runSuspendCatchingSuspend {
                gateway?.reportSourceHealth(sourceId, ok)
            }
        }
    }

    fun reportSourceHealthFailureBestEffort(sourceId: String) {
        viewModelScope.launch(Dispatchers.IO) {
            val gateway = client ?: ConnectionInput.buildClientIfValid(
                prefs.readGatewayUrl(),
                prefs.readToken(),
                sharedHttpClient,
            )
            runSuspendCatchingSuspend {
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

    /**
     * Elige la siguiente fuente disponible para "Probar siguiente fuente" durante un corte.
     * Prioriza la lógica de failover sin imponer selección manual y descarta fuentes ya falladas.
     */
    fun pickNextAlternativeSource(active: ActivePlayback): Source? {
        if (active.sources.size <= 1) return null
        pickFailover(active)?.let { return it }
        val ordered = SourceOrdering.sortSourcesForPlayback(active.sources, _playerRound.failedSourceIds)
        return ordered.firstOrNull {
            it.id != active.source.id && !_playerRound.failedSourceIds.contains(it.id)
        }
    }

    fun markAttempt(sourceId: String) {
        _playerRound.attemptedSourceIds.add(sourceId)
        _playerRound.healthReportedForAttempt = false
    }

    companion object {
        private const val HOME_STALE_RELOAD_MS = 30_000L
    }
}
