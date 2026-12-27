import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CLAN_PALETTE, clanColor, clanColorIndex, colorClan, forgetClans, meetClans, OWN_COLOR, setClanRecorder } from '../../src/clanColors.ts';
import { sameGroup } from '../../src/clans.ts';
import { clanColorCss, markContrast, NO_CLAN_COLOR, clanColorHex } from '../../src/utils.ts';
import type { EntityState } from '../../src/replay/types.ts';

const REC = '76561190000000001';
const HIDDEN_TEAM = '18446744073709551615';
let next = 100;
const player = (clanId: string | null, teamId: string | null = null, steamId = String(next++)): EntityState =>
  ({ entity: `${steamId}:0`, components: { network: { prefabId: null, group: null }, player: { steamId, name: null }, affiliation: { clanId, teamId } } });

function start(...rows: EntityState[]): void {
  forgetClans();
  setClanRecorder(REC);
  meetClans(rows);
}

test('the clan of the recorder has its own colour, whoever comes first', () => {
  start(player('25'), player('571'), player('25', null, REC));
  assert.equal(clanColor('25'), OWN_COLOR);
  assert.equal(clanColorCss('25'), '#8db600');
  assert.ok(!(CLAN_PALETTE as readonly number[]).includes(OWN_COLOR));
});

test('as many clans as there are colours never share a colour, and each stays the same', () => {
  // These three have one place in the palette.
  const same = [...Array(300).keys()].map(String).filter(id => clanColorIndex(id) === clanColorIndex('571')).slice(0, CLAN_PALETTE.length);
  start(...same.map(id => player(id)));
  const colors = same.map(clanColor);
  assert.equal(new Set(colors).size, CLAN_PALETTE.length);
  meetClans([player('9999')]);
  assert.deepEqual(same.map(clanColor), colors);
  assert.ok((CLAN_PALETTE as readonly number[]).includes(clanColor('9999')), 'the next clan starts again');
});

test('the order of the rows does not matter, only the number of the clan', () => {
  const clans = ['571', '115', '7', '42', '300', '8'];
  start(...clans.map(id => player(id)));
  const colors = clans.map(clanColor);
  start(...[...clans].reverse().map(id => player(id)));
  assert.deepEqual(clans.map(clanColor), colors);
  start(player('571'));
  assert.equal(clanColor('571'), CLAN_PALETTE[clanColorIndex('571')], 'a clan alone has the place of its number');
});

test('team mates of the recorder have the colour of the recorder, strangers of a hidden team do not', () => {
  start(player(null, '1468', REC));
  assert.equal(clanColorHex(colorClan({ clanId: null, teamId: '1468' })), OWN_COLOR);
  assert.equal(clanColorHex(colorClan({ clanId: '7', teamId: '1468' })), OWN_COLOR);
  assert.equal(clanColorHex(colorClan({ clanId: null, teamId: '3' })), NO_CLAN_COLOR);
  start(player('25', HIDDEN_TEAM, REC));
  assert.equal(colorClan({ clanId: '7', teamId: HIDDEN_TEAM }), '7');
  assert.equal(colorClan(undefined), null);
  assert.equal(sameGroup({ clanId: null, teamId: HIDDEN_TEAM }, { clanId: null, teamId: HIDDEN_TEAM }), false);
  assert.equal(sameGroup({ clanId: '0', teamId: '0' }, { clanId: '0', teamId: '0' }), false);
  assert.equal(sameGroup({ clanId: '7', teamId: null }, { clanId: '7', teamId: '3' }), true);
});

test('the recorder keeps the last clan, and another demo forgets it', () => {
  start(player('25', '1468', REC));
  meetClans([player(null, null, REC)]);
  assert.equal(clanColor('25'), OWN_COLOR);
  forgetClans();
  assert.notEqual(clanColor('25'), OWN_COLOR);
});

test('every colour is easy to see on a panel', () => {
  for (const color of [OWN_COLOR, NO_CLAN_COLOR, ...CLAN_PALETTE]) assert.ok(markContrast(color) >= 3, color.toString(16));
});
