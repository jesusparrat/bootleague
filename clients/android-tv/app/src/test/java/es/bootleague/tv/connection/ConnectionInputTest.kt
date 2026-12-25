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
        val result = ConnectionInput.validate("192.168.1.5:8080", "clave-segura")
        assertTrue(result.isSuccess)
        assertEquals("http://192.168.1.5:8080", result.getOrThrow().gatewayUrl)
        assertEquals("clave-segura", result.getOrThrow().token)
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
    fun buildClientIfValidToleraUrlCorrupta() {
        assertNull(ConnectionInput.buildClientIfValid(":::no-es-url", "token"))
    }

    @Test
    fun buildClientIfValidConstruyeConDatosBuenos() {
        assertNotNull(ConnectionInput.buildClientIfValid("http://10.0.0.1:8080", "abc"))
    }
}