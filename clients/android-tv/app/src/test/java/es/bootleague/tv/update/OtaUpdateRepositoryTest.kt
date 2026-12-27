package es.bootleague.tv.update

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.security.KeyStore
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.Call
import okhttp3.Interceptor
import okhttp3.MediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import okio.BufferedSource
import okio.Source
import okio.Timeout
import okio.buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [28])
class OtaUpdateRepositoryTest {
    private val testRemote = OtaLatest(
        versionCode = 2,
        versionName = "0.2.0-test",
        apkUrl = "https://example.test/bootleague.apk",
        sha256 = "0123456789abcdef".repeat(4),
        notes = "",
        minSdk = 26,
    )

    @Test
    fun fetchRemoteLatest_descargaDirectaDesdeLatestJsonSinApiGithub() = runBlocking {
        val server = MockWebServer()
        val sha = "a1b2c3d4e5f60718".repeat(4)
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """
                    {
                      "versionCode": 5,
                      "versionName": "0.3.0",
                      "apkUrl": "https://github.com/jesusparrat/bootleague/releases/download/android-tv-v0.3.0/bootleague-tv-0.3.0.apk",
                      "sha256": "$sha",
                      "notes": "Mejoras TV",
                      "minSdk": 26,
                      "extraField": "ignored"
                    }
                    """.trimIndent(),
                ),
        )
        server.start()
        try {
            val app = ApplicationProvider.getApplicationContext<Application>()
            val url = server.url("/releases/latest/download/latest.json").toString()
            val repo = OtaUpdateRepository(
                context = app,
                http = OkHttpClient(),
                latestJsonUrl = url,
                requireHttpsManifest = false,
            )
            val latest = repo.fetchRemoteLatest()
            assertEquals(5, latest.versionCode)
            assertEquals("0.3.0", latest.versionName)
            assertEquals(sha, latest.sha256)
            assertEquals(26, latest.minSdk)
            assertEquals(1, server.requestCount)
            val req = server.takeRequest()
            assertEquals("/releases/latest/download/latest.json", req.path)
            assertFalse(OtaUpdateRepository.LATEST_JSON_URL.contains("api.github.com"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun fetchRemoteLatest_rechazaJsonRelajadoYCamposInvalidos() = runBlocking {
        val validSha = "0123456789abcdef".repeat(4)
        val validApkUrl = "https://example.test/bootleague.apk"
        val invalidBodies = listOf(
            "lenient json" to """{versionCode: 5, versionName: "0.3.0", apkUrl: "$validApkUrl", sha256: "$validSha", minSdk: 26}""",
            "versionCode zero" to """{"versionCode": 0, "versionName": "0.3.0", "apkUrl": "$validApkUrl", "sha256": "$validSha", "minSdk": 26}""",
            "versionCode negative" to """{"versionCode": -1, "versionName": "0.3.0", "apkUrl": "$validApkUrl", "sha256": "$validSha", "minSdk": 26}""",
            "blank versionName" to """{"versionCode": 5, "versionName": "   ", "apkUrl": "$validApkUrl", "sha256": "$validSha", "minSdk": 26}""",
            "minSdk below 21" to """{"versionCode": 5, "versionName": "0.3.0", "apkUrl": "$validApkUrl", "sha256": "$validSha", "minSdk": 20}""",
            "short sha256" to """{"versionCode": 5, "versionName": "0.3.0", "apkUrl": "$validApkUrl", "sha256": "abc123", "minSdk": 26}""",
            "non-hex sha256" to """{"versionCode": 5, "versionName": "0.3.0", "apkUrl": "$validApkUrl", "sha256": "${"z".repeat(64)}", "minSdk": 26}""",
            "http apkUrl" to """{"versionCode": 5, "versionName": "0.3.0", "apkUrl": "http://example.test/bootleague.apk", "sha256": "$validSha", "minSdk": 26}""",
        )

        val app = ApplicationProvider.getApplicationContext<Application>()
        for ((label, body) in invalidBodies) {
            val repo = OtaUpdateRepository(
                context = app,
                http = client(staticJsonInterceptor(body)),
                latestJsonUrl = "https://example.test/latest.json",
            )
            try {
                repo.fetchRemoteLatest()
                fail("Se esperaba UpdateException para: $label")
            } catch (_: UpdateException) {
                // Esperado
            }
        }
    }

    @Test
    fun fetchRemoteLatest_sigueCadenaRedirectHttpsReal() = runBlocking {
        val tls = createLocalhostTlsContext()
        val server = MockWebServer()
        server.useHttps(tls.sslContext.socketFactory, false)
        val sha = "f0e1d2c3b4a59687".repeat(4)
        server.enqueue(
            MockResponse()
                .setResponseCode(302)
                .addHeader("Location", "/releases/download/android-tv-v0.2.3/latest.json"),
        )
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """
                    {
                      "versionCode": 6,
                      "versionName": "0.2.3",
                      "apkUrl": "https://github.com/jesusparrat/bootleague/releases/download/android-tv-v0.2.3/bootleague-tv-0.2.3.apk",
                      "sha256": "$sha",
                      "notes": "Redirect HTTPS verificado",
                      "minSdk": 26
                    }
                    """.trimIndent(),
                ),
        )
        server.start()
        try {
            val http = OtaUpdateRepository.defaultClient().newBuilder()
                .sslSocketFactory(tls.sslContext.socketFactory, tls.trustManager)
                .build()
            val app = ApplicationProvider.getApplicationContext<Application>()
            val url = server.url("/releases/latest/download/latest.json").toString()
            assertTrue("La URL de prueba debe usar https://", url.startsWith("https://"))

            val repo = OtaUpdateRepository(
                context = app,
                http = http,
                latestJsonUrl = url,
                requireHttpsManifest = true,
            )
            val latest = repo.fetchRemoteLatest()
            assertEquals(6, latest.versionCode)
            assertEquals("0.2.3", latest.versionName)
            assertEquals(sha, latest.sha256)
            assertEquals(2, server.requestCount)
            assertEquals("/releases/latest/download/latest.json", server.takeRequest().path)
            assertEquals("/releases/download/android-tv-v0.2.3/latest.json", server.takeRequest().path)
        } finally {
            server.shutdown()
            tls.keystoreFile.delete()
        }
    }

    @Test
    fun fetchRemoteLatest_noSigueRedirectHttpsAHttp() = runBlocking {
        // Verifica la configuración real del cliente por defecto de producción.
        val defaultClient = OtaUpdateRepository.defaultClient()
        assertTrue(defaultClient.followRedirects)
        assertFalse(defaultClient.followSslRedirects)
        assertTrue(defaultClient.interceptors.any { it is HttpsRedirectGuard })

        // Con followSslRedirects(false), OkHttp no sigue un 302 de https:// a http://;
        // devuelve el 302 y httpGetBody lo rechaza por !response.isSuccessful.
        val httpRequests = AtomicInteger(0)
        val httpsRequests = AtomicInteger(0)
        val redirectStub = Interceptor { chain ->
            val req = chain.request()
            if (req.url.scheme == "http") {
                httpRequests.incrementAndGet()
                return@Interceptor Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body("{}".toResponseBody(null))
                    .build()
            }
            httpsRequests.incrementAndGet()
            Response.Builder()
                .request(req)
                .protocol(Protocol.HTTP_1_1)
                .code(302)
                .message("Found")
                .header("Location", "http://insecure.example.test/latest.json")
                .body("".toResponseBody(null))
                .build()
        }
        val okHttp = OkHttpClient.Builder()
            .followRedirects(true)
            .followSslRedirects(false)
            .addInterceptor(HttpsRedirectGuard())
            .addInterceptor(redirectStub)
            .build()
        val app = ApplicationProvider.getApplicationContext<Application>()
        val repo = OtaUpdateRepository(
            context = app,
            http = okHttp,
            latestJsonUrl = "https://secure.example.test/releases/latest/download/latest.json",
        )
        try {
            repo.fetchRemoteLatest()
            fail("Se esperaba UpdateException al recibir 302 https->http")
        } catch (e: UpdateException) {
            assertEquals(OtaUpdateRepository.mapHttpError(302, isDownload = false), e.message)
        }
        assertEquals(1, httpsRequests.get())
        assertEquals("Nunca debe enviarse una petición a http://", 0, httpRequests.get())
    }

    @Test
    fun fetchRemoteLatest_cancelacionCancelaCall() = runBlocking {
        val hanging = HangingRequestInterceptor()
        val repo = repository(hanging)
        val thrown = AtomicReference<Throwable>()
        val job = launch(Dispatchers.IO) {
            try {
                repo.fetchRemoteLatest()
                fail("Se esperaba cancelación")
            } catch (e: CancellationException) {
                thrown.set(e)
                throw e
            } catch (e: Throwable) {
                thrown.set(e)
                throw e
            }
        }
        hanging.awaitStarted()
        job.cancel()
        hanging.release()
        awaitJobFinished(job)
        val call = hanging.call.get()
        assertNotNull(call)
        assertTrue(call!!.isCanceled())
        assertTrue("thrown=${thrown.get()}", thrown.get() is CancellationException)
        assertFalse(thrown.get() is UpdateException)
    }

    @Test
    fun downloadApk_cancelacionDuranteStreamCancelaCallYBorraPart() = runBlocking {
        val hanging = HangingStreamInterceptor()
        val app = ApplicationProvider.getApplicationContext<Application>()
        val repo = OtaUpdateRepository(app, client(hanging))
        val thrown = AtomicReference<Throwable>()
        val job = launch(Dispatchers.IO) {
            try {
                repo.downloadApk(testRemote) { _, _ -> }
                fail("Se esperaba cancelación")
            } catch (e: CancellationException) {
                thrown.set(e)
                throw e
            } catch (e: Throwable) {
                thrown.set(e)
                throw e
            }
        }
        hanging.awaitReading()
        val part = partFile(app)
        assertTrue("el .part tiene que existir mientras se lee el stream", part.exists())
        job.cancel()
        hanging.release()
        awaitJobFinished(job)
        val call = hanging.call.get()
        assertNotNull(call)
        assertTrue(call!!.isCanceled())
        assertFalse("el .part tiene que borrarse al cancelar", part.exists())
        assertTrue(thrown.get() is CancellationException)
        assertFalse(thrown.get() is UpdateException)
    }

    @Test
    fun downloadApk_cancelacionDurantePeticionCancelaCallYBorraPart() = runBlocking {
        val hanging = HangingRequestInterceptor()
        val app = ApplicationProvider.getApplicationContext<Application>()
        val repo = OtaUpdateRepository(app, client(hanging))
        val job = launch(Dispatchers.IO) {
            repo.downloadApk(testRemote) { _, _ -> }
        }
        hanging.awaitStarted()
        job.cancel()
        hanging.release()
        awaitJobFinished(job)
        val call = hanging.call.get()
        assertNotNull(call)
        assertTrue(call!!.isCanceled())
        assertFalse(partFile(app).exists())
        assertTrue(job.isCancelled)
    }

    @Test
    fun mapHttpError_traduce403Y429ALenguajeClaroSinUrls() {
        val expectedRateLimit = "Demasiadas comprobaciones ahora mismo. Prueba en unos minutos."
        org.junit.Assert.assertEquals(expectedRateLimit, OtaUpdateRepository.mapHttpError(403, isDownload = false))
        org.junit.Assert.assertEquals(expectedRateLimit, OtaUpdateRepository.mapHttpError(429, isDownload = true))

        for (code in listOf(403, 404, 429, 500, 502, 503, 418)) {
            for (download in listOf(false, true)) {
                val msg = OtaUpdateRepository.mapHttpError(code, isDownload = download)
                assertFalse("No debe contener URLs: $msg", msg.contains("http://") || msg.contains("https://"))
                assertFalse("No debe contener código HTTP crudo: $msg", msg.contains("HTTP $code"))
                assertTrue(msg.isNotBlank())
            }
        }
    }

    @Test
    fun signingFingerprintsMatch_rechazaFirmasDistintasOVacias() {
        assertTrue(OtaUpdateRepository.signingFingerprintsMatch(setOf("aa"), setOf("aa")))
        assertFalse(OtaUpdateRepository.signingFingerprintsMatch(setOf("aa"), setOf("bb")))
        assertFalse(OtaUpdateRepository.signingFingerprintsMatch(emptySet(), setOf("aa")))
        assertFalse(OtaUpdateRepository.signingFingerprintsMatch(setOf("aa"), emptySet()))
        assertTrue(
            OtaUpdateRepository.signingFingerprintsMatch(
                setOf("aa", "bb"),
                setOf("bb", "aa"),
                multipleSigners = true,
            ),
        )
        assertFalse(
            OtaUpdateRepository.signingFingerprintsMatch(
                setOf("aa", "bb"),
                setOf("aa"),
                multipleSigners = true,
            ),
        )
    }

    @Test
    @Suppress("DEPRECATION")
    fun extractSignerInfo_fallbackASignaturesCuandoSigningInfoEsNullEnApi28Plus() {
        val flags = OtaUpdateRepository.SIGNING_FLAGS_P_PLUS
        assertTrue((flags and android.content.pm.PackageManager.GET_SIGNING_CERTIFICATES) != 0)
        assertTrue((flags and android.content.pm.PackageManager.GET_SIGNATURES) != 0)

        val certA = android.content.pm.Signature(byteArrayOf(0x30, 0x82.toByte(), 0x01, 0x0A))
        val certB = android.content.pm.Signature(byteArrayOf(0x30, 0x82.toByte(), 0x02, 0x0B))

        val installedPkg = android.content.pm.PackageInfo().apply {
            signingInfo = null
            signatures = arrayOf(certA)
        }
        val matchingArchivePkg = android.content.pm.PackageInfo().apply {
            signingInfo = null
            signatures = arrayOf(certA)
        }
        val otherArchivePkg = android.content.pm.PackageInfo().apply {
            signingInfo = null
            signatures = arrayOf(certB)
        }
        val multiArchivePkg = android.content.pm.PackageInfo().apply {
            signingInfo = null
            signatures = arrayOf(certA, certB)
        }

        val installed = OtaUpdateRepository.extractSignerInfo(installedPkg)
        val matching = OtaUpdateRepository.extractSignerInfo(matchingArchivePkg)
        val other = OtaUpdateRepository.extractSignerInfo(otherArchivePkg)
        val multi = OtaUpdateRepository.extractSignerInfo(multiArchivePkg)

        assertFalse(installed.hasMultipleSigners)
        assertTrue(installed.fingerprints.size == 1)
        assertTrue(OtaUpdateRepository.signingFingerprintsMatch(installed.fingerprints, matching.fingerprints))
        assertFalse(OtaUpdateRepository.signingFingerprintsMatch(installed.fingerprints, other.fingerprints))

        assertTrue(multi.hasMultipleSigners)
        assertTrue(multi.fingerprints.size == 2)
        assertFalse(
            OtaUpdateRepository.signingFingerprintsMatch(
                installed.fingerprints,
                multi.fingerprints,
                multipleSigners = multi.hasMultipleSigners,
            ),
        )
    }

    @Test
    fun cleanupStaleCache_eliminaApksYPartsAntiguos() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val updatesDir = File(app.cacheDir, "updates").apply { mkdirs() }
        val oldApk = File(updatesDir, "bootleague-tv-0.1.0.apk").apply { writeText("old-apk") }
        val oldPart = File(updatesDir, "bootleague-tv-0.2.0.apk.part").apply { writeText("partial") }
        assertTrue(oldApk.exists())
        assertTrue(oldPart.exists())

        val repo = OtaUpdateRepository(app, OkHttpClient())
        repo.cleanupStaleCache()

        assertFalse("El APK obsoleto debe eliminarse", oldApk.exists())
        assertFalse("El .part obsoleto debe eliminarse", oldPart.exists())
    }

    private data class LocalhostTls(
        val sslContext: SSLContext,
        val trustManager: X509TrustManager,
        val keystoreFile: File,
    )

    private fun createLocalhostTlsContext(): LocalhostTls {
        val keystoreFile = File.createTempFile("bootleague-test-tls-", ".p12")
        keystoreFile.delete()
        val password = "changeit"
        val keytoolPath = File(System.getProperty("java.home"), "bin/keytool").absolutePath
        val process = ProcessBuilder(
            keytoolPath,
            "-genkeypair",
            "-alias", "localhost",
            "-keyalg", "RSA",
            "-keysize", "2048",
            "-validity", "1",
            "-storetype", "PKCS12",
            "-keystore", keystoreFile.absolutePath,
            "-storepass", password,
            "-keypass", password,
            "-dname", "CN=localhost",
            "-ext", "SAN=dns:localhost,ip:127.0.0.1",
        ).redirectErrorStream(true).start()
        val output = process.inputStream.bufferedReader().readText()
        if (!process.waitFor(15, TimeUnit.SECONDS) || process.exitValue() != 0) {
            keystoreFile.delete()
            error("keytool falló: $output")
        }

        val keyStore = KeyStore.getInstance("PKCS12")
        FileInputStream(keystoreFile).use { input ->
            keyStore.load(input, password.toCharArray())
        }
        val kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply {
            init(keyStore, password.toCharArray())
        }
        val tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply {
            init(keyStore)
        }
        val trustManager = tmf.trustManagers.filterIsInstance<X509TrustManager>().first()
        val sslContext = SSLContext.getInstance("TLS").apply {
            init(kmf.keyManagers, arrayOf(trustManager), null)
        }
        return LocalhostTls(
            sslContext = sslContext,
            trustManager = trustManager,
            keystoreFile = keystoreFile,
        )
    }

    private suspend fun awaitJobFinished(job: Job) {
        withTimeout(5_000) {
            job.join()
        }
        if (!job.isCompleted) {
            fail("La corrutina no terminó tras cancelar.")
        }
    }

    private fun repository(interceptor: Interceptor): OtaUpdateRepository {
        val app = ApplicationProvider.getApplicationContext<Application>()
        return OtaUpdateRepository(app, client(interceptor))
    }

    private fun client(interceptor: Interceptor): OkHttpClient {
        return OkHttpClient.Builder()
            .addInterceptor(interceptor)
            .build()
    }

    private fun staticJsonInterceptor(body: String): Interceptor = Interceptor { chain ->
        Response.Builder()
            .request(chain.request())
            .protocol(Protocol.HTTP_1_1)
            .code(200)
            .message("OK")
            .body(body.toResponseBody(null))
            .build()
    }

    private fun partFile(app: Application): File {
        return File(File(app.cacheDir, "updates"), "bootleague-tv-${testRemote.versionName}.apk.part")
    }

    private class HangingRequestInterceptor : Interceptor {
        val call = AtomicReference<Call>()
        private val started = CompletableDeferred<Unit>()
        private val released = CompletableDeferred<Unit>()

        override fun intercept(chain: Interceptor.Chain): Response {
            call.set(chain.call())
            started.complete(Unit)
            runBlocking { released.await() }
            throw IOException("Canceled")
        }

        suspend fun awaitStarted() {
            withTimeout(5_000) { started.await() }
        }

        fun release() {
            released.complete(Unit)
        }
    }

    private class HangingStreamInterceptor : Interceptor {
        val call = AtomicReference<Call>()
        private val reading = CompletableDeferred<Unit>()
        private val released = CompletableDeferred<Unit>()

        override fun intercept(chain: Interceptor.Chain): Response {
            call.set(chain.call())
            val body = object : ResponseBody() {
                override fun contentType(): MediaType? = null

                override fun contentLength(): Long = -1L

                override fun source(): BufferedSource {
                    val source = object : Source {
                        override fun read(sink: Buffer, byteCount: Long): Long {
                            reading.complete(Unit)
                            runBlocking { released.await() }
                            throw IOException("Canceled")
                        }

                        override fun timeout(): Timeout = Timeout.NONE

                        override fun close() = Unit
                    }
                    return source.buffer()
                }
            }
            return Response.Builder()
                .request(chain.request())
                .protocol(Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .body(body)
                .build()
        }

        suspend fun awaitReading() {
            withTimeout(5_000) { reading.await() }
        }

        fun release() {
            released.complete(Unit)
        }
    }
}
