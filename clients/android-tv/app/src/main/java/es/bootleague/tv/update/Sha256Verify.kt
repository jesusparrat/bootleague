package es.bootleague.tv.update

import java.security.MessageDigest

object Sha256Verify {
    fun hexDigest(data: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(data)
        return digest.joinToString("") { b -> "%02x".format(b) }
    }

    fun hexDigestStreaming(readChunk: () -> ByteArray?): String {
        val digest = MessageDigest.getInstance("SHA-256")
        while (true) {
            val chunk = readChunk() ?: break
            if (chunk.isEmpty()) break
            digest.update(chunk)
        }
        return digest.digest().joinToString("") { b -> "%02x".format(b) }
    }

    fun matchesExpected(computedLowerHex: String, expectedHex: String): Boolean {
        val a = computedLowerHex.trim().lowercase()
        val b = expectedHex.trim().lowercase()
        if (a.length != b.length) return false
        var diff = 0
        for (i in a.indices) {
            diff = diff or (a[i].code xor b[i].code)
        }
        return diff == 0
    }
}