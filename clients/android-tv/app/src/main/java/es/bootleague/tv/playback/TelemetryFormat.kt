package es.bootleague.tv.playback

import es.bootleague.tv.domain.SessionTelemetry

object TelemetryFormat {
    fun format(telemetry: SessionTelemetry?): String {
        if (telemetry == null) return ""
        val parts = mutableListOf<String>()
        when (telemetry.status) {
            "prebuf" -> {
                val progress = telemetry.progress
                parts += if (progress != null && progress > 0) {
                    "Preparando ${progress.toInt()} %"
                } else {
                    "Preparando"
                }
            }
            "dl" -> parts += "Recibiendo señal"
            null -> Unit
            else -> parts += telemetry.status
        }
        telemetry.peers?.let { peers ->
            parts += if (peers == 1) "1 par" else "$peers pares"
        }
        telemetry.speedDown?.let { speed ->
            if (speed > 0) parts += "${speed.toInt()} KB/s"
        }
        return parts.joinToString(separator = " · ")
    }
}