package es.bootleague.tv.update

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File

object UpdateInstaller {
    fun canRequestPackageInstalls(activity: Activity): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            activity.packageManager.canRequestPackageInstalls()
        } else {
            true
        }
    }

    fun openUnknownSourcesSettings(activity: Activity): OpenUnknownSourcesResult {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return OpenUnknownSourcesResult.NotRequired
        }
        if (activity.packageManager.canRequestPackageInstalls()) {
            return OpenUnknownSourcesResult.AlreadyAllowed
        }
        val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
            data = Uri.parse("package:${activity.packageName}")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return try {
            activity.startActivity(intent)
            OpenUnknownSourcesResult.SettingsOpened
        } catch (_: ActivityNotFoundException) {
            OpenUnknownSourcesResult.ManualInstructions(UNKNOWN_SOURCES_HELP)
        } catch (_: SecurityException) {
            OpenUnknownSourcesResult.ManualInstructions(UNKNOWN_SOURCES_HELP)
        }
    }

    fun launchInstall(activity: Activity, apkFile: File) {
        val authority = "${activity.packageName}.fileprovider"
        val uri = FileProvider.getUriForFile(activity, authority, apkFile)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        activity.startActivity(intent)
    }

    private const val UNKNOWN_SOURCES_HELP =
        "Activa «Instalar aplicaciones desconocidas» para BootLeague TV: Ajustes del sistema, " +
            "Aplicaciones, BootLeague TV, Instalar aplicaciones desconocidas. En Fire TV busca " +
            "«Apps de fuentes desconocidas» en Ajustes."
}

sealed class OpenUnknownSourcesResult {
    data object NotRequired : OpenUnknownSourcesResult()
    data object AlreadyAllowed : OpenUnknownSourcesResult()
    data object SettingsOpened : OpenUnknownSourcesResult()
    data class ManualInstructions(val message: String) : OpenUnknownSourcesResult()
}