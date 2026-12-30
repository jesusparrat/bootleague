package es.bootleague.tv.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Text
import es.bootleague.tv.BuildConfig
import es.bootleague.tv.ConnectionAuthMode
import es.bootleague.tv.ConnectionUi
import es.bootleague.tv.connection.DefaultServerConfig
import es.bootleague.tv.connection.ServerOption
import es.bootleague.tv.gateway.GatewayUrl
import es.bootleague.tv.ui.components.BootLeagueMark
import es.bootleague.tv.ui.components.ThemeSwatchCard
import es.bootleague.tv.ui.components.TvButton
import es.bootleague.tv.ui.components.TvButtonVariant
import es.bootleague.tv.ui.components.TvChip
import es.bootleague.tv.ui.components.TvShape
import es.bootleague.tv.ui.theme.BootLeaguePalette
import es.bootleague.tv.ui.theme.BootLeaguePalettes
import es.bootleague.tv.ui.theme.BootLeagueThemeTokens
import es.bootleague.tv.update.UpdateUiState
import java.io.File

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
fun SettingsScreen(
    ui: ConnectionUi,
    isConfigured: Boolean,
    channelCount: Int,
    sourceCount: Int,
    palette: BootLeaguePalette,
    updateState: UpdateUiState,
    onSelectPalette: (BootLeaguePalette) -> Unit,
    onGatewayChange: (String) -> Unit,
    onSelectServer: (String) -> Unit,
    onTokenChange: (String) -> Unit,
    onAuthModeChange: (ConnectionAuthMode) -> Unit,
    onTest: () -> Unit,
    onSave: () -> Unit,
    onStartDeviceFlow: () -> Unit,
    onCancelDeviceFlow: () -> Unit,
    onUnlink: () -> Unit,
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
    var panelState by remember(isConfigured) {
        mutableStateOf(SettingsPanelStateMachine.initial(isConfigured))
    }
    var editingWelcomeServer by remember {
        mutableStateOf(ui.gatewayUrl.isBlank() || ui.requiresServerChange)
    }
    LaunchedEffect(ui.requiresServerChange) {
        if (ui.requiresServerChange) {
            editingWelcomeServer = true
        }
    }
    val serverOptions = remember(ui.defaultServerUrl, ui.serverHistory, ui.gatewayUrl) {
        DefaultServerConfig.buildServerOptions(
            defaultServerUrl = ui.defaultServerUrl,
            history = ui.serverHistory,
            currentUrl = ui.gatewayUrl,
        )
    }

    val initialFocus = remember { FocusRequester() }
    val unlinkCancelFocus = remember { FocusRequester() }
    val updateButtonFocus = remember { FocusRequester() }
    var lastObservedUpdateClass by remember { mutableStateOf(updateState::class) }

    // Foco inicial: "URL del servidor" en bienvenida (campo seguro, no abre teclado) o "Volver" en Ajustes
    LaunchedEffect(isConfigured) {
        withFrameNanos { }
        runCatching { initialFocus.requestFocus() }
    }

    // Al abrir la confirmación de desvinculación, el foco inicial cae en "Cancelar"
    LaunchedEffect(panelState.confirmingUnlink) {
        if (panelState.confirmingUnlink) {
            withFrameNanos { }
            runCatching { unlinkCancelFocus.requestFocus() }
        }
    }

    // Solo re-enfoca el bloque OTA ante transiciones reales (no al montar Ajustes con estado previo)
    LaunchedEffect(updateState::class) {
        val currentClass = updateState::class
        if (currentClass == lastObservedUpdateClass) return@LaunchedEffect
        lastObservedUpdateClass = currentClass
        when (updateState) {
            is UpdateUiState.Available,
            is UpdateUiState.UpToDate,
            is UpdateUiState.Error,
            is UpdateUiState.Downloading,
            is UpdateUiState.Ready,
            -> {
                withFrameNanos { }
                runCatching { updateButtonFocus.requestFocus() }
            }
            else -> Unit
        }
    }

    // Back cierra primero confirmación, luego panel de conexión desplegado, y por último vuelve a Home.
    // Si un SettingsField está en modo edición, su BackHandler interno se ejecuta antes.
    val handleBack = panelState.confirmingUnlink ||
        (!isConfigured && WelcomeFocusPolicy.shouldHandleWelcomeBack(
            editingWelcomeServer = editingWelcomeServer,
            requiresServerChange = ui.requiresServerChange,
            gatewayUrl = ui.gatewayUrl,
        )) ||
        (isConfigured && panelState.connectionPanel != ConnectionEditPanel.Collapsed) ||
        (isConfigured && onBack != null)

    BackHandler(enabled = handleBack) {
        if (!isConfigured) {
            if (WelcomeFocusPolicy.shouldCloseWelcomeEditorOnBack(
                    editingWelcomeServer = editingWelcomeServer,
                    requiresServerChange = ui.requiresServerChange,
                    gatewayUrl = ui.gatewayUrl,
                )
            ) {
                editingWelcomeServer = false
            }
            return@BackHandler
        }
        val (next, outcome) = SettingsPanelStateMachine.onBackPressed(panelState)
        panelState = next
        if (outcome == SettingsBackOutcome.ExitSettings) {
            onBack?.invoke()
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
        if (!isConfigured) {
            // Modo bienvenida (dispositivo sin emparejar)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    BootLeagueMark(
                        palette = activePalette,
                        barWidth = 6.dp,
                        barGap = 3.dp,
                        shortBarHeight = 14.dp,
                        tallBarHeight = 26.dp,
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            text = "Bienvenido a BootLeague",
                            style = MaterialTheme.typography.headlineSmall,
                            color = activePalette.ink,
                        )
                        Text(
                            text = "Conecta esta tele con tu servidor de BootLeague mostrando un código de 8 caracteres para aprobarlo desde el móvil.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = activePalette.ink2,
                        )
                    }
                }
            }

            SectionDivider()

            val showWelcomeServerEditor = WelcomeFocusPolicy.showServerEditor(
                editingWelcomeServer = editingWelcomeServer,
                requiresServerChange = ui.requiresServerChange,
                gatewayUrl = ui.gatewayUrl,
                authMode = ui.authMode,
            )
            val welcomeInitialFocusTarget = WelcomeFocusPolicy.resolveInitialFocusTarget(
                editingWelcomeServer = editingWelcomeServer,
                requiresServerChange = ui.requiresServerChange,
                gatewayUrl = ui.gatewayUrl,
                authMode = ui.authMode,
            )
            val isDefaultSelected = ui.defaultServerUrl.isNotBlank() &&
                GatewayUrl.sameOrigin(ui.gatewayUrl, ui.defaultServerUrl)

            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                if (!showWelcomeServerEditor) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(TvShape)
                            .background(activePalette.surface)
                            .border(1.dp, activePalette.lineStrong, TvShape)
                            .padding(horizontal = 20.dp, vertical = 14.dp),
                    ) {
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(
                                text = if (isDefaultSelected) "Servidor por defecto listo" else "Servidor seleccionado",
                                style = MaterialTheme.typography.labelLarge,
                                color = activePalette.ink2,
                            )
                            Text(
                                text = ui.gatewayUrl,
                                style = MaterialTheme.typography.titleMedium,
                                color = activePalette.ink,
                            )
                        }
                    }
                } else {
                    if (serverOptions.isNotEmpty()) {
                        ServerOptionSelector(
                            options = serverOptions,
                            onSelect = { url ->
                                onSelectServer(url)
                                editingWelcomeServer = false
                            },
                        )
                    }
                    SettingsField(
                        label = "URL del servidor",
                        value = ui.gatewayUrl,
                        placeholder = "https://pc.casa.tail1234.ts.net",
                        onValueChange = onGatewayChange,
                        keyboardType = KeyboardType.Uri,
                        fieldFocusRequester = if (
                            welcomeInitialFocusTarget == WelcomeInitialFocusTarget.ServerUrlField
                        ) {
                            initialFocus
                        } else {
                            null
                        },
                    )
                }

                when (ui.authMode) {
                    ConnectionAuthMode.DeviceFlow -> {
                        val flow = ui.deviceFlow
                        if (flow.userCode != null) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(TvShape)
                                    .background(activePalette.surface)
                                    .border(1.dp, activePalette.lineStrong, TvShape)
                                    .padding(horizontal = 24.dp, vertical = 20.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    text = "Código para vincular esta TV",
                                    style = MaterialTheme.typography.labelLarge,
                                    color = activePalette.ink2,
                                )
                                Text(
                                    text = flow.userCode,
                                    style = MaterialTheme.typography.displaySmall,
                                    color = activePalette.primary,
                                )
                                Text(
                                    text = if (flow.expired) {
                                        "El código ha caducado. Genera uno nuevo para continuar."
                                    } else {
                                        "En tu móvil abre BootLeague > Ajustes > Vincular TV e introduce este código (caduca en 10 min)."
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = activePalette.ink2,
                                )
                            }
                        } else {
                            Text(
                                text = "Pulsa «Obtener código para vincular» y aprueba esta TV desde BootLeague en tu móvil sin escribir contraseñas con el mando.",
                                style = MaterialTheme.typography.bodySmall,
                                color = activePalette.ink2,
                            )
                        }
                    }
                    ConnectionAuthMode.Token -> {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                            verticalAlignment = Alignment.Bottom,
                        ) {
                            Box(modifier = Modifier.weight(1f)) {
                                SettingsPasswordField(
                                    label = "Clave de acceso",
                                    value = ui.token,
                                    placeholder = "Clave de acceso del servidor",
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
                        ConnectionAuthMode.DeviceFlow -> {
                            val flow = ui.deviceFlow
                            TvButton(
                                text = when {
                                    ui.busy -> "Generando..."
                                    flow.userCode != null -> "Generar nuevo código"
                                    else -> "Obtener código para vincular"
                                },
                                variant = TvButtonVariant.Primary,
                                onClick = onStartDeviceFlow,
                                enabled = !ui.busy && ui.gatewayUrl.isNotBlank(),
                                modifier = if (
                                    welcomeInitialFocusTarget == WelcomeInitialFocusTarget.DeviceFlowPrimaryButton
                                ) {
                                    Modifier.focusRequester(initialFocus)
                                } else {
                                    Modifier
                                },
                            )
                            if (flow.polling) {
                                TvButton(
                                    text = "Cancelar",
                                    variant = TvButtonVariant.Secondary,
                                    onClick = onCancelDeviceFlow,
                                )
                            }
                            if (!showWelcomeServerEditor) {
                                TvButton(
                                    text = "Cambiar servidor",
                                    variant = TvButtonVariant.Secondary,
                                    onClick = { editingWelcomeServer = true },
                                )
                            } else if (ui.gatewayUrl.isNotBlank() && !ui.requiresServerChange) {
                                TvButton(
                                    text = "Ocultar servidor",
                                    variant = TvButtonVariant.Secondary,
                                    onClick = { editingWelcomeServer = false },
                                )
                            }
                            TvButton(
                                text = "Clave manual",
                                variant = TvButtonVariant.Secondary,
                                onClick = { onAuthModeChange(ConnectionAuthMode.Token) },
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
                            TvButton(
                                text = "Vincular desde móvil",
                                variant = TvButtonVariant.Secondary,
                                onClick = { onAuthModeChange(ConnectionAuthMode.DeviceFlow) },
                            )
                        }
                    }
                }
            }

            SectionDivider()

            ThemeSelectorSection(
                palette = palette,
                onSelectPalette = onSelectPalette,
            )

            SectionDivider()

            UpdateSectionWrapper(
                updateState = updateState,
                updateButtonFocus = updateButtonFocus,
                onCheckUpdate = onCheckUpdate,
                onDownloadUpdate = onDownloadUpdate,
                onCancelDownload = onCancelDownload,
                updateDownloadInProgress = updateDownloadInProgress,
                onInstallUpdate = onInstallUpdate,
                onDismissUpdateStatus = onDismissUpdateStatus,
            )

            SectionDivider()

            DiagnosticsSection(
                gatewayUrl = ui.gatewayUrl,
                channelCount = channelCount,
                sourceCount = sourceCount,
            )
        } else {
            // Modo Ajustes (dispositivo ya emparejado)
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
                        modifier = Modifier.focusRequester(initialFocus),
                    )
                }
            }

            SectionDivider()

            ThemeSelectorSection(
                palette = palette,
                onSelectPalette = onSelectPalette,
            )

            SectionDivider()

            // Sección Conexión (campos ocultos hasta pulsar "Cambiar servidor" o "Volver a emparejar")
            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                Text(
                    text = "Conexión",
                    style = MaterialTheme.typography.titleLarge,
                    color = activePalette.ink,
                )

                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(TvShape)
                        .background(activePalette.surface)
                        .border(1.dp, activePalette.lineStrong, TvShape)
                        .padding(horizontal = 20.dp, vertical = 14.dp),
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            text = ui.gatewayUrl.ifBlank { "Sin servidor" },
                            style = MaterialTheme.typography.titleMedium,
                            color = activePalette.ink,
                        )
                        Text(
                            text = ui.status ?: "Conectado a tu servidor.",
                            style = MaterialTheme.typography.bodySmall,
                            color = activePalette.ink2,
                        )
                    }
                }

                when {
                    panelState.confirmingUnlink -> {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(TvShape)
                                .background(activePalette.surface)
                                .border(2.dp, activePalette.tierBad, TvShape)
                                .padding(horizontal = 20.dp, vertical = 16.dp),
                        ) {
                            Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                                Text(
                                    text = "¿Desvincular este dispositivo?",
                                    style = MaterialTheme.typography.titleMedium,
                                    color = activePalette.ink,
                                )
                                Text(
                                    text = "Se borrarán la dirección y la clave guardadas en esta tele. El tema visual se conserva.",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = activePalette.ink2,
                                )
                                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                    TvButton(
                                        text = "Cancelar",
                                        variant = TvButtonVariant.Primary,
                                        onClick = {
                                            panelState = SettingsPanelStateMachine.cancelUnlink(panelState)
                                        },
                                        modifier = Modifier.focusRequester(unlinkCancelFocus),
                                    )
                                    TvButton(
                                        text = "Confirmar",
                                        variant = TvButtonVariant.Secondary,
                                        onClick = {
                                            editingWelcomeServer = ui.defaultServerUrl.isBlank()
                                            onUnlink()
                                        },
                                    )
                                }
                            }
                        }
                    }
                    panelState.showsConnectionFields -> {
                        if (serverOptions.isNotEmpty()) {
                            ServerOptionSelector(
                                options = serverOptions,
                                onSelect = onSelectServer,
                            )
                        }
                        SettingsField(
                            label = "URL del servidor",
                            value = ui.gatewayUrl,
                            placeholder = "https://pc.casa.tail1234.ts.net",
                            onValueChange = { nextUrl ->
                                editingWelcomeServer = true
                                onGatewayChange(nextUrl)
                            },
                            keyboardType = KeyboardType.Uri,
                        )

                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            TvChip(
                                text = "Vincular desde móvil",
                                selected = ui.authMode == ConnectionAuthMode.DeviceFlow,
                                onClick = { onAuthModeChange(ConnectionAuthMode.DeviceFlow) },
                            )
                            TvChip(
                                text = "Clave manual",
                                selected = ui.authMode == ConnectionAuthMode.Token,
                                onClick = { onAuthModeChange(ConnectionAuthMode.Token) },
                            )
                        }

                        when (ui.authMode) {
                            ConnectionAuthMode.DeviceFlow -> {
                                val flow = ui.deviceFlow
                                if (flow.userCode != null) {
                                    Column(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clip(TvShape)
                                            .background(activePalette.surface)
                                            .border(1.dp, activePalette.lineStrong, TvShape)
                                            .padding(horizontal = 24.dp, vertical = 18.dp),
                                        verticalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        Text(
                                            text = "Código para vincular esta TV",
                                            style = MaterialTheme.typography.labelLarge,
                                            color = activePalette.ink2,
                                        )
                                        Text(
                                            text = flow.userCode,
                                            style = MaterialTheme.typography.displaySmall,
                                            color = activePalette.primary,
                                        )
                                        Text(
                                            text = if (flow.expired) {
                                                "El código ha caducado. Genera uno nuevo."
                                            } else {
                                                "En tu móvil abre BootLeague > Ajustes > Vincular TV e introduce este código (10 min)."
                                            },
                                            style = MaterialTheme.typography.bodySmall,
                                            color = activePalette.ink2,
                                        )
                                    }
                                } else {
                                    Text(
                                        text = "Genera un código de 8 caracteres para vincular esta TV desde tu móvil.",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = activePalette.ink2,
                                    )
                                }
                            }
                            ConnectionAuthMode.Token -> {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                    verticalAlignment = Alignment.Bottom,
                                ) {
                                    Box(modifier = Modifier.weight(1f)) {
                                        SettingsPasswordField(
                                            label = "Clave de acceso",
                                            value = ui.token,
                                            placeholder = "Clave de acceso del servidor",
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
                                ConnectionAuthMode.DeviceFlow -> {
                                    val flow = ui.deviceFlow
                                    TvButton(
                                        text = when {
                                            ui.busy -> "Generando..."
                                            flow.userCode != null -> "Generar nuevo código"
                                            else -> "Obtener código para vincular"
                                        },
                                        variant = TvButtonVariant.Primary,
                                        onClick = onStartDeviceFlow,
                                        enabled = !ui.busy && ui.gatewayUrl.isNotBlank(),
                                    )
                                    if (flow.polling) {
                                        TvButton(
                                            text = "Cancelar",
                                            variant = TvButtonVariant.Secondary,
                                            onClick = onCancelDeviceFlow,
                                        )
                                    }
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
                            if (channelCount == 0 && onBack != null) {
                                TvButton(
                                    text = "Ir a canales",
                                    variant = TvButtonVariant.Secondary,
                                    onClick = onBack,
                                )
                            }
                            TvButton(
                                text = "Cerrar edición",
                                variant = TvButtonVariant.Secondary,
                                onClick = {
                                    panelState = SettingsPanelStateMachine.closeConnectionPanel(panelState)
                                },
                            )
                        }
                    }
                    else -> {
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            if (channelCount == 0 && onBack != null) {
                                TvButton(
                                    text = "Ir a canales",
                                    variant = TvButtonVariant.Primary,
                                    onClick = onBack,
                                )
                            }
                            TvButton(
                                text = "Cambiar servidor",
                                variant = TvButtonVariant.Secondary,
                                onClick = {
                                    panelState = SettingsPanelStateMachine.openChangeServer(panelState)
                                },
                            )
                            TvButton(
                                text = "Volver a emparejar",
                                variant = TvButtonVariant.Secondary,
                                onClick = {
                                    onAuthModeChange(ConnectionAuthMode.DeviceFlow)
                                    panelState = SettingsPanelStateMachine.openRepair(panelState)
                                },
                            )
                            TvButton(
                                text = "Desvincular este dispositivo",
                                variant = TvButtonVariant.Secondary,
                                onClick = {
                                    panelState = SettingsPanelStateMachine.requestUnlink(panelState)
                                },
                            )
                        }
                    }
                }
            }

            SectionDivider()

            UpdateSectionWrapper(
                updateState = updateState,
                updateButtonFocus = updateButtonFocus,
                onCheckUpdate = onCheckUpdate,
                onDownloadUpdate = onDownloadUpdate,
                onCancelDownload = onCancelDownload,
                updateDownloadInProgress = updateDownloadInProgress,
                onInstallUpdate = onInstallUpdate,
                onDismissUpdateStatus = onDismissUpdateStatus,
            )

            SectionDivider()

            DiagnosticsSection(
                gatewayUrl = ui.gatewayUrl,
                channelCount = channelCount,
                sourceCount = sourceCount,
            )
        }

        Spacer(modifier = Modifier.height(16.dp))
    }
}

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
private fun ServerOptionSelector(
    options: List<ServerOption>,
    onSelect: (String) -> Unit,
) {
    val activePalette = BootLeagueThemeTokens.palette
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            text = "Servidores disponibles",
            style = MaterialTheme.typography.labelLarge,
            color = activePalette.ink2,
        )
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            options.forEach { option ->
                val label = if (option.isDefault) {
                    "Por defecto · ${option.url}"
                } else {
                    option.url
                }
                TvChip(
                    text = label,
                    selected = option.isCurrent,
                    onClick = { onSelect(option.url) },
                )
            }
        }
    }
}

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
private fun ThemeSelectorSection(
    palette: BootLeaguePalette,
    onSelectPalette: (BootLeaguePalette) -> Unit,
) {
    val activePalette = BootLeagueThemeTokens.palette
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
}

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
private fun DiagnosticsSection(
    gatewayUrl: String,
    channelCount: Int,
    sourceCount: Int,
) {
    val activePalette = BootLeagueThemeTokens.palette
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(
            text = "Diagnóstico",
            style = MaterialTheme.typography.titleLarge,
            color = activePalette.ink,
        )
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .clip(TvShape)
                .background(activePalette.surface)
                .border(1.dp, activePalette.lineStrong, TvShape)
                .padding(horizontal = 20.dp, vertical = 14.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    text = "Versión de la app: ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})",
                    style = MaterialTheme.typography.bodyMedium,
                    color = activePalette.ink,
                )
                Text(
                    text = "Servidor: ${gatewayUrl.ifBlank { "Sin configurar" }}",
                    style = MaterialTheme.typography.bodyMedium,
                    color = activePalette.ink2,
                )
                Text(
                    text = "Catálogo: $channelCount canales · $sourceCount fuentes",
                    style = MaterialTheme.typography.bodyMedium,
                    color = activePalette.ink2,
                )
            }
        }
    }
}

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
private fun UpdateSectionWrapper(
    updateState: UpdateUiState,
    updateButtonFocus: FocusRequester,
    onCheckUpdate: () -> Unit,
    onDownloadUpdate: () -> Unit,
    onCancelDownload: () -> Unit,
    updateDownloadInProgress: Boolean,
    onInstallUpdate: (File) -> Unit,
    onDismissUpdateStatus: () -> Unit,
) {
    val activePalette = BootLeagueThemeTokens.palette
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
                onClick = onCheckUpdate,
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
        is UpdateUiState.Ready -> {
            Text(
                text = "Actualización lista. Se abrirá el instalador del sistema.",
                style = MaterialTheme.typography.bodyMedium,
                color = palette.tierOk,
            )
            state.notice?.let { noticeText ->
                Text(
                    text = noticeText,
                    style = MaterialTheme.typography.bodyMedium,
                    color = palette.primary,
                )
            }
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