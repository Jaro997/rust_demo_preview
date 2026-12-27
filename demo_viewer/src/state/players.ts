// Who is in the demo: names, groups, states, and what each player carries. No DOM, no
// React. Shared by the React UI, the facade, and the node test suite.

import type {
  ActivityEvent,
  Components,
  EntityState,
  InventoryItem,
  InventoryRole,
  PlayerCatalog,
  PlayerObservation,
  Snapshot,
} from '../replay/types.ts';
import { colorClan } from '../clanColors.ts';
import { realClanId, sameGroup } from '../clans.ts';
import { lostParent } from '../replay/pose.ts';
import { POSE } from '../scene/players/motion.ts';
import { isSteamId, stateWord, type StateWord } from '../playerState.ts';
import { clanColorCss, clockLabel, sameValue } from '../utils.ts';
import { matchPlayer, parseSearch } from './search.ts';
import type { UiState } from './store.ts';

export { isSteamId, stateWord, type StateWord };

export { sameGroup } from '../clans.ts';

/** Held-item search order across a player's inventory containers. */
const HELD_SEARCH_ORDER = ['belt', 'main', 'wear'] as const satisfies readonly InventoryRole[];

export type RosterKind = 'player' | 'npc' | 'other';

/** Name shown when a roster row has no recorded name. */
export const UNKNOWN_NAME = 'Unknown';

/** One resolved roster row. `absent` means the identity has no live entity in
 * the current snapshot (or only ever appeared in chat/stats). */
export interface RosterRow {
  steamId: string;
  name: string;
  entity: string | null;
  absent: boolean;
  clanId: string | null;
  kind: RosterKind;
}


/** Identity roster role:
 * - npc: the id is not a Steam ID (an in-game NPC such as a Scientist);
 * - other: a Steam ID observed only in chat/stats, never spawning an entity;
 * - player: a Steam ID that spawned at least one entity in the scene. */
export function identityKind(steamId: string, observations: readonly PlayerObservation[]): RosterKind {
  if (!isSteamId(steamId)) return 'npc';
  return observations.some(observation => observation.entity != null) ? 'player' : 'other';
}

/** Newest known name at or before `tMs` (observations are time-ordered). */
export function latestName(observations: readonly PlayerObservation[], tMs: number): string | null {
  let name: string | null = null;
  for (const observation of observations) { if (observation.tMs > tMs) break; if (observation.name !== null) name = observation.name; }
  return name;
}

/** Name of a player at a time. Before he appears, the first name of the recording is better
 * than none. */
export function nameAt(observations: readonly PlayerObservation[], tMs: number): string {
  return latestName(observations, tMs) ?? observations.find(row => row.name !== null)?.name ?? UNKNOWN_NAME;
}

/** A snapshot that finds rows by itself. A large world has 100,000 rows, and a walk over
 * all of them several times per second would show as a pause. */
export interface IndexedSnapshot extends Snapshot {
  /** The rows of players. */
  readonly players: Iterable<EntityState>;
  find(entity: string): EntityState | undefined;
}

/** Live player rows keyed by steam id. An entity whose steam id is still pending
 * has no key until the id arrives. A player without a place on the map does not count. */
export function activePlayers(snapshot: Snapshot | IndexedSnapshot): Map<string, EntityState> {
  const active = new Map<string, EntityState>();
  for (const row of 'players' in snapshot ? snapshot.players : snapshot.entities) {
    const steamId = row.components.player?.steamId;
    if (steamId && !lostParent(row, entity => entityById(snapshot, entity) !== null)) active.set(steamId, row);
  }
  return active;
}

/** Rows found by `entityById`. Only the few entities on screen are looked up, and
 * a snapshot arrives several times per second, so it does not index every row. The
 * cache is weak, so a closed replay is not kept alive by it. */
const entityIndex = new WeakMap<Snapshot, Map<string, EntityState | null>>();

export function entityById(snapshot: Snapshot | IndexedSnapshot | null, entityId: string): EntityState | null {
  if (snapshot === null) return null;
  if ('find' in snapshot) return snapshot.find(entityId) ?? null;
  let byId = entityIndex.get(snapshot);
  if (!byId) entityIndex.set(snapshot, byId = new Map());
  let row = byId.get(entityId);
  if (row === undefined) byId.set(entityId, row = snapshot.entities.find(candidate => candidate.entity === entityId) ?? null);
  return row;
}

/** Resolve the roster for one snapshot: catalog identities first, then any live
 * player entity that is not in the catalog. A catalog identity binds to its live
 * entity when the entity's player component carries the same Steam ID; the live
 * entity is the authoritative owner, so a lagging observation never hides it. */
export function rosterRows(
  players: PlayerCatalog | null | undefined,
  kinds: ReadonlyMap<string, RosterKind>,
  snapshot: Snapshot | null,
  active: ReadonlyMap<string, EntityState>,
): RosterRow[] {
  if (!snapshot) return [];
  const rows: RosterRow[] = [];
  const known = new Set<string>();
  for (const player of players?.players ?? []) {
    const row = active.get(player.steamId);
    const name = row?.components.player?.name ?? nameAt(player.observations, snapshot.tMs);
    // A live entity is authoritative: its Steam ID format decides the kind.
    const kind = row
      ? (isSteamId(player.steamId) ? 'player' : 'npc')
      : kinds.get(player.steamId) ?? identityKind(player.steamId, player.observations);
    rows.push({
      steamId: player.steamId,
      name,
      entity: row?.entity ?? null,
      absent: !row,
      clanId: row?.components.affiliation?.clanId ?? null,
      kind,
    });
    known.add(player.steamId);
  }
  for (const row of active.values()) {
    const p = row.components.player;
    if (!p || p.steamId === null) continue;
    if (!known.has(p.steamId)) {
      rows.push({
        steamId: p.steamId,
        name: p.name ?? UNKNOWN_NAME,
        entity: row.entity,
        absent: false,
        clanId: row.components.affiliation?.clanId ?? null,
        kind: isSteamId(p.steamId) ? 'player' : 'npc',
      });
    }
  }
  return rows;
}

/** True for a player who is here, alive, and awake, so it makes sense to watch him. */
export function walkable(entity: EntityState | undefined): boolean {
  const word = stateWord(entity, false);
  return word === null || word === 'downed';
}

/** The parts of the page state that say who is where. */
export type DemoPlayers = Pick<UiState, 'players' | 'kinds' | 'snapshot' | 'active' | 'recorderId' | 'recorderClan' | 'activity' | 'manifest' | 'settings'>;

/** The event log by player, and the observations by player. Each index is made once for
 * one version of its list. */
const eventsByPlayer = new WeakMap<readonly ActivityEvent[], Map<string, ActivityEvent[]>>();
const observationsByPlayer = new WeakMap<PlayerCatalog, Map<string, readonly PlayerObservation[]>>();

/** Deaths, disconnects, and leaves of one player in the whole demo, oldest first. */
function eventsOf(activity: readonly ActivityEvent[], steamId: string): readonly ActivityEvent[] {
  let byPlayer = eventsByPlayer.get(activity);
  if (!byPlayer) {
    eventsByPlayer.set(activity, byPlayer = new Map());
    for (const row of activity) {
      if (row.steamId === null) continue;
      const rows = byPlayer.get(row.steamId);
      if (rows) rows.push(row); else byPlayer.set(row.steamId, [row]);
    }
  }
  return byPlayer.get(steamId) ?? [];
}

/** When the demo showed a player, and with which name, oldest first. */
export function observationsOf(players: PlayerCatalog | null, steamId: string): readonly PlayerObservation[] {
  if (!players) return [];
  let byPlayer = observationsByPlayer.get(players);
  if (!byPlayer) observationsByPlayer.set(players, byPlayer = new Map(players.players.map(player => [player.steamId, player.observations])));
  return byPlayer.get(steamId) ?? [];
}

/** A dead player who is not here any more counts as dead for this time (ms). After it he
 * has long come back somewhere else. */
const DEAD_MS = 60_000;

export interface PlayerState {
  word: StateWord | null;
  /** Time since when he is dead, offline, or out of range (ms), or null when the demo does
   * not tell it. */
  sinceMs: number | null;
  /** The demo has shown him up to now. */
  seen: boolean;
}

/** State of a player at the present time, and since when. */
export function playerState(s: DemoPlayers, steamId: string): PlayerState {
  const nowMs = s.snapshot?.tMs ?? 0, entity = s.active.get(steamId);
  const word = stateWord(entity, steamId === s.recorderId);
  const appeared = observationsOf(s.players, steamId).filter(row => row.entity !== null && row.tMs <= nowMs).at(-1)?.tMs ?? null;
  // What happened before he came the last time says nothing about now.
  const past = eventsOf(s.activity, steamId).filter(row => row.tMs <= nowMs && row.tMs >= (appeared ?? 0));
  if (entity) {
    const kind = word === 'offline' ? 'disconnected' : word === 'dead' && s.manifest?.allDeaths ? 'died' : null;
    return { word, sinceMs: past.filter(row => row.kind === kind).at(-1)?.tMs ?? null, seen: true };
  }
  const last = past.at(-1);
  if (!last) return { word, sinceMs: null, seen: appeared !== null };
  const gone = last.kind === 'disconnected' ? 'offline' : last.kind === 'died' && nowMs - last.tMs < DEAD_MS ? 'dead' : word;
  return { word: gone, sinceMs: last.tMs, seen: true };
}

/** State of a player as text, such as "dead 0:04", or '' for a healthy one. */
export function stateText(s: DemoPlayers, steamId: string): string {
  const { word, sinceMs } = playerState(s, steamId);
  if (word === null || sinceMs === null) return word ?? '';
  return `${word} ${clockLabel((s.snapshot?.tMs ?? 0) - sinceMs, s.settings.seconds)}`;
}

// ---------------- the player list ----------------

/** One row of the player list. It holds plain values only, so the page draws a row again
 * only when one of them changed. */
export interface PlayerRow {
  steamId: string;
  name: string;
  /** Colour of his clan, for CSS. */
  color: string;
  state: StateWord | null;
  /** Short name of the item in his hands. */
  held: string | null;
  isRecorder: boolean;
  /** The search found him by the Steam ID and not by the name. */
  foundById: boolean;
}

/** `own`: clan and team of the recorder. `others`: all other players in one list.
 * `alone`: players without a clan, or without a second one of it here. `away`: everybody
 * who is not here. */
type GroupKind = 'own' | 'clan' | 'others' | 'alone' | 'npcs' | 'away';

export interface PlayerGroup {
  /** The number of another clan, or the kind of the group. */
  key: string;
  kind: GroupKind;
  /** Clan that the user can name, also that of the recorder. */
  clanId: string | null;
  rows: readonly PlayerRow[];
}

const KIND_ORDER: readonly GroupKind[] = ['own', 'clan', 'others', 'alone', 'npcs', 'away'];
/** A clan with fewer players here has no group of its own. */
const MIN_CLAN = 2;

/** Order of names, without a difference between large and small letters. */
export const { compare: compareNames } = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

type Person = Pick<RosterRow, 'steamId' | 'name'>;

/** The recorder first, then by name, then by Steam ID for a stable order. */
const byName = (recorderId: string | null) => (a: Person, b: Person): number =>
  Number(b.steamId === recorderId) - Number(a.steamId === recorderId) || compareNames(a.name, b.name) || (a.steamId < b.steamId ? -1 : 1);

/** Clan and team of the recorder, also while he is away. */
function ownAffiliation(s: DemoPlayers): Components['affiliation'] {
  return (s.recorderId === null ? undefined : s.active.get(s.recorderId)?.components.affiliation) ?? { clanId: s.recorderClan, teamId: null };
}

/** The player list: groups in the order of the page, and players in the order of each
 * group. The keys for the next and the previous player use the same order. */
export function playerGroups(s: DemoPlayers, query = ''): PlayerGroup[] {
  const own = ownAffiliation(s), search = parseSearch(query);
  const members = new Map<string, { kind: GroupKind; clanId: string | null; people: RosterRow[] }>();
  const put = (kind: GroupKind, clanId: string | null, ...people: RosterRow[]): void => {
    const key = kind === 'clan' && clanId !== null ? clanId : kind, group = members.get(key);
    if (group) group.people.push(...people);
    else members.set(key, { kind, clanId, people });
  };
  for (const person of rosterRows(s.players, s.kinds, s.snapshot, s.active)) {
    // Some statistics hold a Steam ID that the demo neither names nor shows.
    if (person.kind === 'other' && person.name === UNKNOWN_NAME) continue;
    const affiliation = s.active.get(person.steamId)?.components.affiliation, clanId = realClanId(affiliation?.clanId);
    if (person.absent) put('away', null, person);
    else if (person.kind === 'npc') put('npcs', null, person);
    else if (person.steamId === s.recorderId || sameGroup(own, affiliation)) put('own', realClanId(own?.clanId), person);
    else if (s.settings.oneList) put('others', null, person);
    else put(clanId === null ? 'alone' : 'clan', clanId, person);
  }
  for (const [key, { kind, people }] of [...members]) {
    if (kind !== 'clan' || people.length >= MIN_CLAN) continue;
    members.delete(key);
    put('alone', null, ...people);
  }
  const place = byName(s.recorderId);
  return [...members]
    .sort(([, a], [, b]) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || b.people.length - a.people.length || Number(a.clanId) - Number(b.clanId))
    .map(([key, { kind, clanId, people }]) => ({
      key, kind, clanId,
      rows: people.sort(place).flatMap(person => {
        const match = matchPlayer(search, person.name, person.steamId);
        return match === null ? [] : [rowOf(s, person, match === 'id')];
      }),
    }))
    .filter(group => group.rows.length > 0);
}

/** Clan that a player had when the demo showed him the last time before now. */
function lastClan(s: DemoPlayers, steamId: string): string | null {
  const nowMs = s.snapshot?.tMs ?? 0;
  return eventsOf(s.activity, steamId).filter(row => row.tMs <= nowMs).at(-1)?.clanId ?? null;
}

/** Clan of a player, also when he is not here any more, or null when he has none. */
export function clanOf(s: DemoPlayers, steamId: string): string | null {
  const entity = s.active.get(steamId);
  return realClanId(entity ? entity.components.affiliation?.clanId : lastClan(s, steamId));
}

/** Colour of the clan of a player for CSS, also when he is not here any more. */
export function playerColor(s: DemoPlayers, steamId: string): string {
  const entity = s.active.get(steamId);
  return clanColorCss(entity ? colorClan(entity.components.affiliation) : lastClan(s, steamId));
}

function rowOf(s: DemoPlayers, { steamId, name }: RosterRow, foundById: boolean): PlayerRow {
  const entity = s.active.get(steamId), isRecorder = steamId === s.recorderId;
  return {
    steamId, name, isRecorder, foundById,
    color: playerColor(s, steamId),
    state: entity ? stateWord(entity, isRecorder) : playerState(s, steamId).word,
    held: entity ? itemInHands(entity.components)?.shortname ?? null : null,
  };
}

/** Take over every group that did not change, so the page draws only what is new. */
function keepSame(before: readonly PlayerGroup[], next: PlayerGroup[]): readonly PlayerGroup[] {
  const groups = next.map(group => {
    const old = before.find(entry => entry.key === group.key);
    return old && sameValue(old, group) ? old : group;
  });
  return groups.length === before.length && groups.every((group, index) => group === before[index]) ? before : groups;
}

/** The player list of the page while it is open. It gives the same object as long as
 * nothing in it changed. */
export class LiveList {
  private inputs: readonly unknown[] = [];
  private shown: readonly PlayerGroup[] = [];
  /** Where the rows stand while the pointer is over them. */
  private places: readonly PlayerGroup[] = [];
  private placesFor = '';

  /** `hold`: the pointer is over the list, so no row moves. Only what it shows is new. */
  read(s: DemoPlayers, query: string, hold: boolean): readonly PlayerGroup[] {
    const inputs = [s.players, s.kinds, s.snapshot, s.recorderId, s.activity, s.settings.oneList, query, hold];
    if (inputs.every((value, index) => value === this.inputs[index]) && this.inputs.length > 0) return this.shown;
    this.inputs = inputs;
    const live = playerGroups(s, query);
    // Another search needs other rows, also under the pointer.
    const placesFor = `${s.settings.oneList} ${query}`;
    if (!hold || placesFor !== this.placesFor) this.places = live;
    this.placesFor = placesFor;
    this.shown = keepSame(this.shown, this.places === live ? live : inPlaces(this.places, live));
    return this.shown;
  }
}

/** The rows of `places` with the present values of `live`. */
function inPlaces(places: readonly PlayerGroup[], live: readonly PlayerGroup[]): PlayerGroup[] {
  const now = new Map(live.flatMap(group => group.rows).map(row => [row.steamId, row]));
  return places.map(group => ({ ...group, rows: group.rows.map(row => now.get(row.steamId) ?? row) }));
}

/** Key of the group that a player belongs to while he is not here: that of his last clan,
 * or of the next one before the demo shows him. */
function awayKey(s: DemoPlayers, steamId: string, groups: readonly PlayerGroup[]): string {
  if (!isSteamId(steamId)) return 'npcs';
  const clanId = realClanId(lastClan(s, steamId) ?? eventsOf(s.activity, steamId)[0]?.clanId);
  if (steamId === s.recorderId || sameGroup(ownAffiliation(s), { clanId, teamId: null })) return 'own';
  if (s.settings.oneList) return 'others';
  return groups.find(group => group.key === clanId)?.key ?? 'alone';
}

/** The next player (`step` 1) or the previous one (-1) of the group of a player, in the
 * order of the player list, or null when nobody else of it can be watched. After the last
 * one comes the first one. */
export function neighbour(s: DemoPlayers, steamId: string, step: 1 | -1, may: (entity: EntityState | undefined) => boolean = walkable): string | null {
  const groups = playerGroups(s), key = s.active.has(steamId) ? null : awayKey(s, steamId, groups);
  const rows = groups.find(group => key === null ? group.rows.some(row => row.steamId === steamId) : group.key === key)?.rows ?? [];
  const others = rows.filter(row => row.steamId !== steamId);
  const place = byName(s.recorderId), him = { steamId, name: nameAt(observationsOf(s.players, steamId), s.snapshot?.tMs ?? 0) };
  // Somebody who is not in the group now stands where his name would be.
  const before = others.length < rows.length ? rows.findIndex(row => row.steamId === steamId) : others.filter(row => place(row, him) < 0).length;
  for (let i = 0; i < others.length; i++) {
    const next = others[(before + (step > 0 ? i : others.length - 1 - i)) % others.length]!;
    if (may(s.active.get(next.steamId))) return next.steamId;
  }
  return null;
}

// ---------------- facts for the card ----------------

/** Times of all deaths of a player in the demo. */
export function deathTimes(activity: readonly ActivityEvent[], steamId: string): number[] {
  return eventsOf(activity, steamId).filter(row => row.kind === 'died').map(row => row.tMs);
}

/** The place of the first of `most` deaths around a time: the last one so far, and the next. */
export function firstShown(times: readonly number[], passed: number, most: number): number {
  return Math.max(0, Math.min(passed - 1, times.length - most));
}

/** Every name of a player in the demo, the oldest first. */
export function usedNames(players: PlayerCatalog | null, steamId: string): string[] {
  return [...new Set(observationsOf(players, steamId).flatMap(row => row.name ?? []))];
}

/** What a player does with his body, or null when the demo does not say. */
export function stance(entity: EntityState): string | null {
  const flags = entity.components.modelState?.flags ?? null;
  if (flags === null) return null;
  const words: readonly [bit: number, word: string][] = [
    [POSE.sleeping, 'Lying'], [POSE.mounted, 'Sitting'], [POSE.crawling, 'Crawling'], [POSE.onLadder, 'On a ladder'],
    [POSE.parachute, 'With a parachute'], [POSE.ducked, 'Crouching'], [POSE.sprinting, 'Running'],
  ];
  return words.find(([bit]) => flags & bit)?.[1] ?? 'Standing';
}

/** Speed over the ground in metres per second, or null when the demo does not tell it. */
export function groundSpeed(snapshot: Snapshot, entity: string): number | null {
  const move = snapshot.endpoints.find(row => row.entity === entity);
  return move ? move.pace?.[0] ?? null : 0;
}

/** The item with this ID, wherever the player carries it. */
function findItem(uid: string | null, inventory: Components['inventory'] | undefined): InventoryItem | null {
  if (uid === null || !inventory) return null;
  for (const name of HELD_SEARCH_ORDER) {
    const item = inventory[name]?.items.find(candidate => candidate.uid === uid);
    if (item) return item;
  }
  return null;
}

/** ID of what a player has in the hands, or null for empty hands. */
export function heldUid({ heldItem, heldEntity }: Components): string | null { return heldItem?.itemUid ?? heldEntity?.itemUid ?? null; }

/** The item in the hands of a player, or null when they are empty or the demo does not say. */
export function itemInHands(components: Components): InventoryItem | null { return findItem(heldUid(components), components.inventory); }

/** Name of the item in the player's hands, or null when the demo does not say. */
export function heldItemName(held: string | null, inventory: Components['inventory'] | undefined): string | null {
  const item = findItem(held, inventory);
  return item?.displayName ?? item?.shortname ?? null;
}

/** What a player has in the hands, or null when the demo does not say. */
export function holding(components: Components): string | null {
  const uid = heldUid(components);
  return uid === null && components.heldItem ? 'Nothing' : heldItemName(uid, components.inventory);
}

/** Health as the game shows it: whole points, and the maximum when it is known. */
export function healthText(health: number | null, maxHealth: number | null): string | null {
  if (health === null) return null;
  const value = String(Math.ceil(health));
  return maxHealth !== null && maxHealth > 0 ? `${value} / ${Math.round(maxHealth)}` : value;
}
