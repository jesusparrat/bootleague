package es.bootleague.tv.ui

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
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
import es.bootleague.tv.ui.theme.FlagYellow
import es.bootleague.tv.ui.theme.InkLight
import es.bootleague.tv.ui.theme.InkMuted
import es.bootleague.tv.ui.theme.RuleDark

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
fun SettingsField(
    label: String,
    value: String,
    placeholder: String,
    onValueChange: (String) -> Unit,
    visualTransformation: VisualTransformation = VisualTransformation.None,
) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Text(text = label, modifier = Modifier.padding(bottom = 8.dp))
        val focused = remember { mutableStateOf(false) }
        val shape = RoundedCornerShape(2.dp)
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .border(
                    width = if (focused.value) 2.dp else 1.dp,
                    color = if (focused.value) FlagYellow else RuleDark,
                    shape = shape,
                )
                .padding(horizontal = 16.dp, vertical = 14.dp),
        ) {
            if (value.isEmpty()) {
                Text(text = placeholder, color = InkMuted)
            }
            BasicTextField(
                value = value,
                onValueChange = onValueChange,
                modifier = Modifier
                    .fillMaxWidth()
                    .onFocusChanged { focused.value = it.isFocused },
                textStyle = MaterialTheme.typography.bodyLarge.copy(color = InkLight),
                cursorBrush = SolidColor(FlagYellow),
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