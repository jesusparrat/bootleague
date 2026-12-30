package es.bootleague.tv.ui

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import es.bootleague.tv.AppScreen
import es.bootleague.tv.AppViewModel
import es.bootleague.tv.BuildConfig
import es.bootleague.tv.ConnectionAuthMode
import es.bootleague.tv.HomeFocusResolver
import es.bootleague.tv.HomeFocusTarget
import es.bootleague.tv.connection.DefaultServerConfig
import es.bootleague.tv.domain.AgendaEvent
import es.bootleague.tv.domain.Channel
import es.bootleague.tv.domain.MadridServiceDay
import es.bootleague.tv.domain.Source
import es.bootleague.tv.prefs.ConnectionPreferences
import es.bootleague.tv.prefs.TestTokenCipherRule
import es.bootleague.tv.prefs.UiPreferences
import es.bootleague.tv.ui.theme.BootLeaguePalettes
import es.bootleague.tv.update.MainDispatcherRule
import kotlinx.coroutines.ExperimentalCoroutinesApi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.time.Instant

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [28])
@OptIn(ExperimentalCoroutinesApi::class)
class Wave9UiBehaviorTest {
    @get:Rule
    val mainDispatcher = MainDispatcherRule()

    @get:Rule
    val tokenCipherRule = TestTokenCipherRule()

    private lateinit var app: Application

    @Before
    fun resetPrefs() {
        app = ApplicationProvider.getApplicationContext()
        app.getSharedPreferences(ConnectionPreferences.NAME, Context.MODE_PRIVATE).edit().clear().commit()
        app.getSharedPreferences(UiPreferences.NAME, Context.MODE_PRIVATE).edit().clear().commit()
    }

    @Test
    fun keyboardSafeFieldDoesNotEditOnFocusEntersOnOkAndExitsOnBack() {
        var state = SettingsFieldState()
        assertFalse(state.editing)

        // Pasar con el D-pad solo marca foco, nunca entra en edición
        state = SettingsFieldStateMachine.onFocusChanged(state, focused = true)
        assertTrue(state.focused)
        assertFalse(state.editing)

        // Solo al pulsar OK entra en edición
        state = SettingsFieldStateMachine.onConfirm(state)
        assertTrue(state.editing)

        // Back / Done sale de la edición
        state = SettingsFieldStateMachine.onExitEdit(state)
        assertFalse(state.editing)
    }

    @Test
    fun connectedSettingsHidesConnectionFieldsUntilExplicitActionAndHandlesBack() {
        var state = SettingsPanelStateMachine.initial(isConfigured = true)
        assertFalse(state.showsConnectionFields)
        assertFalse(state.confirmingUnlink)

        // Abrir "Cambiar servidor" despliega los campos
        state = SettingsPanelStateMachine.openChangeServer(state)
        assertTrue(state.showsConnectionFields)
        assertEquals(ConnectionEditPanel.ChangeServer, state.connectionPanel)

        // Back cierra el panel desplegado primero
        val (afterBack1, outcome1) = SettingsPanelStateMachine.onBackPressed(state)
        assertEquals(SettingsBackOutcome.Consumed, outcome1)
        assertFalse(afterBack1.showsConnectionFields)

        // "Volver a emparejar" vuelve a desplegar campos
        state = SettingsPanelStateMachine.openRepair(afterBack1)
        assertTrue(state.showsConnectionFields)
        assertEquals(ConnectionEditPanel.Repair, state.connectionPanel)

        // Pedir desvincular cierra edición y abre confirmación
        state = SettingsPanelStateMachine.requestUnlink(state)
        assertTrue(state.confirmingUnlink)
        assertFalse(state.showsConnectionFields)

        // Back cierra confirmación antes de salir de Ajustes
        val (afterBack2, outcome2) = SettingsPanelStateMachine.onBackPressed(state)
        assertEquals(SettingsBackOutcome.Consumed, outcome2)
        assertFalse(afterBack2.confirmingUnlink)

        // Siguiente Back sale de Ajustes hacia Home
        val (_, outcome3) = SettingsPanelStateMachine.onBackPressed(afterBack2)
        assertEquals(SettingsBackOutcome.ExitSettings, outcome3)
    }

    @Test
    fun welcomeModeShowsConnectionFieldsByDefault() {
        val welcome = SettingsPanelStateMachine.initial(isConfigured = false)
        assertTrue(welcome.showsConnectionFields)
        assertFalse(welcome.confirmingUnlink)
    }

    @Test
    fun unlinkDeviceClearsConnectionReturnsToWelcomeAndPreservesTheme() {
        val connPrefs = ConnectionPreferences(app)
        val uiPrefs = UiPreferences(app)
        connPrefs.save("http://127.0.0.1:8080", "token-guardado")
        uiPrefs.savePalette(BootLeaguePalettes.OledPuro)

        val vm = AppViewModel(app)
        assertTrue(vm.hasSavedConnection())
        assertEquals(AppScreen.Home, vm.screen.value)
        assertEquals(BootLeaguePalettes.OledPuro, vm.palette.value)

        vm.unlinkDevice()

        assertFalse(vm.hasSavedConnection())
        assertEquals("", connPrefs.readGatewayUrl())
        assertNull(connPrefs.readToken())
        assertEquals(AppScreen.Settings, vm.screen.value)
        assertEquals(DefaultServerConfig.sanitize(BuildConfig.DEFAULT_SERVER_URL), vm.connection.value.gatewayUrl)
        assertEquals("", vm.connection.value.token)
        assertEquals(ConnectionAuthMode.DeviceFlow, vm.connection.value.authMode)
        assertNull(vm.clientOrNull())

        // El tema guardado se conserva intacto
        assertEquals(BootLeaguePalettes.OledPuro, vm.palette.value)
        assertEquals(BootLeaguePalettes.OledPuro, uiPrefs.readPalette())
    }

    @Test
    fun homeFocusResolverRestoresOriginOrFallsBackToFirstItem() {
        val c1 = Channel(id = "ch1", name = "Canal 1", group = "Deportes")
        val c2 = Channel(id = "ch2", name = "Canal 2", group = "Deportes")
        val s1 = Source(id = "s1", channelId = "ch1", acestreamId = "id1")
        val s2 = Source(id = "s2", channelId = "ch2", acestreamId = "id2")
        val rows = listOf(
            AppViewModel.ChannelRow(c1, s1, listOf(s1)),
            AppViewModel.ChannelRow(c2, s2, listOf(s2)),
        )

        // Sin origen: foco inicial en el primer canal
        assertEquals("ch1", HomeFocusResolver.resolveChannelId(rows, null))
        // Con origen existente: restaura ese canal
        assertEquals("ch2", HomeFocusResolver.resolveChannelId(rows, HomeFocusTarget.ChannelCard("ch2")))
        // Si el canal ya no existe: cae en el primero
        assertEquals("ch1", HomeFocusResolver.resolveChannelId(rows, HomeFocusTarget.ChannelCard("ch999")))

        val e1 = AgendaEvent(
            id = "ev1",
            sport = "football",
            competition = "Liga",
            title = "Partido 1",
            startsAt = "2026-12-26T20:00:00Z",
            timeKnown = true,
            confidence = "confirmed",
        )
        val e2 = AgendaEvent(
            id = "ev2",
            sport = "nba",
            competition = "NBA",
            title = "Partido 2",
            startsAt = "2026-12-26T22:00:00Z",
            timeKnown = true,
            confidence = "confirmed",
        )
        val groups = MadridServiceDay.groupEvents(listOf(e1, e2), now = Instant.parse("2026-12-26T12:00:00Z"))
        val matcher: (AgendaEvent) -> List<Channel> = { ev ->
            if (ev.id == "ev1") listOf(c1) else listOf(c1, c2)
        }

        assertEquals("ev1" to "ch1", HomeFocusResolver.resolveAgendaActionKey(groups, matcher, null))
        assertEquals(
            "ev2" to "ch2",
            HomeFocusResolver.resolveAgendaActionKey(
                groups,
                matcher,
                HomeFocusTarget.AgendaEventChannel("ev2", "ch2"),
            ),
        )
        assertEquals(
            "ev1" to "ch1",
            HomeFocusResolver.resolveAgendaActionKey(
                groups,
                matcher,
                HomeFocusTarget.AgendaEventChannel("ev_missing", "ch2"),
            ),
        )
    }

    @Test
    fun agendaListModelBuildsSlotSubheadersAndCountsAllHeadersInFlatIndex() {
        val c1 = Channel(id = "ch1", name = "DAZN LaLiga", group = "Deportes")
        val c2 = Channel(id = "ch2", name = "M+ Liga", group = "Deportes")
        // 2026-12-26 en Europe/Madrid (UTC+1):
        // 16:00Z = 17:00 CET -> Tarde
        // 20:00Z = 21:00 CET -> Noche
        // 01:00Z (27 dic) = 02:00 CET -> Madrugada (mismo día de servicio 2026-12-26)
        val eTarde = AgendaEvent(
            id = "ev_tarde",
            sport = "football",
            competition = "LaLiga",
            title = "Partido Tarde",
            startsAt = "2026-12-26T16:00:00Z",
            timeKnown = true,
            confidence = "confirmed",
        )
        val eNoche = AgendaEvent(
            id = "ev_noche",
            sport = "football",
            competition = "LaLiga",
            title = "Partido Noche",
            startsAt = "2026-12-26T20:00:00Z",
            timeKnown = true,
            confidence = "confirmed",
        )
        val eMadrugada = AgendaEvent(
            id = "ev_madrugada",
            sport = "nba",
            competition = "NBA",
            title = "Partido Madrugada",
            startsAt = "2026-12-27T01:00:00Z",
            timeKnown = true,
            confidence = "confirmed",
        )
        val groups = MadridServiceDay.groupEvents(
            listOf(eTarde, eNoche, eMadrugada),
            now = Instant.parse("2026-12-26T12:00:00Z"),
        )
        val matcher: (AgendaEvent) -> List<Channel> = { ev ->
            if (ev.id == "ev_noche") listOf(c1, c2) else listOf(c1)
        }
        val rows = AgendaListModel.buildRows(groups, matcher)

        // Orden esperado:
        // 0: DayHeader(Hoy)
        // 1: SlotHeader(Tarde)
        // 2: EventRow(ev_tarde)
        // 3: SlotHeader(Noche)
        // 4: EventRow(ev_noche)
        // 5: SlotHeader(Madrugada)
        // 6: EventRow(ev_madrugada)
        assertEquals(7, rows.size)
        assertTrue(rows[0] is AgendaListRow.DayHeader)
        assertEquals("Hoy", (rows[0] as AgendaListRow.DayHeader).label)
        assertEquals(AgendaTimeSlot.Tarde, (rows[1] as AgendaListRow.SlotHeader).slot)
        assertEquals("ev_tarde", (rows[2] as AgendaListRow.EventRow).item.event.id)
        assertEquals(AgendaTimeSlot.Noche, (rows[3] as AgendaListRow.SlotHeader).slot)
        assertEquals("ev_noche", (rows[4] as AgendaListRow.EventRow).item.event.id)
        assertEquals(AgendaTimeSlot.Madrugada, (rows[5] as AgendaListRow.SlotHeader).slot)
        assertEquals("ev_madrugada", (rows[6] as AgendaListRow.EventRow).item.event.id)

        // Primer evento: rowIndex == 2, pero scrollIndex == 0 para mantener "Hoy" visible
        val firstPlan = AgendaListModel.planFocusScroll(rows, null)
        assertEquals(AgendaFocusPlan(eventId = "ev_tarde", rowIndex = 2, scrollIndex = 0), firstPlan)

        // Restaurar AgendaEventChannel(ev_noche, ch2) -> fila de ev_noche en índice real 4
        val nightPlan = AgendaListModel.planFocusScroll(
            rows,
            HomeFocusTarget.AgendaEventChannel("ev_noche", "ch2"),
        )
        assertEquals(AgendaFocusPlan(eventId = "ev_noche", rowIndex = 4, scrollIndex = 4), nightPlan)

        // Restauración solo una vez: un tick de reloj posterior no vuelve a robar el foco
        assertTrue(
            AgendaListModel.shouldRestoreFocus(
                lastFocusTarget = HomeFocusTarget.AgendaEventChannel("ev_noche", "ch2"),
                restoredTarget = null,
                didInitialFocus = false,
            ),
        )
        assertFalse(
            AgendaListModel.shouldRestoreFocus(
                lastFocusTarget = HomeFocusTarget.AgendaEventChannel("ev_noche", "ch2"),
                restoredTarget = HomeFocusTarget.AgendaEventChannel("ev_noche", "ch2"),
                didInitialFocus = true,
            ),
        )
        // Entrada inicial con null enfoca una vez
        assertTrue(
            AgendaListModel.shouldRestoreFocus(
                lastFocusTarget = null,
                restoredTarget = null,
                didInitialFocus = false,
            ),
        )
        assertFalse(
            AgendaListModel.shouldRestoreFocus(
                lastFocusTarget = null,
                restoredTarget = null,
                didInitialFocus = true,
            ),
        )
    }

    @Test
    fun agendaTabFocusesFirstActionableEventWhenEnteringFromChannelCardAndIgnoresClockTick() {
        val c1 = Channel(id = "ch1", name = "DAZN LaLiga", group = "Deportes")
        val eSinCanal = AgendaEvent(
            id = "ev_sin_canal",
            sport = "football",
            competition = "LaLiga",
            title = "Partido sin canal",
            startsAt = "2026-12-26T16:00:00Z",
            timeKnown = true,
            confidence = "confirmed",
        )
        val eConCanal = AgendaEvent(
            id = "ev_con_canal",
            sport = "football",
            competition = "LaLiga",
            title = "Partido con canal",
            startsAt = "2026-12-26T20:00:00Z",
            timeKnown = true,
            confidence = "confirmed",
        )
        val channelCardOrigin = HomeFocusTarget.ChannelCard("ch1")

        // Entrar en Agenda desde Canales (lastFocusTarget = ChannelCard) debe enfocar una vez
        assertTrue(
            AgendaListModel.shouldRestoreFocus(
                lastFocusTarget = channelCardOrigin,
                restoredTarget = null,
                didInitialFocus = false,
            ),
        )

        // Tras ejecutar el foco inicial, un nuevo cálculo (por ejemplo tras un tick de 60 s)
        // no debe volver a pedir foco ni robarlo
        assertFalse(
            AgendaListModel.shouldRestoreFocus(
                lastFocusTarget = channelCardOrigin,
                restoredTarget = null,
                didInitialFocus = true,
            ),
        )

        // Al volver de un evento del reproductor diferente sí vuelve a restaurar
        val fromPlayer = HomeFocusTarget.AgendaEventChannel("ev_con_canal", "ch1")
        assertTrue(
            AgendaListModel.shouldRestoreFocus(
                lastFocusTarget = fromPlayer,
                restoredTarget = null,
                didInitialFocus = true,
            ),
        )
        assertFalse(
            AgendaListModel.shouldRestoreFocus(
                lastFocusTarget = fromPlayer,
                restoredTarget = fromPlayer,
                didInitialFocus = true,
            ),
        )

        // La resolución de foco salta filas sin canal y apunta al primer evento accionable
        val t0 = Instant.parse("2026-12-26T12:00:00Z")
        val matcher: (AgendaEvent) -> List<Channel> = { ev ->
            if (ev.id == "ev_con_canal") listOf(c1) else emptyList()
        }
        val rowsT0 = AgendaListModel.buildRows(
            MadridServiceDay.groupEvents(listOf(eSinCanal, eConCanal), now = t0),
            matcher,
        )
        val planFromChannelCard = AgendaListModel.planFocusScroll(rowsT0, channelCardOrigin)
        assertEquals("ev_con_canal", planFromChannelCard?.eventId)

        // Si el objetivo pedido ya no tiene canal, cae al primer evento accionable
        val planMissingChannel = AgendaListModel.planFocusScroll(
            rowsT0,
            HomeFocusTarget.AgendaEventChannel("ev_sin_canal", "ch_gone"),
        )
        assertEquals("ev_con_canal", planMissingChannel?.eventId)

        // Si no hay ningún evento con canal, no fuerza foco sobre filas no interactivas
        val rowsNoChannels = AgendaListModel.buildRows(
            MadridServiceDay.groupEvents(listOf(eSinCanal), now = t0),
        ) { emptyList() }
        assertNull(AgendaListModel.resolveTargetEventId(rowsNoChannels, channelCardOrigin))
        assertNull(AgendaListModel.planFocusScroll(rowsNoChannels, channelCardOrigin))

        // Simular avance del reloj de 60 s: la decisión de foco sigue siendo false
        val tPlus60s = t0.plusSeconds(60)
        val rowsT60 = AgendaListModel.buildRows(
            MadridServiceDay.groupEvents(listOf(eSinCanal, eConCanal), now = tPlus60s),
            matcher,
        )
        assertEquals("ev_con_canal", AgendaListModel.resolveTargetEventId(rowsT60, channelCardOrigin))
        assertFalse(
            AgendaListModel.shouldRestoreFocus(
                lastFocusTarget = channelCardOrigin,
                restoredTarget = null,
                didInitialFocus = true,
            ),
        )

        // Verificar que AgendaTab en HomeScreen.kt delega realmente en AgendaListModel.shouldRestoreFocus
        // y que LaunchedEffect solo depende de lastFocusTarget (no de `now`).
        val homeScreenFile = listOf(
            File("src/main/java/es/bootleague/tv/ui/HomeScreen.kt"),
            File("app/src/main/java/es/bootleague/tv/ui/HomeScreen.kt"),
        ).firstOrNull { it.exists() }
        assertTrue("No se encontró HomeScreen.kt", homeScreenFile != null)
        val source = homeScreenFile!!.readText()
        assertTrue(
            "AgendaTab debe usar AgendaListModel.shouldRestoreFocus",
            source.contains("AgendaListModel.shouldRestoreFocus(lastFocusTarget, restoredTarget, didInitialFocus)"),
        )
        assertTrue(
            "LaunchedEffect de foco en AgendaTab debe depender de lastFocusTarget y hasActionableFocusTarget",
            source.contains("LaunchedEffect(lastFocusTarget, hasActionableFocusTarget)"),
        )
        assertTrue(
            "AgendaTab debe calcular hasActionableFocusTarget con AgendaListModel.planFocusScroll",
            source.contains("val hasActionableFocusTarget = remember(agendaRows, lastFocusTarget)"),
        )
        assertTrue(
            "Las filas sin canal deben mostrar 'Sin canal asignado'",
            source.contains("\"Sin canal asignado\""),
        )
    }

    @Test
    fun agendaTabRetriesInitialFocusWhenActionableRowArrivesLaterWithoutStealingOnClockTick() {
        val c1 = Channel(id = "ch1", name = "DAZN LaLiga", group = "Deportes")
        val eSinCanal = AgendaEvent(
            id = "ev_sin_canal",
            sport = "football",
            competition = "LaLiga",
            title = "Partido sin canal",
            startsAt = "2026-12-26T16:00:00Z",
            timeKnown = true,
            confidence = "confirmed",
        )
        val eConCanal = AgendaEvent(
            id = "ev_con_canal",
            sport = "football",
            competition = "LaLiga",
            title = "Partido con canal",
            startsAt = "2026-12-26T20:00:00Z",
            timeKnown = true,
            confidence = "confirmed",
        )
        val origin = HomeFocusTarget.ChannelCard("ch1")
        val t0 = Instant.parse("2026-12-26T12:00:00Z")
        var didInitialFocus = false
        val restoredTarget: HomeFocusTarget? = null

        // 1. Al entrar en Agenda desde ChannelCard no hay filas accionables todavía.
        val rowsInitial = AgendaListModel.buildRows(
            MadridServiceDay.groupEvents(listOf(eSinCanal), now = t0),
        ) { emptyList() }
        val initialPlan = AgendaListModel.planFocusScroll(rowsInitial, origin)
        assertNull(initialPlan)
        val hasActionableInitial = initialPlan != null
        assertFalse(hasActionableInitial)
        // Como el plan es null, didInitialFocus permanece en false.
        assertFalse(didInitialFocus)

        // 2. Más tarde aparece una fila accionable con el mismo lastFocusTarget.
        val rowsWithChannel = AgendaListModel.buildRows(
            MadridServiceDay.groupEvents(listOf(eSinCanal, eConCanal), now = t0),
        ) { ev -> if (ev.id == "ev_con_canal") listOf(c1) else emptyList() }
        val latePlan = AgendaListModel.planFocusScroll(rowsWithChannel, origin)
        val hasActionableLate = latePlan != null
        assertTrue(hasActionableLate)
        assertTrue(
            AgendaListModel.shouldRestoreFocus(
                lastFocusTarget = origin,
                restoredTarget = restoredTarget,
                didInitialFocus = didInitialFocus,
            ),
        )
        assertEquals("ev_con_canal", latePlan?.eventId)

        // Se ejecuta el foco inicial una vez obtenido un plan válido.
        didInitialFocus = true

        // 3. Un tick de reloj posterior (60 s) no vuelve a restaurar ni robar el foco.
        val tPlus60s = t0.plusSeconds(60)
        val rowsT60 = AgendaListModel.buildRows(
            MadridServiceDay.groupEvents(listOf(eSinCanal, eConCanal), now = tPlus60s),
        ) { ev -> if (ev.id == "ev_con_canal") listOf(c1) else emptyList() }
        assertTrue(AgendaListModel.planFocusScroll(rowsT60, origin) != null)
        assertFalse(
            AgendaListModel.shouldRestoreFocus(
                lastFocusTarget = origin,
                restoredTarget = restoredTarget,
                didInitialFocus = didInitialFocus,
            ),
        )
    }

    @Test
    fun welcomeInitialFocusTargetsVisibleControlForRequiresServerChangeAndAllWelcomeStates() {
        // Caso de regresion: requiresServerChange = true con gatewayUrl no vacio
        // (p. ej. URL http:// LAN invalidada al arrancar) debe enfocar el campo URL del servidor.
        assertTrue(
            WelcomeFocusPolicy.showServerEditor(
                editingWelcomeServer = true,
                requiresServerChange = true,
                gatewayUrl = "http://192.168.1.10:8080",
                authMode = ConnectionAuthMode.DeviceFlow,
            ),
        )
        assertEquals(
            WelcomeInitialFocusTarget.ServerUrlField,
            WelcomeFocusPolicy.resolveInitialFocusTarget(
                editingWelcomeServer = false,
                requiresServerChange = true,
                gatewayUrl = "http://192.168.1.10:8080",
                authMode = ConnectionAuthMode.DeviceFlow,
            ),
        )

        // Instalacion nueva sin URL por defecto -> campo URL del servidor
        assertEquals(
            WelcomeInitialFocusTarget.ServerUrlField,
            WelcomeFocusPolicy.resolveInitialFocusTarget(
                editingWelcomeServer = true,
                requiresServerChange = false,
                gatewayUrl = "",
                authMode = ConnectionAuthMode.DeviceFlow,
            ),
        )

        // Instalacion con URL HTTPS valida y sin edicion abierta -> boton primario de Device Flow
        assertEquals(
            WelcomeInitialFocusTarget.DeviceFlowPrimaryButton,
            WelcomeFocusPolicy.resolveInitialFocusTarget(
                editingWelcomeServer = false,
                requiresServerChange = false,
                gatewayUrl = "https://tv.example.com",
                authMode = ConnectionAuthMode.DeviceFlow,
            ),
        )

        // Modo clave manual siempre muestra el editor y enfoca el campo URL del servidor
        assertEquals(
            WelcomeInitialFocusTarget.ServerUrlField,
            WelcomeFocusPolicy.resolveInitialFocusTarget(
                editingWelcomeServer = false,
                requiresServerChange = false,
                gatewayUrl = "https://tv.example.com",
                authMode = ConnectionAuthMode.Token,
            ),
        )

        // Con requiresServerChange = true, Back se consume sin cerrar Ajustes ni ocultar el editor
        assertTrue(
            WelcomeFocusPolicy.shouldHandleWelcomeBack(
                editingWelcomeServer = false,
                requiresServerChange = true,
                gatewayUrl = "http://192.168.1.10:8080",
            ),
        )
        assertTrue(
            WelcomeFocusPolicy.shouldHandleWelcomeBack(
                editingWelcomeServer = true,
                requiresServerChange = true,
                gatewayUrl = "http://192.168.1.10:8080",
            ),
        )
        assertTrue(
            WelcomeFocusPolicy.shouldHandleWelcomeBack(
                editingWelcomeServer = false,
                requiresServerChange = true,
                gatewayUrl = "",
            ),
        )
        assertFalse(
            WelcomeFocusPolicy.shouldCloseWelcomeEditorOnBack(
                editingWelcomeServer = true,
                requiresServerChange = true,
                gatewayUrl = "http://192.168.1.10:8080",
            ),
        )
        assertFalse(
            WelcomeFocusPolicy.shouldCloseWelcomeEditorOnBack(
                editingWelcomeServer = false,
                requiresServerChange = true,
                gatewayUrl = "http://192.168.1.10:8080",
            ),
        )
        assertFalse(
            WelcomeFocusPolicy.shouldCloseWelcomeEditorOnBack(
                editingWelcomeServer = true,
                requiresServerChange = true,
                gatewayUrl = "",
            ),
        )

        // Sin requiresServerChange, Back cierra el editor solo si estaba abierto con URL no vacia
        assertTrue(
            WelcomeFocusPolicy.shouldHandleWelcomeBack(
                editingWelcomeServer = true,
                requiresServerChange = false,
                gatewayUrl = "https://tv.example.com",
            ),
        )
        assertTrue(
            WelcomeFocusPolicy.shouldCloseWelcomeEditorOnBack(
                editingWelcomeServer = true,
                requiresServerChange = false,
                gatewayUrl = "https://tv.example.com",
            ),
        )
        assertFalse(
            WelcomeFocusPolicy.shouldHandleWelcomeBack(
                editingWelcomeServer = true,
                requiresServerChange = false,
                gatewayUrl = "",
            ),
        )
        assertFalse(
            WelcomeFocusPolicy.shouldCloseWelcomeEditorOnBack(
                editingWelcomeServer = true,
                requiresServerChange = false,
                gatewayUrl = "",
            ),
        )
        assertFalse(
            WelcomeFocusPolicy.shouldHandleWelcomeBack(
                editingWelcomeServer = false,
                requiresServerChange = false,
                gatewayUrl = "https://tv.example.com",
            ),
        )
        assertFalse(
            WelcomeFocusPolicy.shouldCloseWelcomeEditorOnBack(
                editingWelcomeServer = false,
                requiresServerChange = false,
                gatewayUrl = "https://tv.example.com",
            ),
        )
        assertFalse(
            WelcomeFocusPolicy.shouldCloseWelcomeEditorOnBack(
                editingWelcomeServer = false,
                requiresServerChange = false,
                gatewayUrl = "",
            ),
        )

        // Verificar wiring en SettingsScreen.kt, HomeScreen.kt, AndroidManifest.xml y network_security_config.xml
        val settingsFile = listOf(
            File("src/main/java/es/bootleague/tv/ui/SettingsScreen.kt"),
            File("app/src/main/java/es/bootleague/tv/ui/SettingsScreen.kt"),
        ).firstOrNull { it.exists() }
        assertTrue("No se encontro SettingsScreen.kt", settingsFile != null)
        val settingsSource = settingsFile!!.readText()
        assertTrue(
            "SettingsScreen debe resolver el foco inicial con WelcomeFocusPolicy",
            settingsSource.contains("WelcomeFocusPolicy.resolveInitialFocusTarget"),
        )
        assertTrue(
            "SettingsScreen debe consumir Back bajo requiresServerChange usando WelcomeFocusPolicy",
            settingsSource.contains("WelcomeFocusPolicy.shouldHandleWelcomeBack"),
        )
        assertTrue(
            "SettingsScreen debe decidir cierre del editor con WelcomeFocusPolicy",
            settingsSource.contains("WelcomeFocusPolicy.shouldCloseWelcomeEditorOnBack"),
        )
        assertTrue(
            "SettingsField debe asignar initialFocus cuando el objetivo es ServerUrlField",
            settingsSource.contains("welcomeInitialFocusTarget == WelcomeInitialFocusTarget.ServerUrlField"),
        )
        assertTrue(
            "El boton de Device Flow debe asignar initialFocus cuando el objetivo es DeviceFlowPrimaryButton",
            settingsSource.contains("welcomeInitialFocusTarget == WelcomeInitialFocusTarget.DeviceFlowPrimaryButton"),
        )

        val homeScreenFile = listOf(
            File("src/main/java/es/bootleague/tv/ui/HomeScreen.kt"),
            File("app/src/main/java/es/bootleague/tv/ui/HomeScreen.kt"),
        ).firstOrNull { it.exists() }
        assertTrue("No se encontro HomeScreen.kt", homeScreenFile != null)
        val homeSource = homeScreenFile!!.readText()
        assertTrue(
            "HomeScreen debe purgar eventFocusRequesters cuando cambien los eventos visibles",
            homeSource.contains("eventFocusRequesters.keys.retainAll(visibleEventIds)"),
        )

        val manifestFile = listOf(
            File("src/main/AndroidManifest.xml"),
            File("app/src/main/AndroidManifest.xml"),
        ).firstOrNull { it.exists() }
        assertTrue("No se encontro AndroidManifest.xml", manifestFile != null)
        val manifestSource = manifestFile!!.readText()
        assertFalse(
            "AndroidManifest.xml no debe declarar usesCleartextTraffic=true",
            manifestSource.contains("usesCleartextTraffic"),
        )

        val netSecFile = listOf(
            File("src/main/res/xml/network_security_config.xml"),
            File("app/src/main/res/xml/network_security_config.xml"),
        ).firstOrNull { it.exists() }
        assertTrue("No se encontro network_security_config.xml", netSecFile != null)
        val netSecSource = netSecFile!!.readText()
        assertTrue(netSecSource.contains("cleartextTrafficPermitted=\"false\""))
        assertTrue(netSecSource.contains(">localhost<"))
        assertTrue(netSecSource.contains(">127.0.0.1<"))
        assertTrue(netSecSource.contains(">::1<"))
    }
}
