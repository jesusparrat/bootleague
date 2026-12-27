package es.bootleague.tv.update

import android.content.Context
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import es.bootleague.tv.BuildConfig
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import kotlin.coroutines.coroutineContext
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerializationException
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

class OtaUpdateRepository internal constructor(
    private val context: Context,
    private val http: OkHttpClient = defaultClient(),
    private val latestJsonUrl: String = LATEST_JSON_URL,
    private val requireHttpsManifest: Boolean = true,
) {
    constructor(
        context: Context,
        http: OkHttpClient = defaultClient(),
        latestJsonUrl: String = LATEST_JSON_URL,
    ) : this(
        context = context,
        http = http,
        latestJsonUrl = latestJsonUrl,
        requireHttpsManifest = true,
    )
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
        val manifestUrl = if (requireHttpsManifest) {
            HttpsUrls.requireHttps(latestJsonUrl, "La dirección de actualizaciones")
        } else {
            latestJsonUrl.trim()
        }
        val latestBody = httpGetBody(manifestUrl, isDownload = false)
        val latest = try {
            UpdateJson.parseLatest(latestBody)
        } catch (_: SerializationException) {
            throw UpdateException("Los datos de la actualización no son válidos. Prueba más tarde.")
        } catch (_: IllegalArgumentException) {
            throw UpdateException("Los datos de la actualización no son válidos. Prueba más tarde.")
        }
        try {
            UpdateJson.validateLatest(latest)
        } catch (_: IllegalArgumentException) {
            throw UpdateException("Los datos de la actualización no son válidos. Prueba más tarde.")
        }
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
        val apkUrl = HttpsUrls.requireHttps(remote.apkUrl, "La dirección de descarga")
        val expectedSha = remote.sha256.trim().lowercase()
        if (!UpdateJson.isValidSha256(expectedSha)) {
            throw UpdateException("La información de seguridad de la actualización no es válida.")
        }
        cleanupStaleDownloads()
        val part = File(updateDir, "bootleague-tv-${remote.versionName}.apk.part")
        val finalApk = File(updateDir, "bootleague-tv-${remote.versionName}.apk")
        part.delete()
        var downloadCompleted = false
        try {
            val request = Request.Builder().url(apkUrl).build()
            executeCancellable(request) { response ->
                if (!response.isSuccessful) {
                    throw UpdateException(mapHttpError(response.code, isDownload = true))
                }
                val body = response.body
                    ?: throw UpdateException("La descarga ha llegado vacía. Prueba de nuevo.")
                val total = body.contentLength().takeIf { it > 0 }
                if (total != null) {
                    DownloadByteGuard.ensureContentLength(total, MAX_APK_BYTES)
                }
                val digest = MessageDigest.getInstance("SHA-256")
                var received = 0L
                body.byteStream().use { input ->
                    part.outputStream().use { output ->
                        val buffer = ByteArray(8192)
                        while (true) {
                            coroutineContext.ensureActive()
                            val read = try {
                                input.read(buffer)
                            } catch (io: IOException) {
                                coroutineContext.ensureActive()
                                throw UpdateException(mapNetworkError(isDownload = true))
                            }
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
                    throw UpdateException("La verificación de seguridad ha fallado. Vuelve a intentar la descarga.")
                }
            }
            downloadCompleted = true
        } catch (e: CancellationException) {
            part.delete()
            throw e
        } catch (e: UpdateException) {
            part.delete()
            coroutineContext.ensureActive()
            throw e
        } catch (e: IOException) {
            part.delete()
            coroutineContext.ensureActive()
            throw UpdateException(mapNetworkError(isDownload = true))
        } catch (e: Exception) {
            part.delete()
            coroutineContext.ensureActive()
            throw e
        } finally {
            if (!downloadCompleted) {
                part.delete()
            }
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
        updateDir.listFiles()?.forEach { file ->
            if (file.isFile && file.name.endsWith(".apk")) {
                file.delete()
            }
        }
    }

    private fun cleanupStaleDownloads() {
        updateDir.listFiles()?.filter { it.name.endsWith(".part") }?.forEach { it.delete() }
    }

    private fun verifyArchive(apkFile: File, expectedVersionCode: Int) {
        val archiveInfo = readArchivePackageInfo(apkFile) ?: run {
            apkFile.delete()
            throw UpdateException("El archivo descargado está dañado o no es válido.")
        }
        archiveInfo.applicationInfo?.apply {
            sourceDir = apkFile.absolutePath
            publicSourceDir = apkFile.absolutePath
        }
        if (archiveInfo.packageName != ReleaseSelection.BOOTLEAGUE_TV_PACKAGE) {
            apkFile.delete()
            throw UpdateException("El archivo descargado no corresponde a BootLeague TV.")
        }
        val archiveVersion = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            archiveInfo.longVersionCode
        } else {
            @Suppress("DEPRECATION")
            archiveInfo.versionCode.toLong()
        }
        if (archiveVersion != expectedVersionCode.toLong()) {
            apkFile.delete()
            throw UpdateException("La versión descargada no coincide con la esperada.")
        }
        val installedInfo = readInstalledPackageInfo()
        val installedSigners = extractSignerInfo(installedInfo)
        val archiveSigners = extractSignerInfo(archiveInfo)
        val multipleSigners = installedSigners.hasMultipleSigners || archiveSigners.hasMultipleSigners
        if (!signingFingerprintsMatch(installedSigners.fingerprints, archiveSigners.fingerprints, multipleSigners)) {
            apkFile.delete()
            throw UpdateException("La firma de la actualización no coincide con la aplicación instalada.")
        }
    }

    private fun readArchivePackageInfo(apkFile: File): PackageInfo? {
        return when {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU -> {
                val flags = PackageManager.PackageInfoFlags.of(SIGNING_FLAGS_P_PLUS.toLong())
                context.packageManager.getPackageArchiveInfo(apkFile.absolutePath, flags)
            }
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.P -> {
                @Suppress("DEPRECATION")
                context.packageManager.getPackageArchiveInfo(
                    apkFile.absolutePath,
                    SIGNING_FLAGS_P_PLUS,
                )
            }
            else -> {
                @Suppress("DEPRECATION")
                context.packageManager.getPackageArchiveInfo(
                    apkFile.absolutePath,
                    PackageManager.GET_SIGNATURES,
                )
            }
        }
    }

    private fun readInstalledPackageInfo(): PackageInfo? {
        return runCatching {
            when {
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU -> {
                    val flags = PackageManager.PackageInfoFlags.of(SIGNING_FLAGS_P_PLUS.toLong())
                    context.packageManager.getPackageInfo(context.packageName, flags)
                }
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.P -> {
                    @Suppress("DEPRECATION")
                    context.packageManager.getPackageInfo(
                        context.packageName,
                        SIGNING_FLAGS_P_PLUS,
                    )
                }
                else -> {
                    @Suppress("DEPRECATION")
                    context.packageManager.getPackageInfo(
                        context.packageName,
                        PackageManager.GET_SIGNATURES,
                    )
                }
            }
        }.getOrNull()
    }

    internal data class SignerInfo(
        val fingerprints: Set<String>,
        val hasMultipleSigners: Boolean,
    )

    private suspend fun httpGetBody(url: String, isDownload: Boolean): String {
        val request = Request.Builder().url(url).build()
        return try {
            executeCancellable(request) { response ->
                if (!response.isSuccessful) {
                    throw UpdateException(mapHttpError(response.code, isDownload = isDownload))
                }
                try {
                    response.body?.string()
                        ?: throw UpdateException("El servidor de actualizaciones no devolvió datos.")
                } catch (io: IOException) {
                    coroutineContext.ensureActive()
                    throw UpdateException(mapNetworkError(isDownload = isDownload))
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: UpdateException) {
            throw e
        } catch (_: IOException) {
            coroutineContext.ensureActive()
            throw UpdateException(mapNetworkError(isDownload = isDownload))
        }
    }

    /**
     * Ejecuta [request] con [Call.enqueue] y cancela el Call si se cancela la corrutina,
     * también mientras se consume el cuerpo de la respuesta.
     */
    private suspend fun <T> executeCancellable(
        request: Request,
        consume: suspend (Response) -> T,
    ): T = coroutineScope {
        val call = http.newCall(request)
        val watchdog = launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                awaitCancellation()
            } finally {
                call.cancel()
            }
        }
        try {
            val response = awaitResponse(call)
            try {
                consume(response)
            } finally {
                response.close()
            }
        } catch (e: CancellationException) {
            call.cancel()
            throw e
        } catch (e: IOException) {
            coroutineContext.ensureActive()
            throw e
        } finally {
            watchdog.cancel()
        }
    }

    private suspend fun awaitResponse(call: Call): Response =
        suspendCancellableCoroutine { continuation ->
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(
                object : Callback {
                    override fun onFailure(call: Call, e: IOException) {
                        if (continuation.isCancelled) return
                        continuation.resumeWithException(e)
                    }

                    override fun onResponse(call: Call, response: Response) {
                        if (continuation.isCancelled) {
                            response.close()
                            return
                        }
                        continuation.resume(response) { _, _, _ ->
                            response.close()
                        }
                    }
                },
            )
        }

    companion object {
        const val LATEST_JSON_URL =
            "https://github.com/jesusparrat/bootleague/releases/latest/download/latest.json"
        const val MAX_APK_BYTES: Long = 100L * 1024 * 1024

        @Suppress("DEPRECATION")
        internal const val SIGNING_FLAGS_P_PLUS: Int =
            PackageManager.GET_SIGNING_CERTIFICATES or PackageManager.GET_SIGNATURES

        internal fun extractSignerInfo(info: PackageInfo?): SignerInfo {
            if (info == null) return SignerInfo(emptySet(), false)
            var rawBytes: List<ByteArray> = emptyList()
            var multiple = false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                val signingInfo = info.signingInfo
                if (signingInfo != null) {
                    multiple = signingInfo.hasMultipleSigners()
                    val signatures = if (multiple) {
                        signingInfo.apkContentsSigners
                    } else {
                        signingInfo.signingCertificateHistory
                    }
                    rawBytes = signatures?.map { it.toByteArray() }.orEmpty()
                }
            }
            if (rawBytes.isEmpty()) {
                // Fallback seguro en API < 28 y en Android 9/10 (Fire OS 7/8) cuando signingInfo llega null.
                @Suppress("DEPRECATION")
                val signatures = info.signatures
                multiple = (signatures?.size ?: 0) > 1
                rawBytes = signatures?.map { it.toByteArray() }.orEmpty()
            }
            val digest = MessageDigest.getInstance("SHA-256")
            val fingerprints = rawBytes.map { bytes ->
                digest.reset()
                digest.digest(bytes).joinToString("") { b -> "%02x".format(b) }
            }.toSet()
            return SignerInfo(fingerprints = fingerprints, hasMultipleSigners = multiple)
        }

        internal fun mapHttpError(statusCode: Int, isDownload: Boolean): String {
            return when (statusCode) {
                403, 429 -> "Demasiadas comprobaciones ahora mismo. Prueba en unos minutos."
                404 -> if (isDownload) {
                    "El archivo de actualización no está disponible ahora mismo."
                } else {
                    "No hay ninguna actualización disponible ahora mismo."
                }
                in 500..599 -> "El servidor de actualizaciones no responde ahora mismo. Prueba en unos minutos."
                else -> if (isDownload) {
                    "No se pudo descargar la actualización. Prueba de nuevo más tarde."
                } else {
                    "No se pudo comprobar si hay actualizaciones. Prueba de nuevo más tarde."
                }
            }
        }

        internal fun mapNetworkError(isDownload: Boolean): String {
            return if (isDownload) {
                "No se pudo completar la descarga. Comprueba la conexión a internet."
            } else {
                "No se pudo comprobar si hay actualizaciones. Comprueba la conexión a internet."
            }
        }

        internal fun signingFingerprintsMatch(
            installed: Set<String>,
            archive: Set<String>,
            multipleSigners: Boolean = false,
        ): Boolean {
            if (installed.isEmpty() || archive.isEmpty()) return false
            return if (multipleSigners) {
                installed == archive
            } else {
                installed.intersect(archive).isNotEmpty()
            }
        }

        fun defaultClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(30, TimeUnit.SECONDS)
            .readTimeout(120, TimeUnit.SECONDS)
            .followRedirects(true)
            .followSslRedirects(false)
            .addInterceptor(HttpsRedirectGuard())
            .build()
    }
}
