package es.bootleague.tv.prefs

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

interface SecretCipher {
    fun encrypt(plaintext: String): String?
    fun decrypt(ciphertext: String): String?
}

interface SecretKeyProvider {
    fun getOrCreateKey(): SecretKey?
    fun getExistingKey(): SecretKey?
}

class AndroidKeystoreKeyProvider(
    private val alias: String = DEFAULT_KEY_ALIAS,
) : SecretKeyProvider {
    @Synchronized
    override fun getOrCreateKey(): SecretKey? {
        return try {
            val existing = getExistingKey()
            if (existing != null) return existing

            val keyGenerator = KeyGenerator.getInstance(
                KeyProperties.KEY_ALGORITHM_AES,
                ANDROID_KEYSTORE,
            )
            val spec = KeyGenParameterSpec.Builder(
                alias,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(KEY_SIZE_BITS)
                .setRandomizedEncryptionRequired(true)
                .build()
            keyGenerator.init(spec)
            keyGenerator.generateKey()
        } catch (_: Exception) {
            null
        }
    }

    @Synchronized
    override fun getExistingKey(): SecretKey? {
        return try {
            val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE)
            keyStore.load(null)
            keyStore.getKey(alias, null) as? SecretKey
        } catch (_: Exception) {
            null
        }
    }

    companion object {
        const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val DEFAULT_KEY_ALIAS = "bootleague_bearer_token_aes_gcm_v1"
        private const val KEY_SIZE_BITS = 256
    }
}

class TokenCipher(
    private val keyProvider: SecretKeyProvider,
    private val provideExplicitIv: Boolean = false,
    private val secureRandom: SecureRandom = SecureRandom(),
) : SecretCipher {
    override fun encrypt(plaintext: String): String? {
        return try {
            val key = keyProvider.getOrCreateKey() ?: return null
            val plaintextBytes = plaintext.toByteArray(StandardCharsets.UTF_8)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            if (provideExplicitIv) {
                val iv = ByteArray(GCM_IV_BYTES)
                secureRandom.nextBytes(iv)
                cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
            } else {
                // AndroidKeyStore con setRandomizedEncryptionRequired(true) genera el IV aleatorio de 12 bytes.
                cipher.init(Cipher.ENCRYPT_MODE, key)
            }
            cipher.updateAAD(AAD)
            val iv = cipher.iv
            if (iv == null || iv.size != GCM_IV_BYTES) return null
            val ciphertext = cipher.doFinal(plaintextBytes)
            if (ciphertext.size != plaintextBytes.size + GCM_TAG_BYTES) return null
            val encoder = Base64.getEncoder()
            "$VERSION_PREFIX:${encoder.encodeToString(iv)}:${encoder.encodeToString(ciphertext)}"
        } catch (_: Exception) {
            null
        }
    }

    override fun decrypt(ciphertext: String): String? {
        return try {
            val parts = ciphertext.split(':')
            if (parts.size != 3 || parts[0] != VERSION_PREFIX) return null
            if (parts[1].isEmpty() || parts[2].isEmpty()) return null

            val decoder = Base64.getDecoder()
            val iv = decoder.decode(parts[1])
            val encrypted = decoder.decode(parts[2])
            if (iv.size != GCM_IV_BYTES || encrypted.size < GCM_TAG_BYTES) return null

            val key = keyProvider.getExistingKey() ?: return null
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
            cipher.updateAAD(AAD)
            val plainBytes = cipher.doFinal(encrypted)
            String(plainBytes, StandardCharsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }

    companion object {
        const val VERSION_PREFIX = "v1"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val GCM_IV_BYTES = 12
        const val GCM_TAG_BITS = 128
        const val GCM_TAG_BYTES = GCM_TAG_BITS / 8
        private val AAD = "es.bootleague.tv:bearer_token:v1".toByteArray(StandardCharsets.UTF_8)

        fun androidKeystore(): TokenCipher = TokenCipher(
            keyProvider = AndroidKeystoreKeyProvider(),
            provideExplicitIv = false,
        )
    }
}
