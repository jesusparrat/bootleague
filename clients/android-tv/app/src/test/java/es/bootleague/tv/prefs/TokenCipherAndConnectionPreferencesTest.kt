package es.bootleague.tv.prefs

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import java.nio.charset.StandardCharsets
import java.security.GeneralSecurityException
import java.security.SecureRandom
import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [28])
class TokenCipherAndConnectionPreferencesTest {
    private lateinit var app: Application

    @Before
    fun clearPrefs() {
        app = ApplicationProvider.getApplicationContext()
        app.getSharedPreferences(ConnectionPreferences.NAME, Context.MODE_PRIVATE)
            .edit()
            .clear()
            .commit()
    }

    private fun newJvmCipher(): Pair<InMemoryAesKeyProvider, TokenCipher> {
        val provider = InMemoryAesKeyProvider()
        val cipher = TokenCipher(
            keyProvider = provider,
            provideExplicitIv = true,
            secureRandom = SecureRandom(),
        )
        return provider to cipher
    }

    @Test
    fun tokenCipherEncryptsWithVersionedAesGcmRandomIvAnd128BitTag() {
        val (_, cipher) = newJvmCipher()
        val token = "tv_secret_token_with_unicode_ñ_12345"

        val enc1 = cipher.encrypt(token)
        val enc2 = cipher.encrypt(token)
        assertNotNull(enc1)
        assertNotNull(enc2)
        assertNotEquals("Cada escritura debe usar un IV aleatorio distinto", enc1, enc2)

        val parts1 = enc1!!.split(':')
        val parts2 = enc2!!.split(':')
        assertEquals(3, parts1.size)
        assertEquals(TokenCipher.VERSION_PREFIX, parts1[0])
        assertNotEquals(parts1[1], parts2[1])

        val ivBytes = Base64.getDecoder().decode(parts1[1])
        val ctBytes = Base64.getDecoder().decode(parts1[2])
        assertEquals(TokenCipher.GCM_IV_BYTES, ivBytes.size)
        assertEquals(
            token.toByteArray(StandardCharsets.UTF_8).size + TokenCipher.GCM_TAG_BYTES,
            ctBytes.size,
        )

        assertEquals(token, cipher.decrypt(enc1))
        assertEquals(token, cipher.decrypt(enc2))
    }

    @Test
    fun tokenCipherRejectsTamperedTruncatedOrWrongKeyCiphertext() {
        val (provider, cipher) = newJvmCipher()
        val encrypted = cipher.encrypt("mi-token-secreto")!!
        val parts = encrypted.split(':')
        val iv = Base64.getDecoder().decode(parts[1])
        val ct = Base64.getDecoder().decode(parts[2])

        // Alterar 1 bit del ciphertext/tag dispara AEADBadTagException y devuelve null
        val tamperedCt = ct.copyOf().also { it[it.lastIndex] = (it[it.lastIndex].toInt() xor 0x01).toByte() }
        val tamperedPayload = "v1:${parts[1]}:${Base64.getEncoder().encodeToString(tamperedCt)}"
        assertNull(cipher.decrypt(tamperedPayload))

        // Alterar 1 bit del IV tambien devuelve null
        val tamperedIv = iv.copyOf().also { it[0] = (it[0].toInt() xor 0x80).toByte() }
        val tamperedIvPayload = "v1:${Base64.getEncoder().encodeToString(tamperedIv)}:${parts[2]}"
        assertNull(cipher.decrypt(tamperedIvPayload))

        // Prefijo desconocido, truncado o Base64 invalido
        assertNull(cipher.decrypt("v2:${parts[1]}:${parts[2]}"))
        assertNull(cipher.decrypt("v1:${parts[1]}:not-valid-base64!!!"))
        assertNull(cipher.decrypt("texto-plano-sin-prefijo"))
        assertNull(cipher.decrypt("v1::${parts[2]}"))

        // Rotacion de clave (simula wipe de Keystore con nueva clave) falla cerrado
        provider.rotate()
        assertNull(cipher.decrypt(encrypted))

        // Wipe de Keystore sin clave existente falla cerrado y no crea clave nueva al descifrar
        provider.wipe()
        assertNull(cipher.decrypt(encrypted))
        assertNull(provider.getExistingKey())
    }

    @Test
    fun connectionPreferencesStoresEncryptedTokenAndNeverWritesPlaintext() {
        val (_, cipher) = newJvmCipher()
        val prefs = ConnectionPreferences(app, cipher)
        val rawPrefs = app.getSharedPreferences(ConnectionPreferences.NAME, Context.MODE_PRIVATE)

        val saved = prefs.save("https://tv.example.com", "token-privado-tv")
        assertTrue(saved)
        assertTrue(prefs.isConfigured())
        assertEquals("https://tv.example.com", prefs.readGatewayUrl())
        assertEquals("token-privado-tv", prefs.readToken())

        assertNull("No debe escribir clave legacy en claro", rawPrefs.getString("bearer_token", null))
        val storedEncrypted = rawPrefs.getString("bearer_token_enc", null)
        assertNotNull(storedEncrypted)
        assertTrue(storedEncrypted!!.startsWith("v1:"))
        assertFalse(storedEncrypted.contains("token-privado-tv"))
    }

    @Test
    fun connectionPreferencesMigratesLegacyPlaintextTransparentlyWithoutLogout() {
        val (_, cipher) = newJvmCipher()
        val rawPrefs = app.getSharedPreferences(ConnectionPreferences.NAME, Context.MODE_PRIVATE)
        rawPrefs.edit()
            .putString("gateway_url", "https://tv.example.com")
            .putString("bearer_token", "token-legacy-en-claro")
            .commit()

        val prefs = ConnectionPreferences(app, cipher)
        assertTrue(prefs.isConfigured())
        assertEquals("token-legacy-en-claro", prefs.readToken())

        // Tras leer, la clave legacy en claro debe haberse borrado y sustituido por ciphertext v1
        assertFalse(rawPrefs.contains("bearer_token"))
        val migrated = rawPrefs.getString("bearer_token_enc", null)
        assertNotNull(migrated)
        assertTrue(migrated!!.startsWith("v1:"))
        assertFalse(migrated.contains("token-legacy-en-claro"))

        // Lecturas posteriores siguen devolviendo el mismo token sin pedir re-vinculacion
        assertEquals("token-legacy-en-claro", prefs.readToken())
    }

    @Test
    fun connectionPreferencesFailsClosedAndCleansCorruptedCiphertextOrKeystoreWipe() {
        val (provider, cipher) = newJvmCipher()
        val prefs = ConnectionPreferences(app, cipher)
        val rawPrefs = app.getSharedPreferences(ConnectionPreferences.NAME, Context.MODE_PRIVATE)

        assertTrue(prefs.save("https://tv.example.com", "token-valido"))

        // Corromper el ciphertext guardado en disco
        val original = rawPrefs.getString("bearer_token_enc", "")!!
        val corrupted = original.dropLast(2) + "AA"
        rawPrefs.edit().putString("bearer_token_enc", corrupted).commit()

        assertNull(prefs.readToken())
        assertFalse(prefs.isConfigured())
        assertFalse("Debe limpiar el ciphertext danado", rawPrefs.contains("bearer_token_enc"))
        assertFalse(rawPrefs.contains("bearer_token"))

        // Simular wipe de Keystore tras un guardado valido
        assertTrue(prefs.save("https://tv.example.com", "token-valido-2"))
        provider.wipe()

        assertNull(prefs.readToken())
        assertFalse(prefs.isConfigured())
        assertFalse(rawPrefs.contains("bearer_token_enc"))
    }

    @Test
    fun connectionPreferencesFailsClosedWhenCipherFailsOnSaveOrMigration() {
        val failingCipher = object : SecretCipher {
            override fun encrypt(plaintext: String): String? = throw GeneralSecurityException("keystore down")
            override fun decrypt(ciphertext: String): String? = throw GeneralSecurityException("keystore down")
        }
        val prefs = ConnectionPreferences(app, failingCipher)
        val rawPrefs = app.getSharedPreferences(ConnectionPreferences.NAME, Context.MODE_PRIVATE)

        // Nunca guarda en texto plano si falla encrypt
        assertFalse(prefs.save("https://tv.example.com", "token-no-guardar-en-claro"))
        assertNull(rawPrefs.getString("bearer_token", null))
        assertNull(rawPrefs.getString("bearer_token_enc", null))
        assertFalse(prefs.isConfigured())

        // Si habia un token legacy y falla Keystore al migrar, falla cerrado y limpia el texto plano
        rawPrefs.edit()
            .putString("gateway_url", "https://tv.example.com")
            .putString("bearer_token", "legacy-sin-keystore")
            .commit()
        assertNull(prefs.readToken())
        assertFalse(rawPrefs.contains("bearer_token"))
        assertFalse(rawPrefs.contains("bearer_token_enc"))
        assertFalse(prefs.isConfigured())
    }

    @Test
    fun connectionPreferencesClearRemovesUrlEncryptedAndLegacyTokens() {
        val (_, cipher) = newJvmCipher()
        val prefs = ConnectionPreferences(app, cipher)
        val rawPrefs = app.getSharedPreferences(ConnectionPreferences.NAME, Context.MODE_PRIVATE)

        assertTrue(prefs.save("https://tv.example.com", "token-a-borrar"))
        rawPrefs.edit().putString("bearer_token", "residuo-legacy").commit()

        prefs.clear()

        assertEquals("", prefs.readGatewayUrl())
        assertNull(prefs.readToken())
        assertFalse(prefs.isConfigured())
        assertFalse(rawPrefs.contains("gateway_url"))
        assertFalse(rawPrefs.contains("bearer_token_enc"))
        assertFalse(rawPrefs.contains("bearer_token"))
    }
}
