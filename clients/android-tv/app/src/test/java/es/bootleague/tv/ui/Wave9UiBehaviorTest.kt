package es.bootleague.tv.ui

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import es.bootleague.tv.AppScreen
import es.bootleague.tv.AppViewModel
import es.bootleague.tv.ConnectionAuthMode
import es.bootleague.tv.HomeFocusResolver
import es.bootleague.tv.HomeFocusTarget
import es.bootleague.tv.domain.AgendaEvent
import es.bootleague.tv.domain.Channel
import es.bootleague.tv.domain.MadridServiceDay
import es.bootleague.tv.domain.Source
import es.bootleague.tv.prefs.ConnectionPreferences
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
import java.time.Instant

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [28])
@OptIn(ExperimentalCoroutinesApi::class)
class Wave9UiBehaviorTest {
    @get:Rule
    val mainDispatcher = MainDispatcherRule()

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
        assertEquals("", connPrefs.readToken())
        assertEquals(AppScreen.Settings, vm.screen.value)
        assertEquals("", vm.connection.value.gatewayUrl)
        assertEquals("", vm.connection.value.token)
        assertEquals(ConnectionAuthMode.Pairing, vm.connection.value.authMode)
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
                HomeFocusTarget.AgendaEventChannel("ev_noche", "ch2"),
                alreadyRestored = false,
            ),
        )
        assertFalse(
            AgendaListModel.shouldRestoreFocus(
                HomeFocusTarget.AgendaEventChannel("ev_noche", "ch2"),
                alreadyRestored = true,
            ),
        )
        assertFalse(AgendaListModel.shouldRestoreFocus(null, alreadyRestored = false))
    }
}
