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
import es.bootleague.tv.ui.AgendaListModel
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
import okhttp3.OkHttpClient
import java.text.Collator
import java.util.Locale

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
    val selectedGroup: String = "Todos",
    val selectedAgendaSport: String = AgendaListModel.ALL_SPORTS,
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

    private var defaultServerUrl: String = DefaultServerConfig.sanitize(BuildConfig.DEFAULT_SERVER_URL)

    private val invalidSavedUrlAtBoot: String? = run {
        if (!prefs.isConfigured()) {
            null
        } else {
            val savedUrl = prefs.readGatewayUrl().trim()
            if (runCatching { GatewayUrl.normalize(savedUrl) }.isFailure) {
                // No convertimos http:// a https:// en silencio: invalidamos credenciales
                // y pedimos al usuario confirmar o cambiar el servidor explícitamente.
                prefs.clear()
                savedUrl
            } else {
                null
            }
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
            ConnectionUi(
                gatewayUrl = if (hasValidSavedConnection()) prefs.readGatewayUrl() else defaultServerUrl,
                token = if (hasValidSavedConnection()) prefs.readToken() else "",
                authMode = if (hasValidSavedConnection()) {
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

    internal var ioDispatcher: CoroutineDispatcher = Dispatchers.IO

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
    internal var deviceFlowPollDelayMsOverride: Long? = null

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

    private fun hasValidSavedConnection(): Boolean =
        prefs.isConfigured() &&
            ConnectionInput.validate(prefs.readGatewayUrl(), prefs.readToken()).isSuccess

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
        if (prefs.isConfigured()) {
            val savedUrl = prefs.readGatewayUrl()
            val savedToken = prefs.readToken()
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
                    val waitMs = deviceFlowPollDelayMsOverride ?: (nextIntervalSec.toLong() * 1_000L)
                    if (waitMs > 0L) delay(waitMs)
                    if (deviceFlowGeneration != gen || connectionGeneration != connGen) return@launch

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
                        // Error transitorio de red: seguimos intentando sin descartar el código
                        nextIntervalSec = (nextIntervalSec + 2).coerceAtMost(15)
                        continue
                    }

                    when (val outcome = pollResult.getOrThrow()) {
                        is DeviceFlowPollOutcome.Pending -> {
                            nextIntervalSec = outcome.intervalSec.coerceAtLeast(3)
                        }
                        is DeviceFlowPollOutcome.SlowDown -> {
                            nextIntervalSec = outcome.retryAfterSec.coerceAtLeast(nextIntervalSec + 2).coerceAtMost(20)
                        }
                        is DeviceFlowPollOutcome.Expired -> {
                            _connection.value = _connection.value.copy(
                                deviceFlow = _connection.value.deviceFlow.copy(polling = false, expired = true),
                                status = outcome.message,
                            )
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
        prefs.save(saved.gatewayUrl, saved.token)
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
        prefs.save(saved.gatewayUrl, saved.token)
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

    fun selectGroup(group: String) {
        _home.value = _home.value.copy(selectedGroup = group)
    }

    fun selectAgendaSport(sport: String) {
        val normalized = sport.trim().lowercase().ifEmpty { AgendaListModel.ALL_SPORTS }
        _home.value = _home.value.copy(selectedAgendaSport = normalized)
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
                    val availableGroups = playableGroupsFor(catalog)
                    val currentGroup = _home.value.selectedGroup
                    val validGroup = if (currentGroup == "Todos" || availableGroups.contains(currentGroup)) {
                        currentGroup
                    } else {
                        "Todos"
                    }
                    val validSport = AgendaListModel.resolveSelectedSport(
                        events = events,
                        currentSport = _home.value.selectedAgendaSport,
                    )
                    HomeUi(
                        loading = false,
                        catalog = catalog,
                        events = events,
                        selectedTab = _home.value.selectedTab,
                        selectedGroup = validGroup,
                        selectedAgendaSport = validSport,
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

    private var cachedChannelIndex: Pair<List<Channel>, EventMatching.PreparedChannels>? = null

    fun matchedChannels(event: AgendaEvent): List<Channel> {
        val channels = _home.value.catalog?.channels ?: return emptyList()
        val current = cachedChannelIndex
        val prepared = if (current != null && current.first === channels) {
            current.second
        } else {
            EventMatching.prepareChannels(channels).also {
                cachedChannelIndex = channels to it
            }
        }
        return prepared.match(event)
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

    data class ChannelRow(
        val channel: Channel,
        val primary: Source,
        val sources: List<Source>,
    )

    companion object {
        private const val HOME_STALE_RELOAD_MS = 30_000L
        internal const val INVALID_SAVED_URL_MESSAGE =
            "La dirección guardada ya no es válida porque HTTP solo se permite en localhost. Usa «Cambiar servidor» para indicar una dirección HTTPS."
    }
}
