package es.bootleague.tv.ui

import android.graphics.Color as AndroidColor
import android.view.View
import android.view.ViewGroup
import androidx.annotation.OptIn
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView

/**
 * Contenedor unico de superficie de video conectado al [ExoPlayer] persistente.
 *
 * Usa `View.GONE` (nunca `alpha = 0f`) cuando no hay reproduccion visible para evitar
 * el recorte negro de `SurfaceView` en Fire OS 7/8, y desvincula la superficie en
 * `onRelease` sin detener ni destruir el motor.
 */
@OptIn(UnstableApi::class)
@Composable
fun PlayerSurfaceHost(
    exoPlayer: ExoPlayer,
    visible: Boolean,
    modifier: Modifier = Modifier,
) {
    AndroidView(
        modifier = modifier,
        factory = { ctx ->
            PlayerView(ctx).apply {
                layoutParams = ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                )
                useController = false
                isFocusable = false
                isFocusableInTouchMode = false
                setShutterBackgroundColor(AndroidColor.BLACK)
                keepScreenOn = visible
                visibility = if (visible) View.VISIBLE else View.GONE
                player = if (visible) exoPlayer else null
            }
        },
        update = { view ->
            val targetVisibility = if (visible) View.VISIBLE else View.GONE
            if (view.visibility != targetVisibility) {
                view.visibility = targetVisibility
            }
            if (view.keepScreenOn != visible) {
                view.keepScreenOn = visible
            }
            val targetPlayer = if (visible) exoPlayer else null
            if (view.player !== targetPlayer) {
                view.player = targetPlayer
            }
        },
        onRelease = { view ->
            view.keepScreenOn = false
            view.player = null
        },
    )
}
