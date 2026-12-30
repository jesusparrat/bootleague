package es.bootleague.tv

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.tv.material3.ExperimentalTvMaterial3Api
import es.bootleague.tv.playback.PlaybackViewModel
import es.bootleague.tv.ui.HomeMiniPlayerMapper
import es.bootleague.tv.ui.HomeScreen
import es.bootleague.tv.ui.PlayerScreen
import es.bootleague.tv.ui.PlayerSurfaceHost
import es.bootleague.tv.ui.SettingsScreen
import es.bootleague.tv.ui.theme.BootLeagueTheme
import es.bootleague.tv.update.OpenUnknownSourcesResult
import es.bootleague.tv.update.UpdateInstaller
import es.bootleague.tv.update.UpdateViewModel

class MainActivity : ComponentActivity() {
    private val viewModel: AppViewModel by viewModels()
    private val playbackViewModel: PlaybackViewModel by viewModels()
    private val updateViewModel: UpdateViewModel by viewModels()

    @OptIn(ExperimentalTvMaterial3Api::class)
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        viewModel.onConnectionInvalidated = playbackViewModel::stop

        lifecycle.addObserver(
            LifecycleEventObserver { _, event ->
                when (event) {
                    Lifecycle.Event.ON_STOP -> playbackViewModel.onHostStop(isChangingConfigurations)
                    Lifecycle.Event.ON_START -> playbackViewModel.onHostStart()
                    else -> Unit
                }
            },
        )

        setContent {
            val palette by viewModel.palette.collectAsState()
            BootLeagueTheme(palette = palette) {
                val screen by viewModel.screen.collectAsState()
                val connection by viewModel.connection.collectAsState()
                val home by viewModel.home.collectAsState()
                val playbackState by playbackViewModel.uiState.collectAsState()
                val lastHomeFocusTarget by viewModel.lastHomeFocusTarget.collectAsState()
                val updateState by updateViewModel.state.collectAsState()
                val updateDownloadInProgress by updateViewModel.downloadInProgress.collectAsState()
                val client = viewModel.clientOrNull()
                val isConfigured = viewModel.hasSavedConnection()
                val showPlayerSurface = screen == AppScreen.Player && playbackState.isActive
                val miniPlayer = HomeMiniPlayerMapper.fromPlaybackState(playbackState)

                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(if (screen == AppScreen.Player) Color.Black else palette.bg)
                        .onPreviewKeyEvent { event ->
                            if (
                                screen == AppScreen.Home &&
                                playbackState.isMiniPlayerVisible &&
                                event.type == KeyEventType.KeyDown
                            ) {
                                when (event.key) {
                                    Key.MediaPlayPause -> {
                                        playbackViewModel.togglePlayPause()
                                        true
                                    }
                                    Key.MediaPlay -> {
                                        playbackViewModel.setPlayWhenReady(true)
                                        true
                                    }
                                    Key.MediaPause -> {
                                        playbackViewModel.setPlayWhenReady(false)
                                        true
                                    }
                                    Key.MediaStop -> {
                                        playbackViewModel.stop()
                                        true
                                    }
                                    else -> false
                                }
                            } else {
                                false
                            }
                        },
                ) {
                    when (screen) {
                        AppScreen.Settings -> SettingsScreen(
                            ui = connection,
                            isConfigured = isConfigured,
                            channelCount = viewModel.catalogChannelCount(),
                            sourceCount = viewModel.catalogSourceCount(),
                            palette = palette,
                            updateState = updateState,
                            onSelectPalette = viewModel::selectPalette,
                            onGatewayChange = viewModel::updateGatewayUrl,
                            onSelectServer = viewModel::switchServer,
                            onTokenChange = viewModel::updateToken,
                            onAuthModeChange = viewModel::setConnectionAuthMode,
                            onTest = viewModel::testConnection,
                            onSave = viewModel::saveConnection,
                            onStartDeviceFlow = viewModel::startDeviceFlow,
                            onCancelDeviceFlow = viewModel::cancelDeviceFlow,
                            onUnlink = viewModel::unlinkDevice,
                            onBack = if (isConfigured) viewModel::backFromSettings else null,
                            onCheckUpdate = updateViewModel::checkForUpdate,
                            onDownloadUpdate = updateViewModel::downloadUpdate,
                            onCancelDownload = updateViewModel::cancelDownload,
                            updateDownloadInProgress = updateDownloadInProgress,
                            onInstallUpdate = { apk ->
                                if (!apk.exists()) {
                                    updateViewModel.reportError(
                                        "No se encontró el archivo de actualización. Vuelve a descargarlo.",
                                        canRetry = true,
                                    )
                                } else if (UpdateInstaller.canRequestPackageInstalls(this@MainActivity)) {
                                    runCatching {
                                        UpdateInstaller.launchInstall(this@MainActivity, apk)
                                    }.onFailure {
                                        updateViewModel.reportError(
                                            "No se pudo abrir el instalador del sistema. Prueba de nuevo.",
                                            canRetry = true,
                                        )
                                    }
                                } else {
                                    when (
                                        val result = UpdateInstaller.openUnknownSourcesSettings(this@MainActivity)
                                    ) {
                                        is OpenUnknownSourcesResult.ManualInstructions ->
                                            updateViewModel.showInstallNotice(result.message)
                                        else -> Unit
                                    }
                                }
                            },
                            onDismissUpdateStatus = updateViewModel::resetToIdle,
                        )
                        AppScreen.Home -> HomeScreen(
                            ui = home,
                            client = client,
                            channelView = viewModel.channelListView(activeChannelId = miniPlayer?.channelId),
                            lastFocusTarget = lastHomeFocusTarget,
                            miniPlayer = miniPlayer,
                            onExpandMiniPlayer = {
                                if (playbackState.isMiniPlayerVisible) {
                                    viewModel.expandMiniPlayer()
                                }
                            },
                            onStopMiniPlayer = playbackViewModel::stop,
                            onTab = viewModel::selectHomeTab,
                            onSelectChannelCategory = viewModel::selectChannelCategory,
                            onToggleChannelSubcategory = viewModel::toggleChannelSubcategory,
                            onClearChannelSubcategory = viewModel::clearChannelSubcategory,
                            onToggleExpandedSecondary = viewModel::toggleExpandedSecondaryChannels,
                            onCollapseExpandedSecondary = { viewModel.setExpandedSecondaryChannels(false) },
                            onSelectAgendaDay = viewModel::selectAgendaDay,
                            onSelectAgendaSportGroup = viewModel::selectAgendaSportGroup,
                            onToggleAgendaCompetition = viewModel::toggleAgendaCompetition,
                            onClearAgendaCompetition = viewModel::clearAgendaCompetition,
                            onToggleFavorite = viewModel::toggleFavoriteChannel,
                            onToggleEditingFavorites = viewModel::toggleEditingFavorites,
                            onExitEditingFavorites = { viewModel.setEditingFavorites(false) },
                            onPlayChannel = { channel ->
                                val activeClient = viewModel.clientOrNull()
                                if (activeClient != null) {
                                    val sources = viewModel.openPlayerForChannel(channel)
                                    if (sources != null) {
                                        playbackViewModel.playChannel(activeClient, channel, sources)
                                    }
                                } else {
                                    viewModel.openSettings()
                                }
                            },
                            onPlayEventChannel = { event, channel ->
                                val activeClient = viewModel.clientOrNull()
                                if (activeClient != null) {
                                    val sources = viewModel.openPlayerForEventChannel(event, channel)
                                    if (sources != null) {
                                        playbackViewModel.playChannel(activeClient, channel, sources)
                                    }
                                } else {
                                    viewModel.openSettings()
                                }
                            },
                            onOpenSettings = viewModel::openSettings,
                            matchedChannels = viewModel::matchedChannels,
                            onReload = viewModel::reloadHome,
                            onResumeRefresh = viewModel::reloadHomeIfStale,
                        )
                        AppScreen.Player -> Unit
                    }

                    PlayerSurfaceHost(
                        exoPlayer = playbackViewModel.exoPlayer,
                        visible = showPlayerSurface,
                        modifier = Modifier.fillMaxSize(),
                    )

                    if (screen == AppScreen.Player) {
                        if (client != null && playbackState.isActive) {
                            PlayerScreen(
                                state = playbackState,
                                client = client,
                                isFavorite = playbackState.channel?.id?.let {
                                    home.favoriteChannelIds.contains(it)
                                } == true,
                                onToggleFavorite = {
                                    playbackState.channel?.id?.let(viewModel::toggleFavoriteChannel)
                                },
                                onSelectSource = playbackViewModel::selectSource,
                                onTryNextSource = { playbackViewModel.tryNextAlternativeSource() },
                                onTogglePlayPause = playbackViewModel::togglePlayPause,
                                onSetPlayWhenReady = playbackViewModel::setPlayWhenReady,
                                onMinimizeToHome = viewModel::minimizePlayer,
                                onStopAndClose = {
                                    playbackViewModel.stop()
                                    viewModel.closePlayer()
                                },
                            )
                        } else {
                            LaunchedEffect(client, playbackState.isActive) {
                                if (client == null) {
                                    playbackViewModel.stop()
                                    viewModel.openSettings()
                                } else {
                                    viewModel.closePlayer()
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
