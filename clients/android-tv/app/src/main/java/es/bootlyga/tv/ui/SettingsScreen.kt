package es.bootlyga.tv.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.tv.material3.Button
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.OutlinedButton
import androidx.tv.material3.Text
import es.bootlyga.tv.ConnectionUi

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
fun SettingsScreen(
    ui: ConnectionUi,
    onGatewayChange: (String) -> Unit,
    onTokenChange: (String) -> Unit,
    onTest: () -> Unit,
    onSave: () -> Unit,
    onBack: (() -> Unit)?,
) {
    var tokenVisible by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(48.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        Text(text = "Conexión al gateway")
        Text(
            text = "URL del gateway en la LAN o por Tailscale, y el token Bearer. La clave no va en la query.",
            modifier = Modifier.fillMaxWidth(),
        )
        SettingsField(
            label = "URL del gateway",
            value = ui.gatewayUrl,
            placeholder = "http://100.64.0.5:8080",
            onValueChange = onGatewayChange,
        )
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
        ui.status?.let { Text(text = it) }
        Button(onClick = onTest, enabled = !ui.busy) {
            Text(if (ui.busy) "Probando…" else "Probar conexión")
        }
        Button(onClick = onSave) {
            Text("Guardar y continuar")
        }
        if (onBack != null) {
            OutlinedButton(onClick = onBack) {
                Text("Volver")
            }
        }
    }
}