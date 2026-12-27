import type * as React from 'react';
import { useUiState, type PlayerMenuState } from '../state/store.ts';
import { useUi } from '../state/uiContext.ts';
import { playerName } from '../state/replayUi.ts';
import { isSteamId } from '../state/players.ts';
import { stateNote, WAITING } from '../state/watched.ts';
import { openLink } from '../state/host.ts';
import { commandEntry, Menu, type MenuEntry } from './Menu.tsx';

export function steamProfile(steamId: string): string {
  return `https://steamcommunity.com/profiles/${encodeURIComponent(steamId)}`;
}

/** What one can do with a player. */
export function PlayerMenu({ menu }: { menu: PlayerMenuState }): React.JSX.Element {
  const ui = useUi();
  const { steamId } = menu;
  const name = useUiState(s => playerName(s, steamId));
  const note = useUiState(s => stateNote(s, steamId));
  const absent = !useUiState(s => s.active.has(steamId));
  const mode = useUiState(s => s.targetSteamId === steamId ? s.mode : 'free');
  // The hand takes the player of the open menu.
  const view = (to: 'follow' | 'eyes' | 'free') => (): void => ui.hand({ type: 'view', view: to, by: 'click' });
  const entries: MenuEntry[] = [
    ...mode === 'follow' ? [{ label: 'Stop following', run: view('free') }] : commandEntry(ui, 'follow', { disabled: absent, run: view('follow') }),
    ...mode === 'eyes' ? [{ label: 'Leave player view', run: view('free') }] : commandEntry(ui, 'eyes', { disabled: absent, run: view('eyes') }),
    { label: 'Go to player', disabled: absent, run: () => ui.jump({ steamId, mode: 'near' }) },
    { label: 'Show gear', group: true, opens: true, run: () => ui.select(steamId) },
  ];
  if (isSteamId(steamId)) {
    entries.push(
      { label: 'Copy Steam ID', group: true, run: () => ui.copy('Steam ID', steamId) },
      { label: 'Open Steam profile', opens: true, run: () => openLink(steamProfile(steamId)) },
    );
  }
  return <Menu title={name} note={note === WAITING ? 'out of range' : note} x={menu.x} y={menu.y} entries={entries} onClose={keep => ui.closeMenu(keep)} />;
}
