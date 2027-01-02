package es.bootleague.tv.ui

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import es.bootleague.tv.AppViewModel
import es.bootleague.tv.HomeFocusTarget
import es.bootleague.tv.HomeTab
import es.bootleague.tv.domain.AgendaDayFilter
import es.bootleague.tv.domain.AgendaEvent
import es.bootleague.tv.domain.AgendaSportGroup
import es.bootleague.tv.domain.Catalog
import es.bootleague.tv.domain.Channel
import es.bootleague.tv.domain.MadridServiceDay
import es.bootleague.tv.prefs.ConnectionPreferences
import es.bootleague.tv.prefs.UiPreferences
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
class AgendaParityTest {
    @get:Rule
    val mainDispatcher = MainDispatcherRule()

    private lateinit var app: Application

    @Before
    fun resetPrefs() {
        app = ApplicationProvider.getApplicationContext()
        app.getSharedPreferences(ConnectionPreferences.NAME, Context.MODE_PRIVATE).edit().clear().commit()
        app.getSharedPreferences(UiPreferences.NAME, Context.MODE_PRIVATE).edit().clear().commit()
    }

    private fun event(
        id: String,
        sport: String = "football",
        competition: String = "Liga Nacional",
        title: String = "Evento $id",
        startsAt: String = "2026-12-30T20:00:00Z",
        timeKnown: Boolean = true,
        broadcasters: List<String> = emptyList(),
        confidence: String = "confirmed",
    ) = AgendaEvent(
        id = id,
        sport = sport,
        competition = competition,
        title = title,
        startsAt = startsAt,
        timeKnown = timeKnown,
        broadcasters = broadcasters,
        confidence = confidence,
    )

    @Test
    fun agendaDaySportGroupAndCompetitionFiltersPreserveAcrossTabsAndResetWhenDayLacksSport() {
        val now = Instant.parse("2026-12-30T15:00:00Z")
        val events = listOf(
            event("e1", sport = "football", competition = "Copa del Rey · J12", startsAt = "2026-12-30T19:00:00Z"),
            event("e2", sport = "football", competition = "Champions League", startsAt = "2026-12-30T20:00:00Z"),
            event("e3", sport = "other", competition = "Euroliga · J20", startsAt = "2026-12-30T19:30:00Z"),
            event("e4", sport = "f1", competition = "Fórmula 1", startsAt = "2026-12-31T14:00:00Z"),
        )

        val vm = AppViewModel(app)
        vm.setCatalogForTesting(Catalog(version = 1, events = events))
        vm.selectHomeTab(HomeTab.Agenda)
        vm.selectAgendaSportGroup(AgendaSportGroup.Football)
        vm.toggleAgendaCompetition("copa-del-rey")

        assertEquals(AgendaDayFilter.Today, vm.home.value.selectedAgendaDay)
        assertEquals(AgendaSportGroup.Football, vm.home.value.selectedAgendaSportGroup)
        assertEquals("copa-del-rey", vm.home.value.selectedAgendaCompetition)

        val filteredView = vm.agendaViewForHome(now)
        assertEquals(listOf("e1"), filteredView.visibleEvents.map { it.id })

        // Toggle del mismo sub-chip de competición lo desactiva
        vm.toggleAgendaCompetition("copa-del-rey")
        assertEquals("", vm.home.value.selectedAgendaCompetition)

        // Salir a Canales y volver a Agenda conserva el grupo deportivo
        vm.selectHomeTab(HomeTab.Channels)
        assertEquals(AgendaSportGroup.Football, vm.home.value.selectedAgendaSportGroup)
        vm.selectHomeTab(HomeTab.Agenda)
        assertEquals(AgendaSportGroup.Football, vm.home.value.selectedAgendaSportGroup)

        // Cambiar a Mañana donde no hay fútbol resetea a Todos automáticamente
        vm.selectAgendaDay(AgendaDayFilter.Tomorrow, now = now)
        assertEquals(AgendaDayFilter.Tomorrow, vm.home.value.selectedAgendaDay)
        assertEquals(AgendaSportGroup.All, vm.home.value.selectedAgendaSportGroup)
        assertEquals("", vm.home.value.selectedAgendaCompetition)
        assertEquals(listOf("e4"), vm.agendaViewForHome(now).visibleEvents.map { it.id })
    }

    @Test
    fun enrichedRowFormatsSportGroupCompetitionAndEliminatesEmisorasDuplicationWhenMatched() {
        val c1 = Channel(id = "ch1", name = "Red Arena Liga", group = "Deportes")
        val c2 = Channel(id = "ch2", name = "Red Norte Liga", group = "Deportes")
        val tentative = event(
            id = "e_prov",
            sport = "football",
            competition = "Liga Nacional",
            broadcasters = listOf("Red Arena", "Red Norte"),
            confidence = "tentative",
        )
        val nba = event(
            id = "e_nba",
            sport = "nba",
            competition = "NBA",
            broadcasters = emptyList(),
            confidence = "confirmed",
        )

        assertTrue(AgendaListModel.isProvisional(tentative))
        assertFalse(AgendaListModel.isProvisional(nba))
        assertEquals("Fútbol · Liga Nacional", AgendaListModel.formatSportCompetition(tentative))
        assertEquals("Baloncesto · NBA", AgendaListModel.formatSportCompetition(nba))

        // Cuando ya hay canales coincidentes NO duplica "Emisoras:"
        assertEquals(
            "Red Arena Liga · Red Norte Liga",
            AgendaListModel.formatSecondaryMeta(tentative, listOf(c1, c2)),
        )
        assertFalse(AgendaListModel.formatSecondaryMeta(tentative, listOf(c1, c2)).contains("Emisoras:"))

        // Cuando NO hay canales coincidentes sí informa de las emisoras del evento
        assertEquals(
            "Sin canal asignado · Emisoras: Red Arena, Red Norte",
            AgendaListModel.formatSecondaryMeta(tentative, emptyList()),
        )
        assertEquals(
            "Red Arena Liga",
            AgendaListModel.formatSecondaryMeta(nba, listOf(c1)),
        )

        assertFalse(AgendaListModel.hasAlternativeChannels(emptyList()))
        assertFalse(AgendaListModel.hasAlternativeChannels(listOf(c1)))
        assertTrue(AgendaListModel.hasAlternativeChannels(listOf(c1, c2)))
    }

    @Test
    fun channelPickerStateMachineOpensForMultipleMatchesRestoresFocusOnDismissAndReconciles() {
        val c1 = Channel(id = "ch1", name = "Red Arena 1", group = "Deportes")
        val c2 = Channel(id = "ch2", name = "Red Arena 2", group = "Deportes")
        val evMulti = event(id = "ev_multi", startsAt = "2026-12-26T16:00:00Z")
        val evSingle = event(id = "ev_single", startsAt = "2026-12-26T20:00:00Z")

        // No se abre con 0 o 1 canal
        assertFalse(AgendaChannelPickerStateMachine.open("ev_single", emptyList()).isOpen)
        assertFalse(AgendaChannelPickerStateMachine.open("ev_single", listOf(c1)).isOpen)

        // Se abre con >1 canal y no divide filas extra en LazyColumn
        val groups = MadridServiceDay.groupEvents(
            listOf(evMulti, evSingle),
            now = Instant.parse("2026-12-26T12:00:00Z"),
        )
        val rows = AgendaListModel.buildRows(groups) { ev ->
            if (ev.id == "ev_multi") listOf(c1, c2) else listOf(c1)
        }
        assertEquals(2, rows.filterIsInstance<AgendaListRow.EventRow>().size)

        val opened = AgendaChannelPickerStateMachine.open("ev_multi", listOf(c1, c2))
        assertTrue(opened.isOpen)
        assertEquals("ev_multi", opened.eventId)
        assertNull(opened.restoreFocusEventId)

        // Cerrar / Atrás registra el evento original para restaurar foco
        val dismissed = AgendaChannelPickerStateMachine.dismiss(opened)
        assertFalse(dismissed.isOpen)
        assertNull(dismissed.eventId)
        assertEquals("ev_multi", dismissed.restoreFocusEventId)

        val consumed = AgendaChannelPickerStateMachine.consumeFocusRestore(dismissed)
        assertNull(consumed.restoreFocusEventId)

        // Seleccionar un canal cierra sin pedir restauración inmediata (abre el reproductor)
        val selected = AgendaChannelPickerStateMachine.onChannelSelected()
        assertFalse(selected.isOpen)
        assertNull(selected.restoreFocusEventId)

        // Reconciliación cierra el diálogo si el evento desaparece o pierde alternativas
        assertEquals(opened, AgendaChannelPickerStateMachine.reconcile(opened, rows))
        val singleChannelRows = AgendaListModel.buildRows(groups) { listOf(c1) }
        val reconciled = AgendaChannelPickerStateMachine.reconcile(opened, singleChannelRows)
        assertFalse(reconciled.isOpen)

        // Restauración de foco tras volver del reproductor sigue apuntando a la fila correcta
        val plan = AgendaListModel.planFocusScroll(
            rows,
            HomeFocusTarget.AgendaEventChannel("ev_multi", "ch2"),
        )
        assertEquals(AgendaFocusPlan(eventId = "ev_multi", rowIndex = 2, scrollIndex = 0), plan)
    }
}
