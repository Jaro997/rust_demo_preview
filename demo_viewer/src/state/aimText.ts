// The few words at the crosshair or beside the pointer about the highlighted player.

import type { AimState } from './aim.ts';
import { heldItemName, stateWord, type StateWord } from './players.ts';
import { playerName } from './replayUi.ts';
import type { UiState } from './store.ts';

export interface AimText {
  /** Null when the name is already in the picture. */
  readonly name: string | null;
  readonly item: string | null;
  readonly state: StateWord | null;
}

/** Null when there is nothing to say. */
export function aimText(s: UiState, { steamId, named, rested, at }: AimState): AimText | null {
  if (steamId === null || !rested || s.uiHidden || s.settings.infoHidden) return null;
  // The pointer often lies on the followed player, and one knows him.
  if (at !== null && named && steamId === s.targetSteamId) return null;
  const row = s.active.get(steamId);
  if (!row) return null;
  const { heldItem, heldEntity, inventory } = row.components;
  const text: AimText = {
    name: named ? null : playerName(s, steamId),
    item: heldItemName(heldItem?.itemUid ?? heldEntity?.itemUid ?? null, inventory),
    state: stateWord(row, steamId === s.recorderId),
  };
  return text.name === null && text.item === null && text.state === null ? null : text;
}
