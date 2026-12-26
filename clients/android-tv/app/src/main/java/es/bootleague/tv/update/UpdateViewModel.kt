package es.bootleague.tv.update

import android.app.Application
import androidx.annotation.VisibleForTesting
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

sealed class UpdateUiState {
    data object Idle : UpdateUiState()
    data object Checking : UpdateUiState()
    data object UpToDate : UpdateUiState()
    data class Available(
        val versionName: String,
        val notes: String,
        val apkUrl: String,
    ) : UpdateUiState()
    data class Downloading(val percent: Int?, val label: String) : UpdateUiState()
    data class Ready(val apkFile: File, val notice: String? = null) : UpdateUiState()
    data class Error(val message: String, val canRetry: Boolean) : UpdateUiState()
}

class UpdateViewModel(application: Application) : AndroidViewModel(application) {
    private val repo = OtaUpdateRepository(application)

    private val _state = MutableStateFlow<UpdateUiState>(UpdateUiState.Idle)
    val state: StateFlow<UpdateUiState> = _state.asStateFlow()

    private val _downloadInProgress = MutableStateFlow(false)
    val downloadInProgress: StateFlow<Boolean> = _downloadInProgress.asStateFlow()

    private var pendingRemote: OtaLatest? = null

    private val downloadInFlight = AtomicBoolean(false)
    private val checkInFlight = AtomicBoolean(false)
    private var downloadJob: Job? = null

    /**
     * Sustituye la descarga real en tests JVM (misma firma que [OtaUpdateRepository.downloadApk]).
     */
    @VisibleForTesting
    internal var downloadApkOverride: (suspend (OtaLatest, (Long, Long?) -> Unit) -> File)? = null

    @VisibleForTesting
    internal var fetchRemoteLatestOverride: (suspend () -> OtaLatest)? = null

    init {
        repo.cleanupStaleCache()
    }

    fun resetToIdle() {
        _state.value = UpdateUiState.Idle
    }

    fun reportError(message: String, canRetry: Boolean = true) {
        _state.value = UpdateUiState.Error(message, canRetry)
    }

    fun showInstallNotice(message: String) {
        val current = _state.value
        if (current is UpdateUiState.Ready) {
            _state.value = current.copy(notice = message)
        } else {
            _state.value = UpdateUiState.Error(message, canRetry = true)
        }
    }

    @VisibleForTesting
    internal fun setPendingRemoteForTest(remote: OtaLatest?) {
        pendingRemote = remote
    }

    fun checkForUpdate() {
        if (downloadInFlight.get() || downloadJob?.isActive == true) {
            return
        }
        if (!checkInFlight.compareAndSet(false, true)) {
            return
        }
        viewModelScope.launch {
            val previous = _state.value
            _state.value = UpdateUiState.Checking
            try {
                val remote = fetchRemoteLatestOverride?.invoke() ?: repo.fetchRemoteLatest()
                when (val offer = repo.evaluateOffer(remote)) {
                    is UpdateOfferResult.UpToDate -> {
                        pendingRemote = null
                        _state.value = UpdateUiState.UpToDate
                    }
                    is UpdateOfferResult.IncompatibleSdk -> {
                        pendingRemote = null
                        _state.value = UpdateUiState.Error(
                            "Esta actualización requiere Android API ${offer.minSdk} o superior.",
                            canRetry = false,
                        )
                    }
                    is UpdateOfferResult.Available -> {
                        pendingRemote = offer.latest
                        _state.value = UpdateUiState.Available(
                            versionName = offer.latest.versionName,
                            notes = offer.latest.notes.ifBlank {
                                "Versión ${offer.latest.versionName}"
                            },
                            apkUrl = offer.latest.apkUrl,
                        )
                    }
                }
            } catch (e: UpdateException) {
                pendingRemote = null
                _state.value = UpdateUiState.Error(e.message ?: "Error al buscar actualización.", true)
            } catch (e: CancellationException) {
                _state.value = if (previous is UpdateUiState.Checking) {
                    UpdateUiState.Idle
                } else {
                    previous
                }
                throw e
            } catch (e: Exception) {
                pendingRemote = null
                _state.value = UpdateUiState.Error("Error al buscar actualización.", true)
            } finally {
                checkInFlight.set(false)
            }
        }
    }

    fun cancelDownload() {
        val job = downloadJob
        if (job?.isActive == true) {
            job.cancel()
        }
    }

    fun downloadUpdate() {
        val remote = pendingRemote ?: return
        val activeJob = downloadJob
        if (activeJob?.isActive == true) {
            return
        }
        if (!downloadInFlight.compareAndSet(false, true)) {
            return
        }
        _downloadInProgress.value = true
        val previous = _state.value
        _state.value = UpdateUiState.Downloading(percent = null, label = "Descargando…")
        downloadJob = viewModelScope.launch {
            try {
                val file = downloadApk(remote) { received, total ->
                    val pct = if (total != null && total > 0) {
                        ((received * 100) / total).toInt().coerceIn(0, 100)
                    } else {
                        null
                    }
                    _state.value = UpdateUiState.Downloading(
                        percent = pct,
                        label = if (pct != null) "Descargando… $pct %" else "Descargando…",
                    )
                }
                _state.value = UpdateUiState.Ready(file)
            } catch (e: UpdateException) {
                _state.value = UpdateUiState.Error(e.message ?: "Error en la descarga.", true)
            } catch (e: CancellationException) {
                val vigente = pendingRemote
                _state.value = if (vigente != null) {
                    UpdateUiState.Available(
                        versionName = vigente.versionName,
                        notes = vigente.notes.ifBlank {
                            "Versión ${vigente.versionName}"
                        },
                        apkUrl = vigente.apkUrl,
                    )
                } else {
                    previous
                }
                throw e
            } catch (e: Exception) {
                _state.value = UpdateUiState.Error("Error en la descarga.", true)
            } finally {
                downloadInFlight.set(false)
                _downloadInProgress.value = false
            }
        }
    }

    private suspend fun downloadApk(
        remote: OtaLatest,
        onProgress: (received: Long, total: Long?) -> Unit,
    ): File {
        val override = downloadApkOverride
        return if (override != null) {
            override(remote, onProgress)
        } else {
            repo.downloadApk(remote, onProgress)
        }
    }
}
