package es.bootleague.tv.connection

import android.app.Application
import android.content.Context
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
import es.bootleague.tv.AppScreen
import es.bootleague.tv.AppViewModel
import es.bootleague.tv.BuildConfig
import es.bootleague.tv.ConnectionAuthMode
import es.bootleague.tv.prefs.ConnectionPreferences
import es.bootleague.tv.prefs.TestTokenCipherRule
import es.bootleague.tv.update.MainDispatcherRule
import es.bootleague.tv.update.OtaUpdateRepository
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestCoroutineScheduler
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [28])
@OptIn(ExperimentalCoroutinesApi::class)
class DefaultServerConfigTest {
    @get:Rule
    val mainDispatcher = MainDispatcherRule()

    @get:Rule
    val tokenCipherRule = TestTokenCipherRule()

    private lateinit var app: Application

    @Before
    fun resetPrefs() {
        app = ApplicationProvider.getApplicationContext()
        app.getSharedPreferences(ConnectionPreferences.NAME, Context.MODE_PRIVATE).edit().clear().commit()
    }

    @Test
    fun sanitizeAceptaHttpsYLoopbackYRechazaHttpRemotoOCredenciales() {
        assertEquals("", DefaultServerConfig.sanitize(null))
        assertEquals("", DefaultServerConfig.sanitize(""))
        assertEquals("", DefaultServerConfig.sanitize("   "))
        assertEquals(
            "https://tv.example.com:8443",
            DefaultServerConfig.sanitize("https://TV.EXAMPLE.COM:8443/"),
        )
        assertEquals(
            "https://tv.example.com",
            DefaultServerConfig.sanitize("https://tv.example.com:443/"),
        )
        assertEquals(
            "http://127.0.0.1:8080",
            DefaultServerConfig.sanitize("http://127.0.0.1:8080/"),
        )
        assertEquals(
            "http://localhost:8080",
            DefaultServerConfig.sanitize("http://LOCALHOST:8080"),
        )
        assertEquals(
            "http://[::1]:8080",
            DefaultServerConfig.sanitize("http://[::1]:8080"),
        )

        // Rechaza HTTP en hosts remotos o LAN para URL por defecto incrustada en el APK
        assertEquals("", DefaultServerConfig.sanitize("http://tv.example.com"))
        assertEquals("", DefaultServerConfig.sanitize("http://192.168.1.50:8080"))
        assertEquals("", DefaultServerConfig.sanitize("http://pc.tail1234.ts.net:8080"))

        // Rechaza credenciales embebidas, query, fragmento y esquemas no válidos
        assertEquals("", DefaultServerConfig.sanitize("https://user:pass@tv.example.com"))
        assertEquals("", DefaultServerConfig.sanitize("https://tv.example.com?token=secret"))
        assertEquals("", DefaultServerConfig.sanitize("https://tv.example.com#frag"))
        assertEquals("", DefaultServerConfig.sanitize("ftp://tv.example.com"))
        assertEquals("", DefaultServerConfig.sanitize(":::malformed:::"))
    }

    @Test
    fun buildServerOptionsMarcaPorDefectoYDeduplicaHistorialPorOrigenYDescartaHttpNoLoopback() {
        val options = DefaultServerConfig.buildServerOptions(
            defaultServerUrl = "https://tv.example.com:443/",
            history = listOf(
                "https://TV.EXAMPLE.COM",
                "https://backup.example.com:8443/",
                "http://192.168.1.10:8080/",
                "http://127.0.0.1:8080/",
                "https://backup.example.com:8443",
            ),
            currentUrl = "https://backup.example.com:8443",
        )
        assertEquals(3, options.size)
        assertEquals("https://tv.example.com", options[0].url)
        assertTrue(options[0].isDefault)
        assertFalse(options[0].isCurrent)

        assertEquals("https://backup.example.com:8443", options[1].url)
        assertFalse(options[1].isDefault)
        assertTrue(options[1].isCurrent)

        assertEquals("http://127.0.0.1:8080", options[2].url)
        assertFalse(options[2].isDefault)
        assertFalse(options[2].isCurrent)
    }

    @Test
    fun historialDeServidoresSoloGuardaUrlsSinTokensYRespetaLimite() {
        val prefs = ConnectionPreferences(app)
        prefs.save("https://s1.example.com/", "token-secreto-1")
        prefs.save("https://s2.example.com:8443/", "token-secreto-2")
        prefs.save("https://s3.example.com/", "token-secreto-3")
        prefs.save("https://s4.example.com/", "token-secreto-4")
        prefs.save("https://s5.example.com/", "token-secreto-5")
        prefs.save("https://s6.example.com/", "token-secreto-6")

        val history = prefs.readServerHistory()
        assertEquals(ConnectionPreferences.MAX_SERVER_HISTORY, history.size)
        assertEquals("https://s6.example.com", history.first())
        assertFalse(history.contains("https://s1.example.com"))

        // Al limpiar conexión, el token desaparece pero el historial solo contiene URLs.
        prefs.clear()
        val rawHistory = app.getSharedPreferences(ConnectionPreferences.NAME, Context.MODE_PRIVATE)
            .getString("server_history", "")
            .orEmpty()
        assertFalse(rawHistory.contains("token-secreto"))
        assertNull(prefs.readToken())
        assertEquals(ConnectionPreferences.MAX_SERVER_HISTORY, prefs.readServerHistory().size)
    }

    @Test
    fun appViewModelConDefaultServerNoAutoconectaYPermiteCambiarDeServidorSinFugas() {
        val scheduler = TestCoroutineScheduler()
        val dispatcher = StandardTestDispatcher(scheduler)
        val vm = AppViewModel(app)
        vm.ioDispatcher = dispatcher
        var startCalls = 0
        vm.startDeviceFlowOverride = {
            startCalls += 1
            error("no debería ejecutarse automáticamente")
        }
        try {
            // El APK no debe llevar ningún dominio por defecto horneado en BuildConfig.
            assertTrue(
                "BuildConfig no debe declarar DEFAULT_SERVER_URL",
                BuildConfig::class.java.declaredFields.none { it.name == "DEFAULT_SERVER_URL" },
            )
            assertEquals("", vm.connection.value.defaultServerUrl)
            assertEquals("", vm.connection.value.gatewayUrl)

            vm.configureDefaultServerForTesting("https://familia.example.com:8443/")
            scheduler.runCurrent()

            assertEquals(AppScreen.Settings, vm.screen.value)
            assertEquals("https://familia.example.com:8443", vm.connection.value.defaultServerUrl)
            assertEquals("https://familia.example.com:8443", vm.connection.value.gatewayUrl)
            assertEquals(ConnectionAuthMode.DeviceFlow, vm.connection.value.authMode)
            assertFalse(vm.hasSavedConnection())
            assertFalse(vm.connection.value.busy)
            assertEquals("No debe autoconectar al arrancar", 0, startCalls)

            // Seleccionar otro servidor por switchServer cambia URL sin iniciar conexión automática.
            vm.switchServer("https://otro.example.com:8443/")
            scheduler.runCurrent()
            assertEquals("https://otro.example.com:8443", vm.connection.value.gatewayUrl)
            assertEquals("", vm.connection.value.token)
            assertEquals(0, startCalls)
        } finally {
            vm.viewModelScope.cancel()
            scheduler.runCurrent()
        }
    }

    @Test
    fun dispositivoInstaladoConservaUrlGuardadaTrasActualizacionSinDominioYOtaUsaGithub() {
        val prefs = ConnectionPreferences(app)
        assertTrue(prefs.save("https://casa.ejemplo.test:8443", "token-instalado"))

        val vm = AppViewModel(app)
        try {
            assertEquals(AppScreen.Home, vm.screen.value)
            assertTrue(vm.hasSavedConnection())
            assertEquals("", vm.connection.value.defaultServerUrl)
            assertEquals("https://casa.ejemplo.test:8443", vm.connection.value.gatewayUrl)
            assertEquals("token-instalado", vm.connection.value.token)
            assertTrue(vm.connection.value.serverHistory.contains("https://casa.ejemplo.test:8443"))

            // El OTA comprueba GitHub Releases directamente y nunca depende de un dominio horneado.
            assertEquals(
                "https://github.com/jesusparrat/bootleague/releases/latest/download/latest.json",
                OtaUpdateRepository.LATEST_JSON_URL,
            )
        } finally {
            vm.clearForTesting()
            vm.viewModelScope.cancel()
        }
    }
}
