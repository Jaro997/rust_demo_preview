import { useUiState } from '../state/store.ts';

/** What a row shows beside its own values, as bits, so a row listens only once. */
const CARD_OPEN = 1, WATCHED = 2, SHOOTS = 4;

/** Marks of a player in the list and in the table: his class names, and if he shoots. */
export function usePlayerMarks(steamId: string, away: boolean): { className: string; shoots: boolean } {
  const marks = useUiState(s => (s.selectedSteamId === steamId ? CARD_OPEN : 0) | (s.targetSteamId === steamId ? WATCHED : 0) | (s.shooting.has(steamId) ? SHOOTS : 0));
  const className = ['player-name', marks & CARD_OPEN && 'selected', marks & WATCHED && 'watched', away && 'away'].filter(Boolean).join(' ');
  return { className, shoots: (marks & SHOOTS) !== 0 };
}
