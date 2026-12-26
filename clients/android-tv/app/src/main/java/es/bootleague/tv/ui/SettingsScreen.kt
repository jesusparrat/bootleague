package es.bootleague.tv.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Text
import es.bootleague.tv.ConnectionAuthMode
import es.bootleague.tv.ConnectionUi
import es.bootleague.tv.ui.components.BootLeagueMark
import es.bootleague.tv.ui.components.ThemeSwatchCard
import es.bootleague.tv.ui.components.TvButton
import es.bootleague.tv.ui.components.TvButtonVariant
import es.bootleague.tv.ui.components.TvChip
import es.bootleague.tv.ui.theme.BootLeaguePalette
import es.bootleague.tv.ui.theme.BootLeaguePalettes
import es.bootleague.tv.ui.theme.BootLeagueThemeTokens
import es.bootleague.tv.update.UpdateUiState
import java.io.File

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
fun SettingsScreen(
    ui: ConnectionUi,
    palette: BootLeaguePalette,
    updateState: UpdateUiState,
    onSelectPalette: (BootLeaguePalette) -> Unit,
    onGatewayChange: (String) -> Unit,
    onTokenChange: (String) -> Unit,
    onPairingCodeChange: (String) -> Unit,
    onAuthModeChange: (ConnectionAuthMode) -> Unit,
    onTest: () -> Unit,
    onSave: () -> Unit,
    onRedeemPairingAndSave: () -> Unit,
    onBack: (() -> Unit)?,
    onCheckUpdate: () -> Unit,
    onDownloadUpdate: () -> Unit,
    onCancelDownload: () -> Unit,
    updateDownloadInProgress: Boolean,
    onInstallUpdate: (File) -> Unit,
    onDismissUpdateStatus: () -> Unit,
) {
    val activePalette = BootLeagueThemeTokens.palette
    var tokenVisible by remember { mutableStateOf(false) }
    val updateButtonFocus = remember { FocusRequester() }

    // Solo la clase de estado: un tick de porcentaje en Downloading no debe
    // volver a pedir foco si el usuario se ha movido con el D-pad.
    LaunchedEffect(updateState::class) {
        when (updateState) {
            is UpdateUiState.Available,
            is UpdateUiState.UpToDate,
            is UpdateUiState.Error,
            is UpdateUiState.Downloading,
            is UpdateUiState.Ready,
            -> runCatching { updateButtonFocus.requestFocus() }
            else -> Unit
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(activePalette.bg)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 48.dp, vertical = 28.dp),
        verticalArrangement = Arrangement.spacedBy(24.dp),
    ) {
        // Cabecera
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                BootLeagueMark(palette = activePalette)
                Text(
                    text = "Ajustes",
                    style = MaterialTheme.typography.headlineSmall,
                    color = activePalette.ink,
                )
            }
            if (onBack != null) {
                TvButton(
                    text = "Volver",
                    variant = TvButtonVariant.Secondary,
                    onClick = onBack,
                )
            }
        }

        SectionDivider()

        // Sección 1: Selector de tema (6 paletas BootLeague)
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(
                text = "Tema visual",
                style = MaterialTheme.typography.titleLarge,
                color = activePalette.ink,
            )
            Text(
                text = "Se aplica al instante y se guarda en este dispositivo.",
                style = MaterialTheme.typography.bodyMedium,
                color = activePalette.ink2,
            )
            val rows = BootLeaguePalettes.All.chunked(3)
            rows.forEach { rowPalettes ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    rowPalettes.forEach { item ->
                        ThemeSwatchCard(
                            palette = item,
                            selected = item.id == palette.id,
                            onClick = { onSelectPalette(item) },
                            modifier = Modifier.weight(1f),
                        )
                    }
                    repeat(3 - rowPalettes.size) {
                        Spacer(modifier = Modifier.weight(1f))
                    }
                }
            }
        }

        SectionDivider()

        // Sección 2: Conexión al gateway (campos seguros para mando)
        Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
            Text(
                text = "Conexión al gateway",
                style = MaterialTheme.typography.titleLarge,
                color = activePalette.ink,
            )
            Text(
                text = "URL por Tailscale o LAN y acceso con código de 6 dígitos o token Bearer. La clave no va en la query.",
                style = MaterialTheme.typography.bodyMedium,
                color = activePalette.ink2,
            )

            SettingsField(
                label = "URL del gateway",
                value = ui.gatewayUrl,
                placeholder = "https://pc.casa.tail1234.ts.net",
                onValueChange = onGatewayChange,
                keyboardType = KeyboardType.Uri,
            )

            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                TvChip(
                    text = "Código de 6 dígitos",
                    selected = ui.authMode == ConnectionAuthMode.Pairing,
                    onClick = { onAuthModeChange(ConnectionAuthMode.Pairing) },
                )
                TvChip(
                    text = "Token manual",
                    selected = ui.authMode == ConnectionAuthMode.Token,
                    onClick = { onAuthModeChange(ConnectionAuthMode.Token) },
                )
            }

            when (ui.authMode) {
                ConnectionAuthMode.Pairing -> {
                    SettingsField(
                        label = "Código de emparejamiento",
                        value = ui.pairingCode,
                        placeholder = "123456",
                        onValueChange = onPairingCodeChange,
                        keyboardType = KeyboardType.Number,
                    )
                    Text(
                        text = "Pide el código en la PWA (Ajustes del gateway). Solo dígitos, 6 posiciones.",
                        style = MaterialTheme.typography.bodySmall,
                        color = activePalette.ink2,
                    )
                }
                ConnectionAuthMode.Token -> {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.Bottom,
                    ) {
                        Box(modifier = Modifier.weight(1f)) {
                            SettingsPasswordField(
                                label = "Token Bearer",
                                value = ui.token,
                                placeholder = "clave del compose",
                                onValueChange = onTokenChange,
                                revealed = tokenVisible,
                            )
                        }
                        TvButton(
                            text = if (tokenVisible) "Ocultar" else "Mostrar",
                            variant = TvButtonVariant.Secondary,
                            onClick = { tokenVisible = !tokenVisible },
                        )
                    }
                }
            }

            ui.status?.let { statusText ->
                Text(
                    text = statusText,
                    style = MaterialTheme.typography.bodyMedium,
                    color = activePalette.primary,
                )
            }

            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                when (ui.authMode) {
                    ConnectionAuthMode.Pairing -> {
                        TvButton(
                            text = if (ui.busy) "Canjeando…" else "Canjear código y guardar",
                            variant = TvButtonVariant.Primary,
                            onClick = onRedeemPairingAndSave,
                            enabled = !ui.busy && ui.pairingCode.length == 6,
                        )
                    }
                    ConnectionAuthMode.Token -> {
                        TvButton(
                            text = if (ui.busy) "Probando…" else "Probar conexión",
                            variant = TvButtonVariant.Secondary,
                            onClick = onTest,
                            enabled = !ui.busy,
                        )
                        TvButton(
                            text = "Guardar y continuar",
                            variant = TvButtonVariant.Primary,
                            onClick = onSave,
                            enabled = !ui.busy,
                        )
                    }
                }
            }
        }

        SectionDivider()

        // Sección 3: Actualización OTA
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(
                text = "Actualización de la app",
                style = MaterialTheme.typography.titleLarge,
                color = activePalette.ink,
            )
            UpdateSection(
                state = updateState,
                modifier = Modifier.focusRequester(updateButtonFocus),
                onCheckUpdate = onCheckUpdate,
                onDownloadUpdate = onDownloadUpdate,
                onCancelDownload = onCancelDownload,
                updateDownloadInProgress = updateDownloadInProgress,
                onInstallUpdate = onInstallUpdate,
                onDismissUpdateStatus = onDismissUpdateStatus,
            )
        }

        Spacer(modifier = Modifier.height(16.dp))
    }
}

@Composable
private fun SectionDivider() {
    val palette = BootLeagueThemeTokens.palette
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(1.dp)
            .background(palette.line),
    )
}

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
private fun UpdateSection(
    state: UpdateUiState,
    modifier: Modifier = Modifier,
    onCheckUpdate: () -> Unit,
    onDownloadUpdate: () -> Unit,
    onCancelDownload: () -> Unit,
    updateDownloadInProgress: Boolean,
    onInstallUpdate: (File) -> Unit,
    onDismissUpdateStatus: () -> Unit,
) {
    val palette = BootLeagueThemeTokens.palette
    when (state) {
        UpdateUiState.Idle -> {
            TvButton(
                text = "Buscar actualización",
                variant = TvButtonVariant.Secondary,
                onClick = onCheckUpdate,
                modifier = modifier,
            )
        }
        UpdateUiState.Checking -> {
            TvButton(
                text = "Comprobando…",
                variant = TvButtonVariant.Secondary,
                onClick = { },
                enabled = false,
                modifier = modifier,
            )
        }
        UpdateUiState.UpToDate -> {
            Text(
                text = "Ya tienes la última versión publicada para Android TV.",
                style = MaterialTheme.typography.bodyMedium,
                color = palette.tierOk,
            )
            TvButton(
                text = "Buscar actualización",
                variant = TvButtonVariant.Secondary,
                onClick = onDismissUpdateStatus,
                modifier = modifier,
            )
        }
        is UpdateUiState.Available -> {
            Text(
                text = "Hay una actualización: ${state.versionName}",
                style = MaterialTheme.typography.titleMedium,
                color = palette.primary,
            )
            Text(
                text = state.notes,
                style = MaterialTheme.typography.bodyMedium,
                color = palette.ink2,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                TvButton(
                    text = if (updateDownloadInProgress) "Descargando…" else "Descargar e instalar",
                    variant = TvButtonVariant.Primary,
                    onClick = onDownloadUpdate,
                    enabled = !updateDownloadInProgress,
                    modifier = modifier,
                )
                TvButton(
                    text = "Ahora no",
                    variant = TvButtonVariant.Secondary,
                    onClick = onDismissUpdateStatus,
                )
            }
        }
        is UpdateUiState.Downloading -> {
            Text(
                text = state.label,
                style = MaterialTheme.typography.bodyMedium,
                color = palette.ink,
            )
            TvButton(
                text = "Cancelar descarga",
                variant = TvButtonVariant.Secondary,
                onClick = onCancelDownload,
                modifier = modifier,
            )
        }
        UpdateUiState.Verifying -> {
            TvButton(
                text = "Verificando APK…",
                variant = TvButtonVariant.Secondary,
                onClick = { },
                enabled = false,
                modifier = modifier,
            )
        }
        is UpdateUiState.Ready -> {
            Text(
                text = "APK verificado. Se abrirá el instalador del sistema.",
                style = MaterialTheme.typography.bodyMedium,
                color = palette.tierOk,
            )
            TvButton(
                text = "Instalar ahora",
                variant = TvButtonVariant.Primary,
                onClick = { onInstallUpdate(state.apkFile) },
                modifier = modifier,
            )
        }
        is UpdateUiState.Error -> {
            Text(
                text = state.message,
                style = MaterialTheme.typography.bodyMedium,
                color = palette.tierBad,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                if (state.canRetry) {
                    TvButton(
                        text = "Reintentar",
                        variant = TvButtonVariant.Primary,
                        onClick = onCheckUpdate,
                        modifier = modifier,
                    )
                }
                TvButton(
                    text = "Cerrar",
                    variant = TvButtonVariant.Secondary,
                    onClick = onDismissUpdateStatus,
                    modifier = if (!state.canRetry) modifier else Modifier,
                )
            }
        }
    }
}