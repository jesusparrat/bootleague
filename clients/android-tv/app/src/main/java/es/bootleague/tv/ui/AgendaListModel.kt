package es.bootleague.tv.ui

import es.bootleague.tv.HomeFocusTarget
import es.bootleague.tv.domain.AgendaEvent
import es.bootleague.tv.domain.Channel
import es.bootleague.tv.domain.ServiceDayGroup
import es.bootleague.tv.domain.ServiceDayItem

enum class AgendaTimeSlot(val label: String) {
    Tarde("Tarde"),
    Noche("Noche"),
    Madrugada("Madrugada"),
}

sealed interface AgendaListRow {
    val key: String

    data class DayHeader(
        val serviceDay: String,
        val label: String,
    ) : AgendaListRow {
        override val key: String = "header_$serviceDay"
    }

    data class SlotHeader(
        val serviceDay: String,
        val slot: AgendaTimeSlot,
    ) : AgendaListRow {
        override val key: String = "slot_${serviceDay}_${slot.name}"
    }

    data class EventRow(
        val serviceDay: String,
        val item: ServiceDayItem,
        val matches: List<Channel>,
    ) : AgendaListRow {
        override val key: String = "event_${item.event.id}"
        val primaryChannel: Channel? get() = matches.firstOrNull()
    }
}

data class AgendaFocusPlan(
    val eventId: String,
    val rowIndex: Int,
    val scrollIndex: Int,
)

object AgendaListModel {
    fun slotFor(item: ServiceDayItem): AgendaTimeSlot? {
        if (!item.event.timeKnown || item.info.sortMinutes < 0) return null
        if (item.info.isMadrugada) return AgendaTimeSlot.Madrugada
        val hour = (item.info.sortMinutes / 60) + 8
        return if (hour >= 20) AgendaTimeSlot.Noche else AgendaTimeSlot.Tarde
    }

    fun buildRows(
        groups: List<ServiceDayGroup>,
        matchedChannels: (AgendaEvent) -> List<Channel>,
    ): List<AgendaListRow> {
        if (groups.isEmpty()) return emptyList()
        val rows = mutableListOf<AgendaListRow>()
        for (group in groups) {
            rows.add(AgendaListRow.DayHeader(serviceDay = group.serviceDay, label = group.label))
            var lastSlot: AgendaTimeSlot? = null
            for (item in group.items) {
                val slot = slotFor(item)
                if (slot != null && slot != lastSlot) {
                    rows.add(AgendaListRow.SlotHeader(serviceDay = group.serviceDay, slot = slot))
                    lastSlot = slot
                }
                rows.add(
                    AgendaListRow.EventRow(
                        serviceDay = group.serviceDay,
                        item = item,
                        matches = matchedChannels(item.event),
                    ),
                )
            }
        }
        return rows
    }

    /**
     * Mapea el objetivo de foco restaurado al identificador de evento accionable (con canal asignado).
     * No modifica HomeFocusTarget en AppViewModel: AgendaEventChannel(eventId, channelId)
     * se restaura sobre la fila del mismo eventId si tiene canal asignado.
     */
    fun resolveTargetEventId(
        rows: List<AgendaListRow>,
        lastFocusTarget: HomeFocusTarget?,
    ): String? {
        val actionableRows = rows
            .filterIsInstance<AgendaListRow.EventRow>()
            .filter { it.primaryChannel != null }
        if (actionableRows.isEmpty()) return null
        val requestedEventId = when (lastFocusTarget) {
            is HomeFocusTarget.AgendaEventChannel -> lastFocusTarget.eventId
            else -> null
        }
        if (requestedEventId != null && actionableRows.any { it.item.event.id == requestedEventId }) {
            return requestedEventId
        }
        return actionableRows.first().item.event.id
    }

    /**
     * Calcula el índice real en el LazyColumn (incluyendo cabeceras de día y franjas horarias).
     * Cuando el evento objetivo es el primero de su día y es el primer día de la lista,
     * devuelve el índice de la cabecera del día en [AgendaFocusPlan.scrollIndex] para no
     * empujar "Hoy" fuera de pantalla.
     */
    fun planFocusScroll(
        rows: List<AgendaListRow>,
        lastFocusTarget: HomeFocusTarget?,
    ): AgendaFocusPlan? {
        val targetEventId = resolveTargetEventId(rows, lastFocusTarget) ?: return null
        val rowIndex = rows.indexOfFirst {
            it is AgendaListRow.EventRow && it.item.event.id == targetEventId
        }
        if (rowIndex < 0) return null

        val hasPriorEvent = (0 until rowIndex).any { rows[it] is AgendaListRow.EventRow }
        val scrollIndex = if (!hasPriorEvent) {
            (rowIndex - 1 downTo 0)
                .firstOrNull { rows[it] is AgendaListRow.DayHeader }
                ?: rowIndex
        } else {
            rowIndex
        }
        return AgendaFocusPlan(
            eventId = targetEventId,
            rowIndex = rowIndex,
            scrollIndex = scrollIndex,
        )
    }

    /**
     * Decide si Agenda debe pedir foco ahora.
     * - Al volver del reproductor ([HomeFocusTarget.AgendaEventChannel]), restaura una sola vez
     *   por cada objetivo distinto.
     * - En cualquier otro caso (entrada inicial con null o llegando desde Canales con
     *   [HomeFocusTarget.ChannelCard]), enfoca el primer evento accionable una sola vez al entrar.
     */
    fun shouldRestoreFocus(
        lastFocusTarget: HomeFocusTarget?,
        restoredTarget: HomeFocusTarget?,
        didInitialFocus: Boolean,
    ): Boolean {
        return when (lastFocusTarget) {
            is HomeFocusTarget.AgendaEventChannel -> restoredTarget != lastFocusTarget
            else -> !didInitialFocus
        }
    }
}
