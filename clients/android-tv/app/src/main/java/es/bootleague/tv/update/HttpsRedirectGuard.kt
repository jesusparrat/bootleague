package es.bootleague.tv.update

import okhttp3.Interceptor
import okhttp3.Response

/**
 * Rechaza respuestas cuya URL final o cualquier redirect intermedio no sea https.
 */
class HttpsRedirectGuard : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val requestUrl = chain.request().url
        if (!requestUrl.isHttps) {
            throw UpdateException("La petición no usa https: ${requestUrl.host}")
        }
        val response = chain.proceed(chain.request())
        HttpsRedirectValidator.validateResponseChainClosingOnFailure(response)
        return response
    }
}

object HttpsRedirectValidator {
    fun validateResponseChain(response: Response) {
        var current: Response? = response
        while (current != null) {
            if (!current.request.url.isHttps) {
                throw UpdateException("Redirect inseguro a ${current.request.url.scheme}://")
            }
            current = current.priorResponse
        }
    }

    fun validateResponseChainClosingOnFailure(response: Response) {
        try {
            validateResponseChain(response)
        } catch (e: UpdateException) {
            response.close()
            throw e
        }
    }
}