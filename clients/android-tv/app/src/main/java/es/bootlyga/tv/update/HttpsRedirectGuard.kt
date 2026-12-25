package es.bootlyga.tv.update

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.Response

/**
 * Rechaza respuestas cuya URL final no sea https (incluidos redirects a http).
 */
class HttpsRedirectGuard : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val requestUrl = chain.request().url
        if (!requestUrl.isHttps) {
            throw UpdateException("La petición no usa https: ${requestUrl.host}")
        }
        val response = chain.proceed(chain.request())
        val finalUrl = response.request.url
        if (!finalUrl.isHttps) {
            response.close()
            throw UpdateException("Redirect inseguro a ${finalUrl.scheme}://")
        }
        return response
    }
}