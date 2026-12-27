// Clans and teams of players, as a demo records them.

import type { Components } from './replay/types.ts';

type Affiliation = Components['affiliation'];

/** Recorded clan id that means "no clan". */
export const NO_CLAN_ID = '0';
/** Some servers send this number (the highest one) in place of the team of every other
 * player. It says nothing about the team. */
const HIDDEN_TEAM_ID = '18446744073709551615';

/** The recorded clan id, or null when the row has no real clan. */
export function realClanId(clanId: string | null | undefined): string | null {
  return clanId && clanId !== NO_CLAN_ID ? clanId : null;
}

export function realTeamId(teamId: string | null | undefined): string | null {
  return teamId && teamId !== '0' && teamId !== HIDDEN_TEAM_ID ? teamId : null;
}

/** True for two players of the same clan or of the same team. */
export function sameGroup(a: Affiliation | undefined, b: Affiliation | undefined): boolean {
  const clanId = realClanId(a?.clanId), teamId = realTeamId(a?.teamId);
  return (clanId !== null && clanId === b?.clanId) || (teamId !== null && teamId === b?.teamId);
}
