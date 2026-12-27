// One colour for each clan, for names, lists, the timeline, and simple player models.
// A clan keeps the colour that it got until another demo opens.

import { realClanId, realTeamId, sameGroup } from './clans.ts';
import type { Components, EntityState } from './replay/types.ts';

/** Colour of the clan or team of the recorder. Nobody else gets it. */
export const OWN_COLOR = 0x8db600;

/** Colours of the other clans, out of the 22 colours of maximum contrast of Kenneth L.
 * Kelly (Color Eng. 3, 26, 1965). The missing ones are too dark for a panel, look like a
 * selection, or are too near to the own colour. */
export const CLAN_PALETTE = [
  0xe25822, 0x00d2c4, 0xb3446c, 0x0067a5, 0xe68fac, 0x008856,
  0x875692, 0xa1caf1, 0xc2b280, 0xf99379, 0xf38400, 0xf3c300,
] as const;

/** Stands for the group of the recorder when it is a team without a clan. */
const OWN_TEAM = 'team';

let recorderId: string | null = null;
/** Last known clan and team of the recorder. */
let own: { clanId: string | null; teamId: string | null } = { clanId: null, teamId: null };
/** Place in the palette of each clan that has a colour. */
const places = new Map<string, number>();
/** Places that a clan holds. It starts again when every colour is in use. */
const taken = new Set<number>();

/** Another demo opens. */
export function forgetClans(): void {
  recorderId = null;
  own = { clanId: null, teamId: null };
  places.clear();
  taken.clear();
}

export function setClanRecorder(steamId: string | null): void { recorderId = steamId; }

/** Give a colour to each new clan of these rows, in the order of the clan numbers. Call
 * it before anything draws the rows. */
export function meetClans(rows: Iterable<EntityState>): void {
  const found: string[] = [];
  for (const { components: { player, affiliation } } of rows) {
    if (!player || !affiliation) continue;
    const clanId = realClanId(affiliation.clanId);
    if (player.steamId !== null && player.steamId === recorderId) own = { clanId: clanId ?? own.clanId, teamId: realTeamId(affiliation.teamId) ?? own.teamId };
    else if (clanId !== null && clanId !== own.clanId && !places.has(clanId)) found.push(clanId);
  }
  for (const clanId of found.sort((a, b) => Number(a) - Number(b))) clanColor(clanId);
}

/** Clan whose colour a player has. A team mate of the recorder has that of the recorder. */
export function colorClan(affiliation: Components['affiliation'] | undefined): string | null {
  if (!affiliation) return null;
  return sameGroup(own, affiliation) ? own.clanId ?? OWN_TEAM : realClanId(affiliation.clanId);
}

/** Place in the palette where a clan looks first, so that it mostly has the same colour in
 * every demo. */
export function clanColorIndex(clanId: string): number {
  let hash = 0;
  for (let i = 0; i < clanId.length; i++) hash = (hash * 31 + clanId.charCodeAt(i)) >>> 0;
  return hash % CLAN_PALETTE.length;
}

/** Colour of a real clan. A clan that has none yet takes the next free one. */
export function clanColor(clanId: string): number {
  if (clanId === (own.clanId ?? OWN_TEAM)) return OWN_COLOR;
  let place = places.get(clanId);
  if (place === undefined) {
    if (taken.size === CLAN_PALETTE.length) taken.clear();
    place = clanColorIndex(clanId);
    while (taken.has(place)) place = (place + 1) % CLAN_PALETTE.length;
    taken.add(place);
    places.set(clanId, place);
  }
  return CLAN_PALETTE[place]!;
}
