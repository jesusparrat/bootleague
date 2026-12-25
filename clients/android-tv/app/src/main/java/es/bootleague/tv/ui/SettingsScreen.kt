package es.bootleague.tv.ui

import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.unit.dp
import androidx.tv.material3.Button
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.OutlinedButton
import androidx.tv.material3.Text
import es.bootleague.tv.ConnectionAuthMode
import es.bootleague.tv.ConnectionUi
import es.bootleague.tv.update.UpdateUiState
import java.io.File

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
fun SettingsScreen(
    ui: ConnectionUi,
    updateState: UpdateUiState,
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
            .verticalScroll(rememberScrollState())
            .padding(48.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        Text(text = "Conexión al gateway")
        Text(
            text = "URL del gateway por Tailscale o LAN, y acceso con código de 6 dígitos o token Bearer. La clave no va en la query.",
            modifier = Modifier.fillMaxWidth(),
        )
        SettingsField(
            label = "URL del gateway",
            value = ui.gatewayUrl,
            placeholder = "https://pc.casa.tail1234.ts.net",
            onValueChange = onGatewayChange,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            if (ui.authMode == ConnectionAuthMode.Pairing) {
                Button(onClick = { }) { Text("Código de 6 dígitos") }
            } else {
                OutlinedButton(onClick = { onAuthModeChange(ConnectionAuthMode.Pairing) }) {
                    Text("Código de 6 dígitos")
                }
            }
            if (ui.authMode == ConnectionAuthMode.Token) {
                Button(onClick = { }) { Text("Token manual") }
            } else {
                OutlinedButton(onClick = { onAuthModeChange(ConnectionAuthMode.Token) }) {
                    Text("Token manual")
                }
            }
        }
        when (ui.authMode) {
            ConnectionAuthMode.Pairing -> {
                SettingsField(
                    label = "Código de emparejamiento",
                    value = ui.pairingCode,
                    placeholder = "123456",
                    onValueChange = onPairingCodeChange,
                )
                Text(
                    text = "Pide el código en la PWA (Ajustes del gateway). Solo dígitos, 6 posiciones.",
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            ConnectionAuthMode.Token -> {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        SettingsPasswordField(
                            label = "Token Bearer",
                            value = ui.token,
                            placeholder = "clave del compose",
                            onValueChange = onTokenChange,
                            revealed = tokenVisible,
                        )
                    }
                    OutlinedButton(onClick = { tokenVisible = !tokenVisible }) {
                        Text(if (tokenVisible) "Ocultar" else "Mostrar")
                    }
                }
            }
        }
        ui.status?.let { Text(text = it) }
        when (ui.authMode) {
            ConnectionAuthMode.Pairing -> {
                Button(
                    onClick = onRedeemPairingAndSave,
                    enabled = !ui.busy && ui.pairingCode.length == 6,
                ) {
                    Text(if (ui.busy) "Canjeando…" else "Canjear código y guardar")
                }
            }
            ConnectionAuthMode.Token -> {
                Button(onClick = onTest, enabled = !ui.busy) {
                    Text(if (ui.busy) "Probando…" else "Probar conexión")
                }
                Button(onClick = onSave, enabled = !ui.busy) {
                    Text("Guardar y continuar")
                }
            }
        }
        if (onBack != null) {
            OutlinedButton(onClick = onBack) {
                Text("Volver")
            }
        }

        Text(text = "Actualización de la app")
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
    when (state) {
        UpdateUiState.Idle -> {
            Button(
                onClick = onCheckUpdate,
                modifier = modifier,
            ) {
                Text("Buscar actualización")
            }
        }
        UpdateUiState.Checking -> {
            Button(onClick = { }, enabled = false, modifier = modifier) {
                Text("Comprobando…")
            }
        }
        UpdateUiState.UpToDate -> {
            Text(text = "Ya tienes la última versión publicada para Android TV.")
            Button(onClick = onDismissUpdateStatus, modifier = modifier) {
                Text("Buscar actualización")
            }
        }
        is UpdateUiState.Available -> {
            Text(text = "Hay una actualización: ${state.versionName}")
            Text(text = state.notes)
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Button(
                    onClick = onDownloadUpdate,
                    enabled = !updateDownloadInProgress,
                    modifier = modifier,
                ) {
                    Text(if (updateDownloadInProgress) "Descargando…" else "Descargar e instalar")
                }
                OutlinedButton(onClick = onDismissUpdateStatus) {
                    Text("Ahora no")
                }
            }
        }
        is UpdateUiState.Downloading -> {
            Text(text = state.label)
            OutlinedButton(
                onClick = onCancelDownload,
                modifier = modifier,
            ) {
                Text("Cancelar descarga")
            }
        }
        UpdateUiState.Verifying -> {
            Button(onClick = { }, enabled = false, modifier = modifier) {
                Text("Verificando APK…")
            }
        }
        is UpdateUiState.Ready -> {
            Text(text = "APK verificado. Se abrirá el instalador del sistema.")
            Button(onClick = { onInstallUpdate(state.apkFile) }, modifier = modifier) {
                Text("Instalar ahora")
            }
        }
        is UpdateUiState.Error -> {
            Text(text = state.message)
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                if (state.canRetry) {
                    Button(onClick = onCheckUpdate, modifier = modifier) {
                        Text("Reintentar")
                    }
                }
                OutlinedButton(
                    onClick = onDismissUpdateStatus,
                    modifier = if (!state.canRetry) modifier else Modifier,
                ) {
                    Text("Cerrar")
                }
            }
        }
    }
}