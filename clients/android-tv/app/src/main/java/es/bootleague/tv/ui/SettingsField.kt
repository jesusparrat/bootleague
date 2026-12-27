package es.bootleague.tv.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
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
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Text
import es.bootleague.tv.ui.components.TvControlShape
import es.bootleague.tv.ui.components.TvFocusBorderWidth
import es.bootleague.tv.ui.components.TvFocusOffset
import es.bootleague.tv.ui.components.TvFocusOuterShape
import es.bootleague.tv.ui.theme.BootLeagueThemeTokens

data class SettingsFieldState(
    val focused: Boolean = false,
    val editing: Boolean = false,
)

/**
 * Máquina de estados pura para campos seguros en TV:
 * recibir foco con el D-pad nunca entra en edición; solo OK/Enter entra en edición
 * y Back/Done salen devolviendo el foco a la fila.
 */
object SettingsFieldStateMachine {
    fun onFocusChanged(state: SettingsFieldState, focused: Boolean): SettingsFieldState {
        return state.copy(focused = focused)
    }

    fun onConfirm(state: SettingsFieldState): SettingsFieldState {
        return state.copy(editing = true)
    }

    fun onExitEdit(state: SettingsFieldState): SettingsFieldState {
        return state.copy(editing = false)
    }
}

/**
 * Campo de texto seguro para mando de Android TV / Fire TV.
 * Pasar por encima con el D-pad NO abre el teclado en pantalla.
 * Solo al pulsar OK/Enter entra en modo edición; Back o Done cierran el teclado
 * y devuelven el foco al contenedor.
 */
@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
fun SettingsField(
    label: String,
    value: String,
    placeholder: String,
    onValueChange: (String) -> Unit,
    visualTransformation: VisualTransformation = VisualTransformation.None,
    keyboardType: KeyboardType = KeyboardType.Text,
    fieldFocusRequester: FocusRequester? = null,
) {
    val palette = BootLeagueThemeTokens.palette
    val keyboardController = LocalSoftwareKeyboardController.current
    val internalContainerFocus = remember { FocusRequester() }
    val containerFocus = fieldFocusRequester ?: internalContainerFocus
    val inputFocus = remember { FocusRequester() }

    var fieldState by remember { mutableStateOf(SettingsFieldState()) }
    var restoreFocusOnExit by remember { mutableStateOf(false) }
    var hadEditFocus by remember(fieldState.editing) { mutableStateOf(false) }

    fun exitEditing(restoreFocus: Boolean = true) {
        keyboardController?.hide()
        fieldState = SettingsFieldStateMachine.onExitEdit(fieldState)
        restoreFocusOnExit = restoreFocus
    }

    LaunchedEffect(fieldState.editing) {
        if (fieldState.editing) {
            withFrameNanos { }
            runCatching { inputFocus.requestFocus() }
            keyboardController?.show()
        } else if (restoreFocusOnExit) {
            restoreFocusOnExit = false
            withFrameNanos { }
            runCatching { containerFocus.requestFocus() }
        }
    }

    BackHandler(enabled = fieldState.editing) {
        exitEditing(restoreFocus = true)
    }

    val isPassword = visualTransformation is PasswordVisualTransformation
    val previewText = when {
        value.isEmpty() -> placeholder
        isPassword -> "\u2022".repeat(value.length.coerceAtMost(24))
        else -> value
    }

    Column(modifier = Modifier.fillMaxWidth()) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelLarge,
            color = palette.ink,
            modifier = Modifier.padding(bottom = 6.dp),
        )

        val focusRingColor = when {
            fieldState.editing -> palette.secondary
            fieldState.focused -> palette.primary
            else -> Color.Transparent
        }
        val innerBorderColor = when {
            fieldState.editing -> palette.primary
            else -> palette.lineStrong
        }

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .border(
                    width = TvFocusBorderWidth,
                    color = focusRingColor,
                    shape = TvFocusOuterShape,
                )
                .padding(TvFocusOffset),
        ) {
            if (fieldState.editing) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(TvControlShape)
                        .background(palette.surface)
                        .border(width = 2.dp, color = innerBorderColor, shape = TvControlShape)
                        .padding(horizontal = 16.dp, vertical = 14.dp),
                ) {
                    if (value.isEmpty()) {
                        Text(
                            text = placeholder,
                            style = MaterialTheme.typography.bodyLarge,
                            color = palette.ink2,
                        )
                    }
                    BasicTextField(
                        value = value,
                        onValueChange = onValueChange,
                        modifier = Modifier
                            .fillMaxWidth()
                            .focusRequester(inputFocus)
                            .onFocusChanged { state ->
                                if (state.isFocused) {
                                    hadEditFocus = true
                                } else if (hadEditFocus && fieldState.editing) {
                                    exitEditing(restoreFocus = false)
                                }
                            }
                            .onKeyEvent { event ->
                                if (event.type == KeyEventType.KeyUp && event.key == Key.Back) {
                                    exitEditing(restoreFocus = true)
                                    true
                                } else {
                                    false
                                }
                            },
                        textStyle = MaterialTheme.typography.bodyLarge.copy(color = palette.ink),
                        cursorBrush = SolidColor(palette.primary),
                        singleLine = true,
                        visualTransformation = visualTransformation,
                        keyboardOptions = KeyboardOptions(
                            keyboardType = keyboardType,
                            imeAction = ImeAction.Done,
                        ),
                        keyboardActions = KeyboardActions(
                            onDone = { exitEditing(restoreFocus = true) },
                        ),
                    )
                }
            } else {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .focusRequester(containerFocus)
                        .onFocusChanged { state ->
                            fieldState = SettingsFieldStateMachine.onFocusChanged(
                                fieldState,
                                state.isFocused || state.hasFocus,
                            )
                        }
                        .clickable(
                            role = Role.Button,
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                            onClick = { fieldState = SettingsFieldStateMachine.onConfirm(fieldState) },
                        )
                        .clip(TvControlShape)
                        .background(palette.surface)
                        .border(width = 1.dp, color = innerBorderColor, shape = TvControlShape)
                        .padding(horizontal = 16.dp, vertical = 14.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = previewText,
                        style = MaterialTheme.typography.bodyLarge,
                        color = if (value.isEmpty()) palette.ink2 else palette.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (fieldState.focused) {
                        Text(
                            text = "OK para editar",
                            style = MaterialTheme.typography.bodySmall,
                            color = palette.primary,
                            modifier = Modifier.padding(start = 12.dp),
                        )
                    }
                }
            }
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
        keyboardType = KeyboardType.Password,
    )
}