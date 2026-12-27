// Which panels are open, and what they remember while the page is open.

import { leafStore } from './leafStore.ts';
import type { TableSort } from './playerTable.ts';
import { getSnapshot, update } from './store.ts';

export type Panel = 'players' | 'events' | 'settings' | 'find';
export type EventsTab = 'deaths' | 'chat' | 'marks';
export type SettingsTab = 'quick' | 'view' | 'graphics' | 'sound' | 'controls' | 'demo';

export interface PanelsState {
  players: boolean;
  events: boolean;
  settings: boolean;
  /** The sheet of F1 with all keys and the search for everything. */
  find: boolean;
  /** The card was opened with a locked mouse. It only informs and is no panel then. */
  cardInforms: boolean;
  /** What Tab opens again beside the player list. */
  again: { readonly card: string | null; readonly events: boolean };
  eventsTab: EventsTab;
  settingsTab: SettingsTab;
  playersQuery: string;
  eventsQuery: string;
  /** What the events leave out: everybody but the clan of the recorder, everybody but the
   * player of the card, and who left without dying. */
  eventsFilter: { readonly clan: boolean; readonly player: boolean; readonly leaves: boolean };
  settingsQuery: string;
  /** Groups of the player list that are open. */
  openGroups: ReadonlySet<string>;
  /** The player panel shows the wide table in place of the list, where it has room. */
  table: boolean;
  tableSort: TableSort;
  /** Clan whose title in the player list is a field for a new name. */
  namingClan: string | null;
  /** The card shows everything that the demo knows about the player. */
  cardMore: boolean;
  /** The settings show only what differs from the standard. */
  settingsChanged: boolean;
  /** Scroll place of each panel and tab, in pixels. */
  scroll: Readonly<Record<string, number>>;
}

const CLOSED = { players: false, events: false, settings: false, find: false, cardInforms: false } as const;

export const panels = leafStore<PanelsState>({
  ...CLOSED,
  again: { card: null, events: false },
  eventsTab: 'deaths',
  settingsTab: 'quick',
  playersQuery: '',
  eventsQuery: '',
  eventsFilter: { clan: false, player: false, leaves: false },
  settingsQuery: '',
  openGroups: new Set(['own']),
  table: false,
  tableSort: { column: 'clan', down: false },
  namingClan: null,
  cardMore: false,
  settingsChanged: false,
  scroll: {},
});

/** The gear card stands on the page as a panel with live buttons. */
export function cardOpen(): boolean { return getSnapshot().selectedSteamId !== null && !panels.get().cardInforms; }

/** At least one panel takes clicks. */
export function anyPanelOpen(): boolean {
  const { players, events, settings, find } = panels.get();
  return players || events || settings || find || cardOpen();
}

/** Events and Settings share one place, so one closes the other. */
export function openPanel(panel: Panel): void {
  panels.set({ [panel]: true, ...(panel === 'events' && { settings: false }), ...(panel === 'settings' && { events: false }) });
}

export function closePanel(panel: Panel): void { panels.set({ [panel]: false }); }

/** Close everything and keep in mind what Tab opens again. The settings do not count. */
export function closePanels(): void {
  if (!anyPanelOpen()) return;
  const { selectedSteamId } = getSnapshot();
  panels.set({ ...CLOSED, again: { card: selectedSteamId, events: panels.get().events } });
  if (selectedSteamId !== null) update(s => { s.selectedSteamId = null; s.tip = null; });
}

/** A new demo starts without panels and without old searches. */
export function resetPanels(): void {
  panels.set({
    ...CLOSED, again: { card: null, events: false }, playersQuery: '', eventsQuery: '',
    eventsFilter: { clan: false, player: false, leaves: false }, settingsQuery: '', settingsChanged: false, namingClan: null,
  });
}
