package es.bootleague.tv.update

object DownloadByteGuard {
    fun ensureContentLength(contentLength: Long, maxBytes: Long) {
        if (contentLength > maxBytes) {
            throw UpdateException("El APK supera el tamaño máximo permitido.")
        }
    }

    fun addReceived(current: Long, read: Int, maxBytes: Long): Long {
        if (read <= 0) return current
        val next = current + read
        if (next > maxBytes) {
            throw UpdateException("El APK supera el tamaño máximo permitido.")
        }
        return next
    }
}