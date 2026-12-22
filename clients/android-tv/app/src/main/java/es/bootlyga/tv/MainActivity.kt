package es.bootlyga.tv

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.tv.material3.ExperimentalTvMaterial3Api
import es.bootlyga.tv.ui.HomeScreen
import es.bootlyga.tv.ui.PlayerScreen
import es.bootlyga.tv.ui.SettingsScreen
import es.bootlyga.tv.ui.theme.BootlygaTheme

class MainActivity : ComponentActivity() {
    private val viewModel: AppViewModel by viewModels()

    @OptIn(ExperimentalTvMaterial3Api::class)
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            BootlygaTheme {
                val screen by viewModel.screen.collectAsState()
                val connection by viewModel.connection.collectAsState()
                val home by viewModel.home.collectAsState()
                val playback by viewModel.playback.collectAsState()
                val client = viewModel.clientOrNull()

                when (screen) {
                    AppScreen.Settings -> SettingsScreen(
                        ui = connection,
                        onGatewayChange = viewModel::updateGatewayUrl,
                        onTokenChange = viewModel::updateToken,
                        onPairingCodeChange = viewModel::updatePairingCode,
                        onAuthModeChange = viewModel::setConnectionAuthMode,
                        onTest = viewModel::testConnection,
                        onSave = viewModel::saveConnection,
                        onRedeemPairingAndSave = viewModel::redeemPairingAndSave,
                        onBack = if (viewModel.hasSavedConnection()) viewModel::backFromSettings else null,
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