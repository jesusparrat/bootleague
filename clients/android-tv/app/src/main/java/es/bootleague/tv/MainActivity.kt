package es.bootleague.tv

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.tv.material3.ExperimentalTvMaterial3Api
import es.bootleague.tv.ui.HomeScreen
import es.bootleague.tv.ui.PlayerScreen
import es.bootleague.tv.ui.SettingsScreen
import es.bootleague.tv.ui.theme.BootLeagueTheme
import es.bootleague.tv.update.OpenUnknownSourcesResult
import es.bootleague.tv.update.UpdateInstaller
import es.bootleague.tv.update.UpdateViewModel

class MainActivity : ComponentActivity() {
    private val viewModel: AppViewModel by viewModels()
    private val updateViewModel: UpdateViewModel by viewModels()

    @OptIn(ExperimentalTvMaterial3Api::class)
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            val palette by viewModel.palette.collectAsState()
            BootLeagueTheme(palette = palette) {
                val screen by viewModel.screen.collectAsState()
                val connection by viewModel.connection.collectAsState()
                val home by viewModel.home.collectAsState()
                val playback by viewModel.playback.collectAsState()
                val updateState by updateViewModel.state.collectAsState()
                val updateDownloadInProgress by updateViewModel.downloadInProgress.collectAsState()
                val client = viewModel.clientOrNull()

                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(palette.bg),
                ) {
                    when (screen) {
                        AppScreen.Settings -> SettingsScreen(
                            ui = connection,
                            palette = palette,
                            updateState = updateState,
                            onSelectPalette = viewModel::selectPalette,
                            onGatewayChange = viewModel::updateGatewayUrl,
                            onTokenChange = viewModel::updateToken,
                            onPairingCodeChange = viewModel::updatePairingCode,
                            onAuthModeChange = viewModel::setConnectionAuthMode,
                            onTest = viewModel::testConnection,
                            onSave = viewModel::saveConnection,
                            onRedeemPairingAndSave = viewModel::redeemPairingAndSave,
                            onBack = if (viewModel.hasSavedConnection()) viewModel::backFromSettings else null,
                            onCheckUpdate = updateViewModel::checkForUpdate,
                            onDownloadUpdate = updateViewModel::downloadUpdate,
                            onCancelDownload = updateViewModel::cancelDownload,
                            updateDownloadInProgress = updateDownloadInProgress,
                            onInstallUpdate = { apk ->
                                when {
                                    UpdateInstaller.canRequestPackageInstalls(this@MainActivity) ->
                                        UpdateInstaller.launchInstall(this@MainActivity, apk)
                                    else -> when (
                                        val result = UpdateInstaller.openUnknownSourcesSettings(this@MainActivity)
                                    ) {
                                        is OpenUnknownSourcesResult.ManualInstructions ->
                                            updateViewModel.reportError(result.message, canRetry = true)
                                        else -> Unit
                                    }
                                }
                            },
                            onDismissUpdateStatus = updateViewModel::resetToIdle,
                        )
                        AppScreen.Home -> HomeScreen(
                            ui = home,
                            groups = viewModel.groups(),
                            channels = viewModel.channelsForHome(),
                            onTab = viewModel::selectHomeTab,
                            onGroup = viewModel::selectGroup,
                            onPlayChannel = { viewModel.playChannel(it) },
                            onPlayEventChannel = { _, channel -> viewModel.playChannel(channel) },
                            onOpenSettings = viewModel::openSettings,
                            matchedChannels = viewModel::matchedChannels,
                            onReload = viewModel::reloadHome,
                        )
                        AppScreen.Player -> {
                            val active = playback
                            if (client != null && active != null) {
                                PlayerScreen(
                                    client = client,
                                    appViewModel = viewModel,
                                    active = active,
                                    onClose = viewModel::closePlayer,
                                    onSourceChanged = viewModel::updatePlayback,
                                )
                            } else {
                                viewModel.openSettings()
                            }
                        }
                    }
                }
            }
        }
    }
}