package es.bootleague.tv.update

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class Sha256VerifyTest {
    @Test
    fun coincideHexCaseInsensitive() {
        val data = "hola".toByteArray()
        val hex = Sha256Verify.hexDigest(data)
        assertTrue(Sha256Verify.matchesExpected(hex, hex.uppercase()))
    }

    @Test
    fun noCoincideLongitudNiValor() {
        assertFalse(Sha256Verify.matchesExpected("aa", "bb"))
        assertFalse(Sha256Verify.matchesExpected("abc", "abcd"))
    }

    @Test
    fun digestDeterminista() {
        val a = Sha256Verify.hexDigest(byteArrayOf(1, 2, 3))
        val b = Sha256Verify.hexDigest(byteArrayOf(1, 2, 3))
        assertEquals(a, b)
        assertFalse(Sha256Verify.matchesExpected(a, Sha256Verify.hexDigest(byteArrayOf(3, 2, 1))))
    }
}