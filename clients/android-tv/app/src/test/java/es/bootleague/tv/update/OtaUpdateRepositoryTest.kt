package es.bootleague.tv.update

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import java.io.File
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import okhttp3.Call
import okhttp3.Interceptor
import okhttp3.MediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody
import okio.Buffer
import okio.BufferedSource
import okio.Source
import okio.Timeout
import okio.buffer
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
        awaitJobFinished(job, hanging.call.get())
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
        awaitJobFinished(job, hanging.call.get())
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
        awaitJobFinished(job, hanging.call.get())
        val call = hanging.call.get()
        assertNotNull(call)
        assertTrue(call!!.isCanceled())
        assertFalse(partFile(app).exists())
        assertTrue(job.isCancelled)
    }

    private fun awaitJobFinished(job: Job, call: Call?) {
        val deadline = System.currentTimeMillis() + 5_000
        while (!job.isCompleted && System.currentTimeMillis() < deadline) {
            Thread.sleep(20)
        }
        if (!job.isCompleted) {
            call?.cancel()
            val extraDeadline = System.currentTimeMillis() + 2_000
            while (!job.isCompleted && System.currentTimeMillis() < extraDeadline) {
                Thread.sleep(20)
            }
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

    private fun partFile(app: Application): File {
        return File(File(app.cacheDir, "updates"), "bootleague-tv-${testRemote.versionName}.apk.part")
    }

    private class HangingRequestInterceptor : Interceptor {
        val call = AtomicReference<Call>()
        private val started = CountDownLatch(1)

        override fun intercept(chain: Interceptor.Chain): Response {
            call.set(chain.call())
            started.countDown()
            while (!chain.call().isCanceled()) {
                Thread.sleep(10)
            }
            throw IOException("Canceled")
        }

        fun awaitStarted() {
            assertTrue(started.await(5, TimeUnit.SECONDS))
        }
    }

    private class HangingStreamInterceptor : Interceptor {
        val call = AtomicReference<Call>()
        private val reading = CountDownLatch(1)

        override fun intercept(chain: Interceptor.Chain): Response {
            call.set(chain.call())
            val body = object : ResponseBody() {
                override fun contentType(): MediaType? = null

                override fun contentLength(): Long = -1L

                override fun source(): BufferedSource {
                    val source = object : Source {
                        override fun read(sink: Buffer, byteCount: Long): Long {
                            reading.countDown()
                            while (!chain.call().isCanceled()) {
                                Thread.sleep(10)
                            }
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

        fun awaitReading() {
            assertTrue(reading.await(5, TimeUnit.SECONDS))
        }
    }
}
