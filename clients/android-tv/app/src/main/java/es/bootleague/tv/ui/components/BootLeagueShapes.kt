package es.bootleague.tv.ui.components

import android.content.Context
import android.provider.Settings
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp

val TvRadius = 1.dp
val TvShape = RoundedCornerShape(TvRadius)
val TvFocusBorderWidth = 3.dp
val TvFocusOffset = 4.dp
const val TvFocusScale = 1.04f
const val TvFullWidthFocusScale = 1.015f

fun isReducedMotionEnabled(context: Context): Boolean {
    return runCatching {
        Settings.Global.getFloat(
            context.contentResolver,
            Settings.Global.ANIMATOR_DURATION_SCALE,
            1f,
        ) == 0f
    }.getOrDefault(false)
}

@Composable
fun rememberReducedMotion(): Boolean {
    val context = LocalContext.current
    return remember(context) { isReducedMotionEnabled(context) }
}
