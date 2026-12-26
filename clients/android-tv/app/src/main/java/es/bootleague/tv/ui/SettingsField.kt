package es.bootleague.tv.ui

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Text
import es.bootleague.tv.ui.components.TvShape
import es.bootleague.tv.ui.theme.BootLeagueThemeTokens

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
fun SettingsField(
    label: String,
    value: String,
    placeholder: String,
    onValueChange: (String) -> Unit,
    visualTransformation: VisualTransformation = VisualTransformation.None,
) {
    val palette = BootLeagueThemeTokens.palette
    Column(modifier = Modifier.fillMaxWidth()) {
        Text(text = label, color = palette.ink, modifier = Modifier.padding(bottom = 8.dp))
        val focused = remember { mutableStateOf(false) }
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .border(
                    width = if (focused.value) 3.dp else 1.dp,
                    color = if (focused.value) palette.primary else palette.lineStrong,
                    shape = TvShape,
                )
                .padding(horizontal = 16.dp, vertical = 14.dp),
        ) {
            if (value.isEmpty()) {
                Text(text = placeholder, color = palette.ink2)
            }
            BasicTextField(
                value = value,
                onValueChange = onValueChange,
                modifier = Modifier
                    .fillMaxWidth()
                    .onFocusChanged { focused.value = it.isFocused },
                textStyle = MaterialTheme.typography.bodyLarge.copy(color = palette.ink),
                cursorBrush = SolidColor(palette.primary),
                singleLine = true,
                visualTransformation = visualTransformation,
            )
        }
    }
}

@Composable
fun SettingsPasswordField(
    label: String,
    value: String,
    placeholder: String,
    onValueChange: (String) -> Unit,
    revealed: Boolean,
) {
    SettingsField(
        label = label,
        value = value,
        placeholder = placeholder,
        onValueChange = onValueChange,
        visualTransformation = if (revealed) VisualTransformation.None else PasswordVisualTransformation(),
    )
}