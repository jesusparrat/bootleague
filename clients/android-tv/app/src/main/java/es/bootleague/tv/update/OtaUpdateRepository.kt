package es.bootleague.tv.update

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import es.bootleague.tv.BuildConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.util.concurrent.TimeUnit

class OtaUpdateRepository(
    private val context: Context,
    private val http: OkHttpClient = defaultClient(),
) {
    private val updateDir: File
        get() = File(context.cacheDir, "updates").also { it.mkdirs() }

    fun installedVersionCode(): Long {
        val info = context.packageManager.getPackageInfo(context.packageName, 0)
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info.longVersionCode
        } else {
            @Suppress("DEPRECATION")
            info.versionCode.toLong()
        }
    }

    fun installedVersionName(): String = BuildConfig.VERSION_NAME

    suspend fun fetchRemoteLatest(): OtaLatest = withContext(Dispatchers.IO) {
        val apiUrl = HttpsUrls.requireHttps(RELEASES_API, "API de GitHub")
        val releasesBody = httpGetBody(apiUrl)
        val releases = UpdateJson.parseReleases(releasesBody)
        val release = ReleaseSelection.pickNewestAndroidTvRelease(releases)
            ?: throw UpdateException("No hay ninguna release de Android TV publicada.")
        val jsonUrl = ReleaseSelection.findLatestJsonUrl(release)
            ?: throw UpdateException("La release no incluye latest.json.")
        val safeJsonUrl = HttpsUrls.requireHttps(jsonUrl, "latest.json")
        val latestBody = httpGetBody(safeJsonUrl)
        val latest = UpdateJson.parseLatest(latestBody)
        HttpsUrls.requireHttps(latest.apkUrl, "apkUrl")
        latest
    }

    fun evaluateOffer(remote: OtaLatest): UpdateOfferResult {
        return ReleaseSelection.shouldOfferUpdate(
            installedVersionCode = installedVersionCode(),
            deviceSdkInt = Build.VERSION.SDK_INT,
            remote = remote,
        )
    }

    suspend fun downloadApk(
        remote: OtaLatest,
        onProgress: (received: Long, total: Long?) -> Unit,
    ): File = withContext(Dispatchers.IO) {
        val apkUrl = HttpsUrls.requireHttps(remote.apkUrl, "apkUrl")
        val expectedSha = remote.sha256.trim().lowercase()
        if (expectedSha.length != 64 || !expectedSha.all { it in '0'..'9' || it in 'a'..'f' }) {
            throw UpdateException("SHA-256 de la release no es válido.")
        }
        cleanupStaleDownloads()
        val part = File(updateDir, "bootleague-tv-${remote.versionName}.apk.part")
        val finalApk = File(updateDir, "bootleague-tv-${remote.versionName}.apk")
        part.delete()
        try {
            val request = Request.Builder().url(apkUrl).build()
            http.newCall(request).execute().use { response ->
                if (!response.isSuccessful) {
                    throw UpdateException("No se pudo descargar el APK (${response.code}).")
                }
                val body = response.body ?: throw UpdateException("Respuesta de descarga vacía.")
                val total = body.contentLength().takeIf { it > 0 }
                if (total != null) {
                    DownloadByteGuard.ensureContentLength(total, MAX_APK_BYTES)
                }
                val digest = java.security.MessageDigest.getInstance("SHA-256")
                var received = 0L
                body.byteStream().use { input ->
                    part.outputStream().use { output ->
                        val buffer = ByteArray(8192)
                        while (true) {
                            val read = input.read(buffer)
                            if (read < 0) break
                            received = DownloadByteGuard.addReceived(received, read, MAX_APK_BYTES)
                            digest.update(buffer, 0, read)
                            output.write(buffer, 0, read)
                            onProgress(received, total)
                        }
                    }
                }
                val computed = digest.digest().joinToString("") { b -> "%02x".format(b) }
                if (!Sha256Verify.matchesExpected(computed, expectedSha)) {
                    throw UpdateException("La verificación SHA-256 no coincide.")
                }
            }
        } catch (e: CancellationException) {
            part.delete()
            throw e
        } catch (e: Exception) {
            part.delete()
            throw e
        }
        verifyArchive(part, remote.versionCode)
        if (finalApk.exists()) finalApk.delete()
        if (!part.renameTo(finalApk)) {
            part.copyTo(finalApk, overwrite = true)
            part.delete()
        }
        finalApk
    }

    fun cleanupStaleCache() {
        cleanupStaleDownloads()
        val keepVersion = installedVersionName()
        updateDir.listFiles()?.forEach { file ->
            if (file.isFile && file.name.endsWith(".apk") && !file.name.contains(keepVersion)) {
                file.delete()
            }
        }
    }

    private fun cleanupStaleDownloads() {
        updateDir.listFiles()?.filter { it.name.endsWith(".part") }?.forEach { it.delete() }
    }

    private fun verifyArchive(apkFile: File, expectedVersionCode: Int) {
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            PackageManager.PackageInfoFlags.of(0)
        } else {
            null
        }
        @Suppress("DEPRECATION")
        val archiveInfo = if (flags != null) {
            context.packageManager.getPackageArchiveInfo(apkFile.absolutePath, flags)
        } else {
            context.packageManager.getPackageArchiveInfo(apkFile.absolutePath, 0)
        } ?: run {
            apkFile.delete()
            throw UpdateException("El APK descargado no es un paquete válido.")
        }
        archiveInfo.applicationInfo?.apply {
            sourceDir = apkFile.absolutePath
            publicSourceDir = apkFile.absolutePath
        }
        if (archiveInfo.packageName != ReleaseSelection.BOOTLEAGUE_TV_PACKAGE) {
            apkFile.delete()
            throw UpdateException("El paquete no coincide con BootLeague TV.")
        }
        val archiveVersion = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            archiveInfo.longVersionCode
        } else {
            @Suppress("DEPRECATION")
            archiveInfo.versionCode.toLong()
        }
        if (archiveVersion != expectedVersionCode.toLong()) {
            apkFile.delete()
            throw UpdateException("La versión del APK no coincide con la release.")
        }
    }

    private fun httpGetBody(url: String): String {
        val request = Request.Builder().url(url).build()
        http.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                throw UpdateException("Error al consultar $url (${response.code}).")
            }
            return response.body?.string() ?: throw UpdateException("Respuesta vacía.")
        }
    }

    companion object {
        const val RELEASES_API =
            "https://api.github.com/repos/jesusparrat/bootleague/releases?per_page=100"
        const val MAX_APK_BYTES: Long = 100L * 1024 * 1024

        fun defaultClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(30, TimeUnit.SECONDS)
            .readTimeout(120, TimeUnit.SECONDS)
            .followRedirects(true)
            .followSslRedirects(false)
            .addInterceptor(HttpsRedirectGuard())
            .build()
    }
}