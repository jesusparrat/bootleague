package es.bootleague.tv.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Text
import es.bootleague.tv.ui.theme.BootLeaguePalette
import es.bootleague.tv.ui.theme.BootLeagueThemeTokens
import es.bootleague.tv.ui.theme.ThemeMode

@Composable
fun ThemeSwatchCard(
    palette: BootLeaguePalette,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val active = BootLeagueThemeTokens.palette
    TvCard(
        onClick = onClick,
        selected = selected,
        modifier = modifier,
        contentPadding = PaddingValues(14.dp),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(28.dp)
                    .clip(TvShape)
                    .border(1.dp, active.lineStrong, TvShape),
            ) {
                Box(modifier = Modifier.weight(1f).height(28.dp).background(palette.bg))
                Box(modifier = Modifier.weight(1f).height(28.dp).background(palette.surface))
                Box(modifier = Modifier.weight(1f).height(28.dp).background(palette.primary))
                Box(modifier = Modifier.weight(1f).height(28.dp).background(palette.secondary))
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = palette.label,
                        style = MaterialTheme.typography.labelLarge,
                        color = active.ink,
                    )
                    Text(
                        text = if (palette.mode == ThemeMode.Light) "Claro" else "Oscuro",
                        style = MaterialTheme.typography.bodySmall,
                        color = active.ink2,
                    )
                }
                if (selected) {
                    Text(
                        text = "Activo",
                        style = MaterialTheme.typography.labelMedium,
                        color = active.primary,
                    )
                }
            }
        }
    }
}
