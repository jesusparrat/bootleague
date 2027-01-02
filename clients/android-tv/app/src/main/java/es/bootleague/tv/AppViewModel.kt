package es.bootleague.tv

import android.app.Application
import android.os.SystemClock
import android.util.Log
import androidx.annotation.VisibleForTesting
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import es.bootleague.tv.domain.AgendaDayFilter
import es.bootleague.tv.domain.AgendaEvent
import es.bootleague.tv.domain.AgendaSportGroup
import es.bootleague.tv.domain.AgendaView
import es.bootleague.tv.domain.AgendaViewResult
import es.bootleague.tv.domain.Catalog
import es.bootleague.tv.domain.Channel
import es.bootleague.tv.domain.ChannelCategoryFilter
import es.bootleague.tv.domain.ChannelListViewResult
import es.bootleague.tv.domain.ChannelTaxonomy
import es.bootleague.tv.domain.DeviceFlowStartResponse
import es.bootleague.tv.domain.EventMatching
import es.bootleague.tv.domain.ServiceDayGroup
import es.bootleague.tv.domain.Source
import es.bootleague.tv.domain.SourceOrdering
import es.bootleague.tv.connection.ConnectionInput
import es.bootleague.tv.connection.DefaultServerConfig
import es.bootleague.tv.connection.ValidatedConnection
import es.bootleague.tv.gateway.DeviceFlowPollOutcome
import es.bootleague.tv.gateway.GatewayClient
import es.bootleague.tv.gateway.GatewayException
import es.bootleague.tv.gateway.GatewayUrl
import es.bootleague.tv.gateway.ServerOrigin
import es.bootleague.tv.prefs.ConnectionPreferences
import es.bootleague.tv.prefs.FavoriteChannelsPreferences
import es.bootleague.tv.prefs.UiPreferences
import es.bootleague.tv.ui.components.ChannelLogoCache
import es.bootleague.tv.ui.theme.BootLeaguePalette
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Cache
import okhttp3.OkHttpClient
import java.time.Instant
import java.time.OffsetDateTime

enum class AppScreen {
    Settings,
    Home,
    Player,
}

enum class ConnectionAuthMode {
    DeviceFlow,
    Token,
}

data class DeviceFlowUi(
    val userCode: String? = null,
    val expiresAt: String? = null,
    val intervalSec: Int = 5,
    val polling: Boolean = false,
    val expired: Boolean = false,
)

data class ConnectionUi(
    val gatewayUrl: String = "",
    val token: String = "",
    val authMode: ConnectionAuthMode = ConnectionAuthMode.DeviceFlow,
    val deviceFlow: DeviceFlowUi = DeviceFlowUi(),
    val status: String? = null,
    val busy: Boolean = false,
    val defaultServerUrl: String = "",
    val serverHistory: List<String> = emptyList(),
    val requiresServerChange: Boolean = false,
)

data class HomeUi(
    val catalog: Catalog? = null,
    val events: List<AgendaEvent> = emptyList(),
    val selectedTab: HomeTab = HomeTab.Channels,
    val selectedChannelCategory: ChannelCategoryFilter = ChannelCategoryFilter.All,
    val selectedChannelSubcategory: String = "",
    val expandedSecondaryChannels: Boolean = false,
    val selectedAgendaDay: AgendaDayFilter = AgendaDayFilter.Today,
    val selectedAgendaSportGroup: AgendaSportGroup = AgendaSportGroup.All,
    val selectedAgendaCompetition: String = "",
    val favoriteChannelIds: Set<String> = emptySet(),
    val editingFavorites: Boolean = false,
    val loading: Boolean = false,
    val error: String? = null,
)

enum class HomeTab {
    Channels,
    Agenda,
}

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

    fun resolveChannelIdFromIds(
        channelIds: List<String>,
        target: HomeFocusTarget?,
    ): String? {
        if (channelIds.isEmpty()) return null
        if (target is HomeFocusTarget.ChannelCard && channelIds.contains(target.channelId)) {
            return target.channelId
        }
        return channelIds.first()
    }

    /**
     * Decide si Canales debe solicitar foco en el grid.
     * - Al volver del reproductor ([HomeFocusTarget.ChannelCard]), restaura una sola vez
     *   por cada objetivo distinto.
     * - Al entrar inicialmente (o cuando el catálogo pasa de vacío a disponible), enfoca
     *   la primera tarjeta una sola vez.
     * - Nunca roba el foco cuando el usuario pulsa chips de categoría, subcategoría o
     *   el botón de expandir canales secundarios.
     */
    fun shouldRestoreChannelFocus(
        lastFocusTarget: HomeFocusTarget?,
        restoredTarget: HomeFocusTarget?,
        didInitialFocus: Boolean,
    ): Boolean {
        return when (lastFocusTarget) {
            is HomeFocusTarget.ChannelCard -> restoredTarget != lastFocusTarget
            else -> !didInitialFocus
        }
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

    private var defaultServerUrl: String = ""

    private val invalidSavedUrlAtBoot: String? = run {
        val saved = readSavedCredentials() ?: return@run null
        val savedUrl = saved.first.trim()
        if (runCatching { GatewayUrl.normalize(savedUrl) }.isFailure) {
            // No convertimos http:// a https:// en silencio: invalidamos credenciales
            // y pedimos al usuario confirmar o cambiar el servidor explícitamente.
            prefs.clear()
            savedUrl
        } else {
            null
        }
    }

    private val _screen = MutableStateFlow(
        if (hasValidSavedConnection()) AppScreen.Home else AppScreen.Settings,
    )
    val screen: StateFlow<AppScreen> = _screen.asStateFlow()

    private val _connection = MutableStateFlow(
        if (invalidSavedUrlAtBoot != null) {
            ConnectionUi(
                gatewayUrl = invalidSavedUrlAtBoot,
                token = "",
                authMode = ConnectionAuthMode.DeviceFlow,
                status = INVALID_SAVED_URL_MESSAGE,
                defaultServerUrl = defaultServerUrl,
                serverHistory = prefs.readServerHistory(),
                requiresServerChange = true,
            )
        } else {
            val saved = readSavedCredentials()?.takeIf { (url, token) ->
                ConnectionInput.validate(url, token).isSuccess
            }
            ConnectionUi(
                gatewayUrl = saved?.first ?: defaultServerUrl,
                token = saved?.second ?: "",
                authMode = if (saved != null) {
                    ConnectionAuthMode.Token
                } else {
                    ConnectionAuthMode.DeviceFlow
                },
                defaultServerUrl = defaultServerUrl,
                serverHistory = prefs.readServerHistory(),
            )
        },
    )
    val connection: StateFlow<ConnectionUi> = _connection.asStateFlow()

    private val _home = MutableStateFlow(
        HomeUi(favoriteChannelIds = favoritePrefs.readFavorites()),
    )
    val home: StateFlow<HomeUi> = _home.asStateFlow()

    private val _lastHomeFocusTarget = MutableStateFlow<HomeFocusTarget?>(null)
    val lastHomeFocusTarget: StateFlow<HomeFocusTarget?> = _lastHomeFocusTarget.asStateFlow()

    private var client: GatewayClient? = null
    private var lastHomeReloadAtMs: Long = 0L
    private var connectionGeneration: Long = 0L
    private var homeReloadGeneration: Long = 0L
    private var homeReloadJob: Job? = null
    private var connectionOpGeneration: Long = 0L
    private var connectionOpJob: Job? = null
    private var deviceFlowJob: Job? = null
    private var deviceFlowGeneration: Long = 0L
    private var tokenBoundOrigin: ServerOrigin? = if (hasValidSavedConnection()) {
        GatewayUrl.originOf(prefs.readGatewayUrl())
    } else {
        null
    }

    /**
     * Hook registrado por [MainActivity] para detener [es.bootleague.tv.playback.PlaybackViewModel]
     * y liberar cualquier sesion remota antes de borrar o sustituir [GatewayClient].
     */
    var onConnectionInvalidated: (() -> Unit)? = null

    internal fun interface Clock {
        fun nowMs(): Long
    }

    internal var ioDispatcher: CoroutineDispatcher = Dispatchers.IO

    @VisibleForTesting
    internal var clock: Clock = Clock { System.currentTimeMillis() }

    /**
     * Sustituye la comprobación de catálogo posterior al canje en tests JVM.
     */
    @VisibleForTesting
    internal var pairingCatalogCheckOverride: (suspend (gatewayUrl: String, token: String) -> Unit)? = null

    @VisibleForTesting
    internal var startDeviceFlowOverride: (suspend (gatewayUrl: String) -> DeviceFlowStartResponse)? = null

    @VisibleForTesting
    internal var pollDeviceFlowOverride: (suspend (gatewayUrl: String, pollSecret: String) -> DeviceFlowPollOutcome)? = null

    @VisibleForTesting
    internal var logoutOverride: (suspend (gatewayUrl: String, token: String) -> Unit)? = null

    @VisibleForTesting
    internal var deviceFlowPollDelayMsOverride: Long? = null

    @VisibleForTesting
    internal fun httpCacheForTesting(): Cache? = sharedHttpClient.cache

    @VisibleForTesting
    internal fun clearForTesting() {
        onCleared()
    }

    @VisibleForTesting
    internal fun configureDefaultServerForTesting(raw: String) {
        defaultServerUrl = DefaultServerConfig.sanitize(raw)
        val current = _connection.value
        val nextUrl = if (!prefs.isConfigured()) {
            defaultServerUrl
        } else {
            current.gatewayUrl
        }
        _connection.value = current.copy(
            gatewayUrl = nextUrl,
            defaultServerUrl = defaultServerUrl,
            serverHistory = prefs.readServerHistory(),
        )
    }

    init {
        if (hasValidSavedConnection()) {
            reloadHome()
        }
    }

    private fun readSavedCredentials(): Pair<String, String>? {
        val url = prefs.readGatewayUrl()
        if (url.isBlank()) return null
        val token = prefs.readToken() ?: return null
        if (token.isBlank()) return null
        return url to token
    }

    private fun hasValidSavedConnection(): Boolean {
        val (url, token) = readSavedCredentials() ?: return false
        return ConnectionInput.validate(url, token).isSuccess
    }

    fun selectPalette(palette: BootLeaguePalette) {
        uiPrefs.savePalette(palette)
        _palette.value = palette
    }

    fun openSettings() {
        _screen.value = AppScreen.Settings
    }

    fun backFromSettings() {
        cancelDeviceFlow()
        cancelConnectionOp()
        val saved = readSavedCredentials()
        if (saved != null) {
            val (savedUrl, savedToken) = saved
            tokenBoundOrigin = GatewayUrl.originOf(savedUrl)
            _connection.value = ConnectionUi(
                gatewayUrl = savedUrl,
                token = savedToken,
                authMode = ConnectionAuthMode.Token,
                deviceFlow = DeviceFlowUi(),
                status = null,
                busy = false,
                defaultServerUrl = defaultServerUrl,
                serverHistory = prefs.readServerHistory(),
            )
            _screen.value = AppScreen.Home
            if (_home.value.catalog == null && !_home.value.loading) {
                reloadHome()
            }
        }
    }

    fun hasSavedConnection(): Boolean = hasValidSavedConnection()

    fun unlinkDevice() {
        val saved = readSavedCredentials()
        if (saved != null) {
            val (gatewayUrl, token) = saved
            viewModelScope.launch {
                val result = withContext(ioDispatcher) {
                    runSuspendCatchingSuspend {
                        val override = logoutOverride
                        if (override != null) {
                            override(gatewayUrl, token)
                        } else {
                            val normalized = GatewayUrl.normalize(gatewayUrl)
                            GatewayClient(normalized, token, sharedHttpClient).logout()
                        }
                    }
                }
                if (result.isFailure) {
                    Log.w(TAG, "No se ha podido revocar la sesión del dispositivo en el servidor.")
                }
            }
        }
        invalidateConnectionAndReset(nextGatewayUrl = defaultServerUrl)
    }

    /**
     * Cambia el servidor activo aislando por completo credenciales, cliente HTTP,
     * cachés, recarga de catálogo, Device Flow y reproducción del servidor anterior.
     * Si el nuevo destino comparte exactamente el mismo origen (scheme, host, port)
     * con la conexión guardada, conserva la vinculación actual.
     */
    fun switchServer(newGatewayUrl: String) {
        val trimmed = newGatewayUrl.trim()
        val normalizedOrTrimmed = runCatching { GatewayUrl.normalize(trimmed) }.getOrDefault(trimmed)
        if (hasValidSavedConnection() &&
            normalizedOrTrimmed.isNotEmpty() &&
            GatewayUrl.sameOrigin(prefs.readGatewayUrl(), normalizedOrTrimmed)
        ) {
            cancelDeviceFlow()
            cancelConnectionOp()
            _connection.value = _connection.value.copy(
                gatewayUrl = normalizedOrTrimmed,
                status = null,
                busy = false,
                requiresServerChange = false,
            )
            return
        }
        invalidateConnectionAndReset(
            nextGatewayUrl = normalizedOrTrimmed,
            nextAuthMode = ConnectionAuthMode.DeviceFlow,
        )
    }

    private fun invalidateConnectionAndReset(
        nextGatewayUrl: String,
        nextAuthMode: ConnectionAuthMode = ConnectionAuthMode.DeviceFlow,
    ) {
        cancelDeviceFlow()
        cancelConnectionOp()
        connectionGeneration += 1L
        homeReloadGeneration += 1L
        homeReloadJob?.cancel()
        homeReloadJob = null
        onConnectionInvalidated?.invoke()
        prefs.clear()
        client = null
        tokenBoundOrigin = null
        lastHomeReloadAtMs = 0L
        ChannelLogoCache.clear()
        runCatching { sharedHttpClient.cache?.evictAll() }
        _lastHomeFocusTarget.value = null
        _home.value = HomeUi(favoriteChannelIds = favoritePrefs.readFavorites())
        _connection.value = ConnectionUi(
            gatewayUrl = nextGatewayUrl,
            token = "",
            authMode = nextAuthMode,
            deviceFlow = DeviceFlowUi(),
            status = null,
            busy = false,
            defaultServerUrl = defaultServerUrl,
            serverHistory = prefs.readServerHistory(),
            requiresServerChange = false,
        )
        _screen.value = AppScreen.Settings
    }

    private fun cancelConnectionOp() {
        connectionOpGeneration += 1L
        connectionOpJob?.cancel()
        connectionOpJob = null
        clearBusyIfStillSet()
    }

    fun updateGatewayUrl(value: String) {
        val current = _connection.value
        val newOrigin = GatewayUrl.originOf(value)
        // Si existe una conexión guardada y la edición manual cambia el origen
        // (esquema, host o puerto), ejecutamos la misma invalidación completa que
        // switchServer() una sola vez (prefs.clear() evita repetirla en teclas posteriores).
        if (prefs.isConfigured()) {
            val savedOrigin = GatewayUrl.originOf(prefs.readGatewayUrl())
            val originChangedFromSaved = savedOrigin == null || newOrigin != savedOrigin
            if (originChangedFromSaved) {
                invalidateConnectionAndReset(
                    nextGatewayUrl = value,
                    nextAuthMode = current.authMode,
                )
                return
            }
        }
        val urlChanged = value != current.gatewayUrl
        val hasActiveDeviceFlow = deviceFlowJob != null ||
            current.busy ||
            current.deviceFlow.polling ||
            current.deviceFlow.userCode != null
        if (urlChanged) {
            if (hasActiveDeviceFlow) {
                cancelDeviceFlow()
            }
            if (connectionOpJob != null) {
                cancelConnectionOp()
            }
        }
        val originChangedFromToken = tokenBoundOrigin != null && newOrigin != tokenBoundOrigin
        val nextToken = if (originChangedFromToken) "" else _connection.value.token
        if (originChangedFromToken) {
            tokenBoundOrigin = null
        }
        _connection.value = _connection.value.copy(
            gatewayUrl = value,
            token = nextToken,
            status = null,
            requiresServerChange = if (newOrigin != null) false else _connection.value.requiresServerChange,
        )
    }

    fun updateToken(value: String) {
        if (connectionOpJob != null) {
            cancelConnectionOp()
        }
        tokenBoundOrigin = if (value.isNotBlank()) {
            GatewayUrl.originOf(_connection.value.gatewayUrl)
        } else {
            null
        }
        _connection.value = _connection.value.copy(token = value, status = null)
    }

    fun setConnectionAuthMode(mode: ConnectionAuthMode) {
        if (mode != ConnectionAuthMode.DeviceFlow) {
            cancelDeviceFlow()
        }
        _connection.value = _connection.value.copy(authMode = mode, status = null)
    }

    fun cancelDeviceFlow() {
        deviceFlowGeneration += 1L
        deviceFlowJob?.cancel()
        deviceFlowJob = null
        if (_connection.value.deviceFlow.polling || _connection.value.deviceFlow.userCode != null || _connection.value.busy) {
            _connection.value = _connection.value.copy(
                deviceFlow = DeviceFlowUi(),
                busy = false,
            )
        }
    }

    fun startDeviceFlow() {
        val gatewayUrl = _connection.value.gatewayUrl.trim()
        if (gatewayUrl.isEmpty()) {
            _connection.value = _connection.value.copy(
                status = "Escribe primero la dirección del servidor.",
            )
            return
        }
        val gen = ++deviceFlowGeneration
        val connGen = connectionGeneration
        deviceFlowJob?.cancel()
        deviceFlowJob = viewModelScope.launch {
            _connection.value = _connection.value.copy(
                authMode = ConnectionAuthMode.DeviceFlow,
                busy = true,
                status = "Solicitando código de vinculación...",
                deviceFlow = DeviceFlowUi(),
            )
            try {
                val startResult = withContext(ioDispatcher) {
                    runSuspendCatchingSuspend {
                        val override = startDeviceFlowOverride
                        if (override != null) {
                            override(gatewayUrl)
                        } else {
                            val normalized = GatewayUrl.normalize(gatewayUrl)
                            GatewayClient(normalized, "", sharedHttpClient).startDeviceFlow()
                        }
                    }
                }
                if (deviceFlowGeneration != gen || connectionGeneration != connGen) return@launch
                if (startResult.isFailure) {
                    _connection.value = _connection.value.copy(
                        busy = false,
                        deviceFlow = DeviceFlowUi(),
                        status = connectionFailureMessage(startResult.exceptionOrNull()),
                    )
                    return@launch
                }

                val started = startResult.getOrThrow()
                var expiresAtMs = resolveDeviceFlowExpiresAtMs(
                    expiresAt = started.expiresAt,
                    expiresInSec = started.expiresInSec,
                    nowMs = clock.nowMs(),
                )
                var nextIntervalSec = started.intervalSec.coerceAtLeast(3)
                _connection.value = _connection.value.copy(
                    busy = false,
                    status = "Introduce este código en BootLeague desde tu móvil (Ajustes > Vincular TV).",
                    deviceFlow = DeviceFlowUi(
                        userCode = started.userCode,
                        expiresAt = started.expiresAt,
                        intervalSec = nextIntervalSec,
                        polling = true,
                        expired = false,
                    ),
                )

                while (deviceFlowGeneration == gen && connectionGeneration == connGen) {
                    val remainingMs = expiresAtMs - clock.nowMs()
                    if (remainingMs <= 0L) {
                        markDeviceFlowExpired()
                        return@launch
                    }
                    val rawWaitMs = deviceFlowPollDelayMsOverride ?: (nextIntervalSec.toLong() * 1_000L)
                    val waitMs = rawWaitMs.coerceAtMost(remainingMs)
                    if (waitMs > 0L) delay(waitMs)
                    if (deviceFlowGeneration != gen || connectionGeneration != connGen) return@launch
                    if (clock.nowMs() >= expiresAtMs) {
                        markDeviceFlowExpired()
                        return@launch
                    }

                    val pollResult = withContext(ioDispatcher) {
                        runSuspendCatchingSuspend {
                            val override = pollDeviceFlowOverride
                            if (override != null) {
                                override(gatewayUrl, started.pollSecret)
                            } else {
                                val normalized = GatewayUrl.normalize(gatewayUrl)
                                GatewayClient(normalized, "", sharedHttpClient).pollDeviceFlow(started.pollSecret)
                            }
                        }
                    }
                    if (deviceFlowGeneration != gen || connectionGeneration != connGen) return@launch
                    if (pollResult.isFailure) {
                        if (clock.nowMs() >= expiresAtMs) {
                            markDeviceFlowExpired()
                            return@launch
                        }
                        // Error transitorio de red: seguimos intentando hasta expiresAt sin descartar el código
                        nextIntervalSec = (nextIntervalSec + 2).coerceAtMost(15)
                        continue
                    }

                    when (val outcome = pollResult.getOrThrow()) {
                        is DeviceFlowPollOutcome.Pending -> {
                            parseIsoEpochMs(outcome.expiresAt)?.let { expiresAtMs = it }
                            nextIntervalSec = outcome.intervalSec.coerceAtLeast(3)
                        }
                        is DeviceFlowPollOutcome.SlowDown -> {
                            nextIntervalSec = outcome.retryAfterSec.coerceAtLeast(nextIntervalSec + 2).coerceAtMost(20)
                        }
                        is DeviceFlowPollOutcome.Expired -> {
                            markDeviceFlowExpired(outcome.message)
                            return@launch
                        }
                        is DeviceFlowPollOutcome.Failed -> {
                            _connection.value = _connection.value.copy(
                                deviceFlow = _connection.value.deviceFlow.copy(polling = false),
                                status = outcome.message,
                            )
                            return@launch
                        }
                        is DeviceFlowPollOutcome.Approved -> {
                            val currentUi = _connection.value
                            if (currentUi.gatewayUrl.trim() != gatewayUrl) return@launch
                            val saved = persistPairedConnection(currentUi, outcome.token) ?: return@launch
                            val afterPersistConnGen = connectionGeneration
                            val verify = withContext(ioDispatcher) {
                                runSuspendCatchingSuspend {
                                    checkCatalogAfterPairing(saved.gatewayUrl, saved.token)
                                }
                            }
                            if (deviceFlowGeneration != gen || connectionGeneration != afterPersistConnGen) return@launch
                            if (verify.isFailure) {
                                _connection.value = currentUi.copy(
                                    gatewayUrl = saved.gatewayUrl,
                                    token = saved.token,
                                    authMode = ConnectionAuthMode.Token,
                                    deviceFlow = DeviceFlowUi(),
                                    busy = false,
                                    status = pairingCatalogCheckFailureMessage(verify.exceptionOrNull()),
                                )
                                return@launch
                            }
                            applySavedConnection(
                                currentUi.copy(
                                    gatewayUrl = saved.gatewayUrl,
                                    token = saved.token,
                                    authMode = ConnectionAuthMode.Token,
                                    deviceFlow = DeviceFlowUi(),
                                ),
                                saved.token,
                            )
                            return@launch
                        }
                    }
                }
            } finally {
                if (deviceFlowGeneration == gen) {
                    deviceFlowJob = null
                    clearBusyIfStillSet()
                    if (_connection.value.deviceFlow.polling) {
                        _connection.value = _connection.value.copy(
                            deviceFlow = _connection.value.deviceFlow.copy(polling = false),
                        )
                    }
                }
            }
        }
    }

    private fun markDeviceFlowExpired(message: String = DEVICE_FLOW_EXPIRED_MESSAGE) {
        _connection.value = _connection.value.copy(
            deviceFlow = _connection.value.deviceFlow.copy(polling = false, expired = true),
            status = message,
        )
    }

    override fun onCleared() {
        connectionGeneration += 1L
        homeReloadGeneration += 1L
        connectionOpGeneration += 1L
        deviceFlowGeneration += 1L
        deviceFlowJob?.cancel()
        deviceFlowJob = null
        connectionOpJob?.cancel()
        connectionOpJob = null
        homeReloadJob?.cancel()
        homeReloadJob = null
        runCatching { sharedHttpClient.cache?.close() }
        super.onCleared()
    }

    fun saveConnection() {
        val ui = _connection.value
        if (ui.authMode != ConnectionAuthMode.Token) return
        val opGen = ++connectionOpGeneration
        val connGen = connectionGeneration
        connectionOpJob?.cancel()
        connectionOpJob = viewModelScope.launch {
            _connection.value = ui.copy(busy = true, status = null)
            try {
                val tokenResult = withContext(ioDispatcher) {
                    runSuspendCatchingSuspend {
                        GatewayClient.validateToken(ui.token)
                        ui.token.trim()
                    }
                }
                if (connectionOpGeneration != opGen || connectionGeneration != connGen) return@launch
                if (tokenResult.isFailure) {
                    _connection.value = ui.copy(
                        busy = false,
                        status = connectionFailureMessage(tokenResult.exceptionOrNull()),
                    )
                    return@launch
                }
                applySavedConnection(ui, tokenResult.getOrThrow())
            } finally {
                if (connectionOpGeneration == opGen) {
                    connectionOpJob = null
                    clearBusyIfStillSet()
                }
            }
        }
    }

    private fun connectionFailureMessage(error: Throwable?): String {
        if (error is GatewayException) return error.message ?: "No se ha podido conectar."
        return error?.message ?: "No se ha podido conectar."
    }

    fun testConnection() {
        val ui = _connection.value
        if (ui.authMode != ConnectionAuthMode.Token) return
        val opGen = ++connectionOpGeneration
        val connGen = connectionGeneration
        connectionOpJob?.cancel()
        connectionOpJob = viewModelScope.launch {
            _connection.value = ui.copy(busy = true, status = null)
            try {
                val result = withContext(ioDispatcher) {
                    runSuspendCatchingSuspend {
                        GatewayClient.validateToken(ui.token)
                        val normalized = GatewayUrl.normalize(ui.gatewayUrl)
                        val testClient = GatewayClient(normalized, ui.token.trim(), sharedHttpClient)
                        testClient.getCatalog()
                    }
                }
                if (connectionOpGeneration != opGen || connectionGeneration != connGen) return@launch
                _connection.value = _connection.value.copy(
                    busy = false,
                    status = result.fold(
                        onSuccess = { catalog -> "Conexión correcta, ${catalog.channels.size} canales." },
                        onFailure = { error -> connectionFailureMessage(error) },
                    ),
                )
            } finally {
                if (connectionOpGeneration == opGen) {
                    connectionOpJob = null
                    clearBusyIfStillSet()
                }
            }
        }
    }

    private fun clearBusyIfStillSet() {
        if (_connection.value.busy) {
            _connection.value = _connection.value.copy(busy = false)
        }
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
        val originChanged = !prefs.isConfigured() ||
            !GatewayUrl.sameOrigin(prefs.readGatewayUrl(), saved.gatewayUrl)
        connectionGeneration += 1L
        homeReloadGeneration += 1L
        homeReloadJob?.cancel()
        homeReloadJob = null
        onConnectionInvalidated?.invoke()
        if (originChanged) {
            ChannelLogoCache.clear()
            runCatching { sharedHttpClient.cache?.evictAll() }
            lastHomeReloadAtMs = 0L
            _lastHomeFocusTarget.value = null
            _home.value = HomeUi(favoriteChannelIds = favoritePrefs.readFavorites())
        }
        if (!prefs.save(saved.gatewayUrl, saved.token)) {
            client = null
            tokenBoundOrigin = null
            _connection.value = ui.copy(
                busy = false,
                status = TOKEN_STORAGE_ERROR_MESSAGE,
            )
            return null
        }
        tokenBoundOrigin = GatewayUrl.originOf(saved.gatewayUrl)
        _connection.value = ui.copy(
            gatewayUrl = saved.gatewayUrl,
            token = saved.token,
            authMode = ConnectionAuthMode.Token,
            busy = true,
            status = null,
            defaultServerUrl = defaultServerUrl,
            serverHistory = prefs.readServerHistory(),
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
        val originChanged = !prefs.isConfigured() ||
            !GatewayUrl.sameOrigin(prefs.readGatewayUrl(), saved.gatewayUrl)
        connectionGeneration += 1L
        homeReloadGeneration += 1L
        homeReloadJob?.cancel()
        homeReloadJob = null
        onConnectionInvalidated?.invoke()
        if (originChanged) {
            ChannelLogoCache.clear()
            runCatching { sharedHttpClient.cache?.evictAll() }
            lastHomeReloadAtMs = 0L
            _lastHomeFocusTarget.value = null
            _home.value = HomeUi(favoriteChannelIds = favoritePrefs.readFavorites())
        }
        if (!prefs.save(saved.gatewayUrl, saved.token)) {
            client = null
            tokenBoundOrigin = null
            _connection.value = ui.copy(
                busy = false,
                status = TOKEN_STORAGE_ERROR_MESSAGE,
            )
            return
        }
        tokenBoundOrigin = GatewayUrl.originOf(saved.gatewayUrl)
        _connection.value = ui.copy(
            gatewayUrl = saved.gatewayUrl,
            token = saved.token,
            busy = false,
            status = "Guardado en este dispositivo.",
            defaultServerUrl = defaultServerUrl,
            serverHistory = prefs.readServerHistory(),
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

    fun selectChannelCategory(category: ChannelCategoryFilter) {
        _home.value = _home.value.copy(
            selectedChannelCategory = category,
            selectedChannelSubcategory = "",
            expandedSecondaryChannels = false,
        )
    }

    fun toggleChannelSubcategory(subcategoryKey: String) {
        val clean = subcategoryKey.trim()
        val next = if (_home.value.selectedChannelSubcategory == clean) "" else clean
        _home.value = _home.value.copy(
            selectedChannelSubcategory = next,
            expandedSecondaryChannels = false,
        )
    }

    fun clearChannelSubcategory() {
        if (_home.value.selectedChannelSubcategory.isNotEmpty()) {
            _home.value = _home.value.copy(
                selectedChannelSubcategory = "",
                expandedSecondaryChannels = false,
            )
        }
    }

    fun toggleExpandedSecondaryChannels() {
        _home.value = _home.value.copy(
            expandedSecondaryChannels = !_home.value.expandedSecondaryChannels,
        )
    }

    fun setExpandedSecondaryChannels(expanded: Boolean) {
        if (_home.value.expandedSecondaryChannels != expanded) {
            _home.value = _home.value.copy(expandedSecondaryChannels = expanded)
        }
    }

    fun selectAgendaDay(day: AgendaDayFilter, now: Instant = Instant.now()) {
        val current = _home.value
        val nextView = AgendaView.buildAgendaView(
            events = current.events,
            day = day,
            sportGroup = current.selectedAgendaSportGroup,
            competition = "",
            now = now,
            showFinished = false,
        )
        _home.value = current.copy(
            selectedAgendaDay = day,
            selectedAgendaSportGroup = nextView.effectiveSportGroup,
            selectedAgendaCompetition = "",
        )
    }

    fun selectAgendaSportGroup(group: AgendaSportGroup) {
        _home.value = _home.value.copy(
            selectedAgendaSportGroup = group,
            selectedAgendaCompetition = "",
        )
    }

    fun toggleAgendaCompetition(competitionKey: String) {
        val clean = competitionKey.trim()
        val next = if (_home.value.selectedAgendaCompetition == clean) "" else clean
        _home.value = _home.value.copy(selectedAgendaCompetition = next)
    }

    fun clearAgendaCompetition() {
        if (_home.value.selectedAgendaCompetition.isNotEmpty()) {
            _home.value = _home.value.copy(selectedAgendaCompetition = "")
        }
    }

    fun toggleFavoriteChannel(channelId: String) {
        val updated = favoritePrefs.toggleFavorite(channelId)
        val current = _home.value
        val catalog = current.catalog
        val hasPlayableFav = if (catalog != null) {
            catalog.channels.any { ch ->
                updated.contains(ch.id) &&
                    SourceOrdering.sourcesForChannel(catalog.sources, ch.id).isNotEmpty()
            }
        } else {
            updated.isNotEmpty()
        }
        val nextCategory = if (
            current.selectedChannelCategory == ChannelCategoryFilter.Favorites && !hasPlayableFav
        ) {
            ChannelCategoryFilter.All
        } else {
            current.selectedChannelCategory
        }
        _home.value = current.copy(
            favoriteChannelIds = updated,
            selectedChannelCategory = nextCategory,
            selectedChannelSubcategory = if (nextCategory != current.selectedChannelCategory) {
                ""
            } else {
                current.selectedChannelSubcategory
            },
        )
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
        val connGen = connectionGeneration
        val reloadGen = ++homeReloadGeneration
        homeReloadJob?.cancel()
        lastHomeReloadAtMs = SystemClock.elapsedRealtime()
        homeReloadJob = viewModelScope.launch {
            _home.value = _home.value.copy(loading = true, error = null)
            val result = withContext(ioDispatcher) {
                runSuspendCatchingSuspend {
                    val catalog = gateway.getCatalog()
                    val events = runSuspendCatchingSuspend { gateway.getEvents() }
                        .getOrElse { catalog.events }
                    catalog to events
                }
            }
            if (connectionGeneration != connGen || homeReloadGeneration != reloadGen) return@launch
            _home.value = result.fold(
                onSuccess = { (catalog, events) ->
                    val current = _home.value
                    val channelView = ChannelTaxonomy.buildChannelListView(
                        channels = catalog.channels,
                        sourcesForChannel = { id -> SourceOrdering.sourcesForChannel(catalog.sources, id) },
                        favoriteChannelIds = current.favoriteChannelIds,
                        category = current.selectedChannelCategory,
                        subcategory = current.selectedChannelSubcategory,
                        expandedSecondary = current.expandedSecondaryChannels,
                    )
                    val agendaView = AgendaView.buildAgendaView(
                        events = events,
                        day = current.selectedAgendaDay,
                        sportGroup = current.selectedAgendaSportGroup,
                        competition = current.selectedAgendaCompetition,
                        showFinished = false,
                    )
                    HomeUi(
                        loading = false,
                        catalog = catalog,
                        events = events,
                        selectedTab = current.selectedTab,
                        selectedChannelCategory = channelView.effectiveCategory,
                        selectedChannelSubcategory = channelView.effectiveSubcategory,
                        expandedSecondaryChannels = current.expandedSecondaryChannels,
                        selectedAgendaDay = current.selectedAgendaDay,
                        selectedAgendaSportGroup = agendaView.effectiveSportGroup,
                        selectedAgendaCompetition = agendaView.effectiveCompetition,
                        favoriteChannelIds = current.favoriteChannelIds,
                        editingFavorites = current.editingFavorites,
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

    fun openPlayerForChannel(channel: Channel): List<Source>? {
        _lastHomeFocusTarget.value = HomeFocusTarget.ChannelCard(channel.id)
        return resolvePlayableSourcesAndOpenPlayer(channel)
    }

    fun openPlayerForEventChannel(event: AgendaEvent, channel: Channel): List<Source>? {
        _lastHomeFocusTarget.value = HomeFocusTarget.AgendaEventChannel(event.id, channel.id)
        return resolvePlayableSourcesAndOpenPlayer(channel)
    }

    private fun resolvePlayableSourcesAndOpenPlayer(channel: Channel): List<Source>? {
        val catalog = _home.value.catalog ?: return null
        val sources = SourceOrdering.sourcesForChannel(catalog.sources, channel.id)
        if (sources.isEmpty()) return null
        _screen.value = AppScreen.Player
        return sources
    }

    fun closePlayer() {
        _screen.value = AppScreen.Home
    }

    /**
     * Vuelve a Home manteniendo viva la reproducción activa en [es.bootleague.tv.playback.PlaybackController].
     */
    fun minimizePlayer() {
        _screen.value = AppScreen.Home
    }

    /**
     * Reabre el reproductor a pantalla completa desde el chip de mini-reproductor
     * sin recrear ExoPlayer ni volver a abrir sesión en el gateway.
     */
    fun expandMiniPlayer() {
        _screen.value = AppScreen.Player
    }

    fun catalogChannelCount(): Int = _home.value.catalog?.channels?.size ?: 0

    fun catalogSourceCount(): Int = _home.value.catalog?.sources?.size ?: 0

    fun channelListView(activeChannelId: String? = null): ChannelListViewResult {
        val current = _home.value
        val catalog = current.catalog
        return ChannelTaxonomy.buildChannelListView(
            channels = catalog?.channels.orEmpty(),
            sourcesForChannel = { id ->
                if (catalog == null) emptyList() else SourceOrdering.sourcesForChannel(catalog.sources, id)
            },
            favoriteChannelIds = current.favoriteChannelIds,
            category = current.selectedChannelCategory,
            subcategory = current.selectedChannelSubcategory,
            activeChannelId = activeChannelId,
            expandedSecondary = current.expandedSecondaryChannels,
        )
    }

    fun channelsForHome(activeChannelId: String? = null): List<ChannelRow> {
        return channelListView(activeChannelId).visibleRows.map { row ->
            ChannelRow(row.channel, row.primary, row.sources)
        }
    }

    fun agendaViewForHome(now: Instant = Instant.now()): AgendaViewResult {
        val current = _home.value
        return AgendaView.buildAgendaView(
            events = current.events,
            day = current.selectedAgendaDay,
            sportGroup = current.selectedAgendaSportGroup,
            competition = current.selectedAgendaCompetition,
            now = now,
            showFinished = false,
        )
    }

    private data class CachedMatchState(
        val catalog: Catalog,
        val prepared: EventMatching.PreparedChannels,
        val playableChannelIds: Set<String>,
    )

    private var cachedMatchState: CachedMatchState? = null

    fun matchedChannels(event: AgendaEvent): List<Channel> {
        val catalog = _home.value.catalog ?: return emptyList()
        val current = cachedMatchState
        val state = if (current != null && current.catalog === catalog) {
            current
        } else {
            val playableIds = catalog.channels
                .asSequence()
                .filter { ch -> SourceOrdering.sourcesForChannel(catalog.sources, ch.id).isNotEmpty() }
                .map { it.id }
                .toHashSet()
            CachedMatchState(
                catalog = catalog,
                prepared = EventMatching.prepareChannels(catalog.channels),
                playableChannelIds = playableIds,
            ).also { cachedMatchState = it }
        }
        return state.prepared.match(event).filter { state.playableChannelIds.contains(it.id) }
    }

    fun clientOrNull(): GatewayClient? {
        if (client == null) rebuildClient()
        return client
    }

    private fun rebuildClient() {
        val saved = readSavedCredentials()
        client = if (saved == null) {
            null
        } else {
            ConnectionInput.buildClientIfValid(saved.first, saved.second, sharedHttpClient)
        }
    }

    data class ChannelRow(
        val channel: Channel,
        val primary: Source,
        val sources: List<Source>,
    )

    companion object {
        private const val HOME_STALE_RELOAD_MS = 30_000L
        private const val TAG = "AppViewModel"
        internal const val DEVICE_FLOW_EXPIRED_MESSAGE =
            "El código de vinculación ha caducado. Genera uno nuevo para continuar."
        internal const val TOKEN_STORAGE_ERROR_MESSAGE =
            "No se ha podido guardar la clave de forma segura en este dispositivo."
        internal const val INVALID_SAVED_URL_MESSAGE =
            "La dirección guardada ya no es válida porque HTTP solo se permite en localhost. Usa «Cambiar servidor» para indicar una dirección HTTPS."

        internal fun parseIsoEpochMs(raw: String?): Long? {
            val trimmed = raw?.trim().orEmpty()
            if (trimmed.isEmpty()) return null
            return runCatching { OffsetDateTime.parse(trimmed).toInstant().toEpochMilli() }.getOrNull()
        }

        internal fun resolveDeviceFlowExpiresAtMs(
            expiresAt: String,
            expiresInSec: Int,
            nowMs: Long,
        ): Long {
            return parseIsoEpochMs(expiresAt)
                ?: (nowMs + expiresInSec.coerceAtLeast(1).toLong() * 1_000L)
        }
    }
}
