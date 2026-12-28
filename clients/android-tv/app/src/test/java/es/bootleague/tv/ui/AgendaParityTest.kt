package es.bootleague.tv.ui

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import es.bootleague.tv.AppViewModel
import es.bootleague.tv.HomeFocusTarget
import es.bootleague.tv.HomeTab
import es.bootleague.tv.domain.AgendaEvent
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
        competition: String = "LaLiga",
        title: String = "Partido $id",
        startsAt: String = "2026-12-26T20:00:00Z",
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
    fun sportFilterOrdersCanonicalSportsFiltersEventsAndPreservesSelectionAcrossTabs() {
        val events = listOf(
            event("e1", sport = "tennis", competition = "ATP"),
            event("e2", sport = "football", competition = "LaLiga"),
            event("e3", sport = "nba", competition = "NBA"),
            event("e4", sport = "f1", competition = "F1"),
        )

        assertEquals(
            listOf("all", "football", "f1", "nba", "tennis"),
            AgendaListModel.availableSports(events),
        )
        assertEquals("Todos", AgendaListModel.sportLabel("all"))
        assertEquals("Fútbol", AgendaListModel.sportLabel("football"))
        assertEquals("Fórmula 1", AgendaListModel.sportLabel("f1"))
        assertEquals("NBA", AgendaListModel.sportLabel("nba"))
        assertEquals("Tenis", AgendaListModel.sportLabel("tennis"))

        assertEquals(
            listOf("e3"),
            AgendaListModel.filterBySport(events, "nba").map { it.id },
        )
        assertEquals(
            events.map { it.id },
            AgendaListModel.filterBySport(events, AgendaListModel.ALL_SPORTS).map { it.id },
        )
        assertEquals("nba", AgendaListModel.resolveSelectedSport(events, "nba"))
        assertEquals(AgendaListModel.ALL_SPORTS, AgendaListModel.resolveSelectedSport(events, "motogp"))

        val vm = AppViewModel(app)
        vm.setCatalogForTesting(Catalog(version = 1, events = events))
        vm.selectHomeTab(HomeTab.Agenda)
        vm.selectAgendaSport("nba")
        assertEquals("nba", vm.home.value.selectedAgendaSport)

        // Salir a Canales y volver a Agenda conserva el deporte seleccionado
        vm.selectHomeTab(HomeTab.Channels)
        assertEquals("nba", vm.home.value.selectedAgendaSport)
        vm.selectHomeTab(HomeTab.Agenda)
        assertEquals("nba", vm.home.value.selectedAgendaSport)
    }

    @Test
    fun enrichedRowFormatsSportCompetitionBroadcastersProvisionalAndAlternatives() {
        val c1 = Channel(id = "ch1", name = "DAZN LaLiga", group = "Deportes")
        val c2 = Channel(id = "ch2", name = "M+ LaLiga", group = "Deportes")
        val tentative = event(
            id = "e_prov",
            sport = "football",
            competition = "LaLiga",
            broadcasters = listOf("DAZN", "Movistar"),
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
        assertEquals("Fútbol · LaLiga", AgendaListModel.formatSportCompetition(tentative))
        assertEquals("NBA", AgendaListModel.formatSportCompetition(nba))

        assertEquals(
            "DAZN LaLiga · M+ LaLiga · Emisoras: DAZN, Movistar",
            AgendaListModel.formatSecondaryMeta(tentative, listOf(c1, c2)),
        )
        assertEquals(
            "Sin canal asignado · Emisoras: DAZN, Movistar",
            AgendaListModel.formatSecondaryMeta(tentative, emptyList()),
        )
        assertEquals(
            "DAZN LaLiga",
            AgendaListModel.formatSecondaryMeta(nba, listOf(c1)),
        )

        assertFalse(AgendaListModel.hasAlternativeChannels(emptyList()))
        assertFalse(AgendaListModel.hasAlternativeChannels(listOf(c1)))
        assertTrue(AgendaListModel.hasAlternativeChannels(listOf(c1, c2)))
    }

    @Test
    fun channelPickerStateMachineOpensForMultipleMatchesRestoresFocusOnDismissAndReconciles() {
        val c1 = Channel(id = "ch1", name = "DAZN 1", group = "Deportes")
        val c2 = Channel(id = "ch2", name = "DAZN 2", group = "Deportes")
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
