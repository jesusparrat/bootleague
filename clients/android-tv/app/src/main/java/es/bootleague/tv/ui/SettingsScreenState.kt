package es.bootleague.tv.ui

import es.bootleague.tv.ConnectionAuthMode

enum class WelcomeInitialFocusTarget {
    ServerUrlField,
    DeviceFlowPrimaryButton,
}

object WelcomeFocusPolicy {
    fun showServerEditor(
        editingWelcomeServer: Boolean,
        requiresServerChange: Boolean,
        gatewayUrl: String,
        authMode: ConnectionAuthMode,
    ): Boolean = editingWelcomeServer ||
        requiresServerChange ||
        gatewayUrl.isBlank() ||
        authMode == ConnectionAuthMode.Token

    fun resolveInitialFocusTarget(
        editingWelcomeServer: Boolean,
        requiresServerChange: Boolean,
        gatewayUrl: String,
        authMode: ConnectionAuthMode,
    ): WelcomeInitialFocusTarget {
        return if (showServerEditor(editingWelcomeServer, requiresServerChange, gatewayUrl, authMode)) {
            WelcomeInitialFocusTarget.ServerUrlField
        } else {
            WelcomeInitialFocusTarget.DeviceFlowPrimaryButton
        }
    }

    fun shouldHandleWelcomeBack(
        editingWelcomeServer: Boolean,
        requiresServerChange: Boolean,
        gatewayUrl: String,
    ): Boolean = requiresServerChange || (editingWelcomeServer && gatewayUrl.isNotBlank())

    fun shouldCloseWelcomeEditorOnBack(
        editingWelcomeServer: Boolean,
        requiresServerChange: Boolean,
        gatewayUrl: String,
    ): Boolean = !requiresServerChange && editingWelcomeServer && gatewayUrl.isNotBlank()
}

enum class ConnectionEditPanel {
    Collapsed,
    ChangeServer,
    Repair,
}

enum class SettingsBackOutcome {
    Consumed,
    ExitSettings,
}

data class SettingsPanelState(
    val isConfigured: Boolean,
    val connectionPanel: ConnectionEditPanel = ConnectionEditPanel.Collapsed,
    val confirmingUnlink: Boolean = false,
) {
    val showsConnectionFields: Boolean
        get() = !isConfigured || connectionPanel != ConnectionEditPanel.Collapsed
}

/**
 * Máquina de estados pura para la sección de conexión y confirmación de desvinculación en Ajustes.
 * Con conexión guardada, los campos editables permanecen ocultos hasta pulsar
 * "Cambiar servidor" o "Volver a emparejar".
 */
object SettingsPanelStateMachine {
    fun initial(isConfigured: Boolean): SettingsPanelState = SettingsPanelState(
        isConfigured = isConfigured,
        connectionPanel = ConnectionEditPanel.Collapsed,
        confirmingUnlink = false,
    )

    fun openChangeServer(state: SettingsPanelState): SettingsPanelState = state.copy(
        connectionPanel = ConnectionEditPanel.ChangeServer,
        confirmingUnlink = false,
    )

    fun openRepair(state: SettingsPanelState): SettingsPanelState = state.copy(
        connectionPanel = ConnectionEditPanel.Repair,
        confirmingUnlink = false,
    )

    fun closeConnectionPanel(state: SettingsPanelState): SettingsPanelState = state.copy(
        connectionPanel = ConnectionEditPanel.Collapsed,
    )

    fun requestUnlink(state: SettingsPanelState): SettingsPanelState {
        if (!state.isConfigured) return state
        return state.copy(
            confirmingUnlink = true,
            connectionPanel = ConnectionEditPanel.Collapsed,
        )
    }

    fun cancelUnlink(state: SettingsPanelState): SettingsPanelState = state.copy(
        confirmingUnlink = false,
    )

    fun onBackPressed(state: SettingsPanelState): Pair<SettingsPanelState, SettingsBackOutcome> {
        return when {
            state.confirmingUnlink -> {
                state.copy(confirmingUnlink = false) to SettingsBackOutcome.Consumed
            }
            state.isConfigured && state.connectionPanel != ConnectionEditPanel.Collapsed -> {
                state.copy(connectionPanel = ConnectionEditPanel.Collapsed) to SettingsBackOutcome.Consumed
            }
            state.isConfigured -> {
                state to SettingsBackOutcome.ExitSettings
            }
            else -> {
                state to SettingsBackOutcome.Consumed
            }
        }
    }
}
