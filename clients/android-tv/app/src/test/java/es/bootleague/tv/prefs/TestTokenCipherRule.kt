package es.bootleague.tv.prefs

import java.security.SecureRandom
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import org.junit.rules.TestWatcher
import org.junit.runner.Description

class InMemoryAesKeyProvider(
    initialKey: SecretKey? = generateAes256Key(),
) : SecretKeyProvider {
    @Volatile
    private var key: SecretKey? = initialKey

    override fun getOrCreateKey(): SecretKey? {
        val current = key
        if (current != null) return current
        val created = generateAes256Key()
        key = created
        return created
    }

    override fun getExistingKey(): SecretKey? = key

    fun wipe() {
        key = null
    }

    fun rotate() {
        key = generateAes256Key()
    }

    companion object {
        fun generateAes256Key(): SecretKey {
            val generator = KeyGenerator.getInstance("AES")
            generator.init(256)
            return generator.generateKey()
        }
    }
}

class TestTokenCipherRule : TestWatcher() {
    val keyProvider = InMemoryAesKeyProvider()
    val cipher: TokenCipher = TokenCipher(
        keyProvider = keyProvider,
        provideExplicitIv = true,
        secureRandom = SecureRandom(),
    )

    override fun starting(description: Description) {
        keyProvider.rotate()
        ConnectionPreferences.setDefaultCipherFactoryForTesting { cipher }
    }

    override fun finished(description: Description) {
        ConnectionPreferences.setDefaultCipherFactoryForTesting(null)
    }
}
