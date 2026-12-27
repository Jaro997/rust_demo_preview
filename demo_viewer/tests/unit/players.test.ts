import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  UNKNOWN_NAME, activePlayers, entityById, healthText, heldItemName,
  deathTimes, groundSpeed, holding, identityKind, isSteamId, latestName, rosterRows, stance, usedNames,
} from '../../src/state/players.ts';
import type { ActivityEvent, Components, EntityState, PlayerCatalog, PlayerObservation, Snapshot } from '../../src/replay/types.ts';
import { SnapshotStage } from '../../src/state/snapshotStage.ts';
import { fixture } from './conformance.ts';

function playerRow(entity: string, steamId: string | null, name: string | null, extras: Partial<Components> = {}): EntityState {
  return { entity, components: { network: { prefabId: null, group: null }, player: { steamId, name }, ...extras } };
}
function snapshotOf(entities: EntityState[]): Snapshot {
  return { tMs: 1000, afterSeq: 0, entities, chat: [], endpoints: [], activity: [], signals: [] };
}
const observation = (entity: string | null, name: string | null): PlayerObservation => ({ tMs: 0, seq: 1, entity, name });

test('latestName resolves names at a point in time and stays null for none', () => {
  const observations = fixture.players.players[0].observations;
  assert.equal(latestName(observations, 0), 'Example Ω');
  assert.equal(latestName(observations, 999), 'Example Ω');
  assert.equal(latestName(observations, 1000), 'Example β');
  assert.equal(latestName(observations, 31000), 'Example β');
  assert.equal(latestName([], 0), null);
});

test('the stage knows the time of day without a walk over the world, and forgets it with the demo', () => {
  const sky = (dayMs: number): EntityState => ({ entity: '9:0', components: { network: { prefabId: 1, group: null }, environment: { dayMs } } });
  const stage = new SnapshotStage(), advance = { tMs: 2000, afterSeq: 1, removed: [], chat: [], endpoints: [], activity: [], signals: [] };
  stage.applyFull(snapshotOf([playerRow('2:0', B, 'Live'), sky(5000)]));
  assert.deepEqual(stage.moment, { players: 1, entities: 2, dayMs: 5000 });
  stage.applyDelta({ ...advance, changed: [sky(7000)] });
  stage.applyDelta({ ...advance, changed: [playerRow('2:0', B, 'Live')] });
  assert.equal(stage.moment.dayMs, 7000);
  stage.applyFull(snapshotOf([]));
  assert.equal(stage.moment.dayMs, null, 'an older file does not have it');
});

test('identityKind separates players, NPCs, and chat-only identities', () => {
  assert.equal(isSteamId('76561190000000001'), true);
  assert.equal(isSteamId('76561191111111111'), true);
  for (const id of ['5680', '5905', '', '7656119', '86561190000000001']) assert.equal(isSteamId(id), false);
  const observations = (entities: (string | null)[]): Parameters<typeof identityKind>[1] =>
    entities.map((entity, i) => ({ tMs: i, seq: i + 1, entity, name: i === 0 ? 'name' : null }));
  assert.equal(identityKind('76561190000000001', observations(['1001:0'])), 'player');
  assert.equal(identityKind('76561190000000001', observations([null, '1001:0'])), 'player');
  assert.equal(identityKind('76561190000000001', observations([null])), 'other');
  assert.equal(identityKind('76561190000000001', observations([null, null])), 'other');
  assert.equal(identityKind('5680', observations(['1002:0'])), 'npc');
  assert.equal(identityKind('3680', observations([null])), 'npc');
  assert.equal(identityKind('7656119', observations(['1002:0'])), 'npc');
});

const A = '76561190000000001';
const B = '76561190000000002';
const C = '76561190000000003';

test('activePlayers keys only rows that carry a known player steam id', () => {
  const plain: EntityState = { entity: '9:0', components: { network: { prefabId: 1, group: null } } };
  const active = activePlayers(snapshotOf([playerRow('2:0', B, 'Live'), playerRow('3:0', null, 'Pending'), plain]));
  assert.deepEqual([...active.keys()], [B]);
  assert.equal(active.get(B)!.entity, '2:0');
});

test('entityById finds a row in one snapshot and returns null for a miss or no snapshot', () => {
  const snapshot = snapshotOf([playerRow('1:0', A, 'Alice')]);
  assert.equal(entityById(snapshot, '1:0')?.entity, '1:0');
  assert.equal(entityById(snapshot, 'missing'), null);
  assert.equal(entityById(null, '1:0'), null);
});

test('the snapshot for the page follows the deltas and finds the same players as a plain one', () => {
  const stage = new SnapshotStage(), plain: EntityState = { entity: '9:0', components: { network: { prefabId: 1, group: null } } };
  const rider = playerRow('4:0', C, 'Rider', { parent: { entity: '9:0', networkId: '9', bone: null } });
  stage.applyFull(snapshotOf([plain, playerRow('1:0', A, 'Alice'), playerRow('2:0', B, 'Bob'), rider]));
  const seen = (): [string[], string[]] => {
    const page = stage.pageSnapshot(stage.snapshot!);
    assert.equal(entityById(page, 'missing'), null);
    for (const row of page.entities) assert.equal(entityById(page, row.entity), row);
    const list = { ...snapshotOf(page.entities) };
    assert.deepEqual([...activePlayers(page)], [...activePlayers(list)]);
    return [page.entities.map(row => row.entity), [...activePlayers(page).keys()]];
  };
  assert.deepEqual(seen(), [['9:0', '1:0', '2:0', '4:0'], [A, B, C]]);
  const rest = { chat: [], endpoints: [], activity: [], signals: [] };
  stage.applyDelta({ tMs: 2000, afterSeq: 1, changed: [playerRow('1:0', A, 'Alicia')], removed: ['2:0', '9:0'], ...rest });
  assert.deepEqual(seen(), [['1:0', '4:0'], [A]]);
  assert.equal(entityById(stage.pageSnapshot(stage.snapshot!), '1:0')?.components.player?.name, 'Alicia');
});

test('a pending player joins the roster only after its steam id arrives', () => {
  const players: PlayerCatalog = { players: [{ steamId: A, observations: [observation('1:0', 'Alice')] }] };
  const pendingSnapshot = snapshotOf([playerRow('1:0', null, 'Alice')]);
  const pendingActive = activePlayers(pendingSnapshot);
  assert.equal(pendingActive.size, 0);
  const before = rosterRows(players, new Map(), pendingSnapshot, pendingActive);
  assert.deepEqual(before.map(row => [row.steamId, row.entity, row.absent]), [[A, null, true]]);

  const boundSnapshot = snapshotOf([playerRow('1:0', A, 'Alice')]);
  const boundActive = activePlayers(boundSnapshot);
  const after = rosterRows(players, new Map(), boundSnapshot, boundActive);
  assert.deepEqual(after.map(row => [row.steamId, row.entity, row.absent]), [[A, '1:0', false]]);
  assert.ok(!after.some(row => row.steamId === '0'));
  assert.ok(!before.some(row => row.steamId === '0'));
});

test('rosterRows merges catalog identities with live entities', () => {
  const players: PlayerCatalog = { players: [
    { steamId: A, observations: [observation(null, 'Chatter')] },
    { steamId: B, observations: [observation('2:0', 'Earlier')] },
  ] };
  const active = activePlayers(snapshotOf([
    playerRow('2:0', B, 'Live', { affiliation: { clanId: '42', teamId: null }, combat: { state: 0, health: 40, maxHealth: 100, maxHealthOverride: null } }),
    playerRow('3:0', '5680', null),
    playerRow('4:0', C, 'Solo'),
  ]));
  const rows = rosterRows(players, new Map(), snapshotOf([...active.values()]), active);
  const byId = new Map(rows.map(row => [row.steamId, row]));

  assert.equal(rows.length, 4);
  assert.deepEqual(byId.get(A), { steamId: A, name: 'Chatter', entity: null, absent: true, clanId: null, kind: 'other' });
  assert.deepEqual(byId.get(B), { steamId: B, name: 'Live', entity: '2:0', absent: false, clanId: '42', kind: 'player' });
  assert.equal(byId.get('5680')!.name, UNKNOWN_NAME);
  assert.equal(byId.get('5680')!.kind, 'npc');
  assert.equal(byId.get(C)!.kind, 'player');
  assert.equal(byId.get(C)!.absent, false);

  assert.equal(rosterRows(null, new Map(), null, active).length, 0, 'no snapshot yields no rows');
});

test('a live entity decides the roster kind even when the catalog has no entity', () => {
  const players: PlayerCatalog = { players: [
    { steamId: A, observations: [observation(null, 'Chat only')] },
    { steamId: '5680', observations: [observation(null, null)] },
  ] };
  const active = activePlayers(snapshotOf([playerRow('1:0', A, 'Live'), playerRow('2:0', '5680', 'Scientist')]));
  const rows = rosterRows(players, new Map<string, 'other' | 'npc'>([[A, 'other'], ['5680', 'npc']]), snapshotOf([...active.values()]), active);
  const byId = new Map(rows.map(row => [row.steamId, row]));
  assert.equal(byId.get(A)!.kind, 'player');
  assert.equal(byId.get('5680')!.kind, 'npc');
});

test('the player card names the held item and shows whole health points', () => {
  const inventory: Components['inventory'] = { main: null, wear: null, belt: { uid: '9', slots: 1, items: [
    { uid: '10', itemId: 7, slot: 0, amount: 1, skinId: null, shortname: 'ammo.rifle', displayName: '5.56 Rifle Ammo' },
    { uid: '11', itemId: 8, slot: 1, amount: 1, skinId: null, shortname: null, displayName: null },
  ] } };
  assert.equal(heldItemName('10', inventory), '5.56 Rifle Ammo');
  for (const held of [null, '11', '99']) assert.equal(heldItemName(held, inventory), null);
  assert.equal(heldItemName('10', undefined), null);

  assert.equal(healthText(null, null), null);
  assert.equal(healthText(49.3, 100), '50 / 100');
  assert.equal(healthText(50, 0), '50');
});

test('the card says what the hands hold, and nothing when nobody knows it', () => {
  const network = { prefabId: null, group: null };
  const inventory: Components['inventory'] = { main: null, wear: null, belt: { uid: '9', slots: 1, items: [{ uid: '10', itemId: 7, slot: 0, amount: 1, skinId: null, shortname: 'rifle.ak', displayName: 'Assault Rifle' }] } };
  assert.equal(holding({ network, inventory, heldItem: { itemUid: '10' } }), 'Assault Rifle');
  assert.equal(holding({ network, inventory, heldItem: { itemUid: null } }), 'Nothing');
  assert.equal(holding({ network, inventory, heldItem: { itemUid: '99' } }), null, 'an item that the demo does not list');
  assert.equal(holding({ network }), null);
});

test('posture, speed, names, and deaths of the card', () => {
  const posed = (flags: number | null): EntityState => playerRow('1:0', A, 'Alice', { modelState: { waterLevel: null, lookDir: null, flags, poseType: null, velocity: null, ladderType: null } });
  assert.deepEqual([4, 20, 5, 4100, 12, 516, 32, null].map(flags => stance(posed(flags))), ['Standing', 'Running', 'Crouching', 'Crawling', 'Lying', 'Sitting', 'On a ladder', null]);
  const transform = { position: null, rotation: null, space: 'world', positionSource: null, rotationSource: null, segment: 0, discontinuity: false } as const;
  const move = { entity: '1:0', fromMs: 0, toMs: 100, from: transform, to: transform };
  assert.equal(groundSpeed({ ...snapshotOf([]), endpoints: [{ ...move, pace: [5.5, 5.4] }] }, '1:0'), 5.5);
  assert.equal(groundSpeed({ ...snapshotOf([]), endpoints: [move] }, '1:0'), null, 'on a vehicle nobody knows it');
  assert.equal(groundSpeed(snapshotOf([]), '1:0'), 0);
  const players: PlayerCatalog = { players: [{ steamId: A, observations: ['Alice', 'Alicia', null, 'Alice'].map((name, seq) => ({ tMs: seq, seq, entity: null, name })) }] };
  assert.deepEqual(usedNames(players, A), ['Alice', 'Alicia']);
  const event = (kind: 'died' | 'left', steamId: string, tMs: number): ActivityEvent => ({ tMs, seq: tMs, kind, steamId, name: null, clanId: null });
  assert.deepEqual(deathTimes([event('died', A, 5), event('left', A, 6), event('died', B, 7), event('died', A, 9)], A), [5, 9]);
});
