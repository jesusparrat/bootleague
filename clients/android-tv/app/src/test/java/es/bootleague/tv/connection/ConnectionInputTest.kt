package es.bootleague.tv.connection

import es.bootleague.tv.gateway.GatewayException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ConnectionInputTest {
    @Test
    fun validateNormalizaUrlYAceptaToken() {
        val lan = ConnectionInput.validate("192.168.1.5:8080", "clave-segura")
        assertTrue(lan.isSuccess)
        assertEquals("https://192.168.1.5:8080", lan.getOrThrow().gatewayUrl)
        assertEquals("clave-segura", lan.getOrThrow().token)

        val local = ConnectionInput.validate("127.0.0.1:8080", "clave-segura")
        assertTrue(local.isSuccess)
        assertEquals("http://127.0.0.1:8080", local.getOrThrow().gatewayUrl)
    }

    @Test
    fun validateRechazaUrlVacia() {
        val result = ConnectionInput.validate(" ", "token")
        assertTrue(result.isFailure)
        assertTrue(result.exceptionOrNull() is GatewayException)
    }

    @Test
    fun validateRechazaTokenVacio() {
        val result = ConnectionInput.validate("http://127.0.0.1:8080", "  ")
        assertTrue(result.isFailure)
    }

    @Test
    fun buildClientIfValidToleraUrlCorruptaYRechazaHttpNoLoopback() {
        assertNull(ConnectionInput.buildClientIfValid(":::no-es-url", "token"))
        assertNull(ConnectionInput.buildClientIfValid("http://10.0.0.1:8080", "abc"))
    }

    @Test
    fun buildClientIfValidConstruyeConDatosBuenos() {
        assertNotNull(ConnectionInput.buildClientIfValid("https://10.0.0.1:8080", "abc"))
        assertNotNull(ConnectionInput.buildClientIfValid("http://127.0.0.1:8080", "abc"))
    }
}