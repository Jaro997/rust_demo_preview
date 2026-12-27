import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clanMarkColor, dayLabel, markContrast, positionTexts,
  DISTANCE_DEFAULTS, NO_CLAN_COLOR, NO_CLAN_ID,
  clanColorCss, clanColorHex, clockLabel, containerKey, itemImageUrl, itemKey,
  orderedItems, parseTime, realClanId, sameValue, timeLabel,
} from '../../src/utils.ts';
import type { InventoryContainer, InventoryItem } from '../../src/replay/types.ts';

const item = (overrides: Partial<InventoryItem> = {}): InventoryItem =>
  ({ uid: '1', itemId: 7, slot: 0, amount: 1, skinId: null, shortname: null, displayName: null, ...overrides });

test('time formatting', () => {
  assert.equal(timeLabel(501_000), '8:21');
  assert.equal(timeLabel(0), '0:00');
});

test('the time of day has two digits for the hour and starts again at midnight', () => {
  const hour = 3_600_000;
  assert.deepEqual([0, 6.09 * hour, 16.449 * hour, 23.999 * hour, 24 * hour].map(dayLabel), ['00:00', '06:05', '16:26', '23:59', '00:00']);
});

test('a typed time is minutes and seconds, or seconds', () => {
  assert.equal(parseTime('8:21'), 501_000);
  assert.equal(parseTime(' 90 '), 90_000);
  assert.equal(parseTime('75:00'), 4_500_000);
  assert.equal(parseTime('12:34'), 754_000);
  assert.equal(parseTime('0:27.433'), 27_433);
  assert.equal(parseTime('27.433'), 27_433);
  assert.equal(parseTime('27.4s'), 27_400);
  assert.equal(parseTime('1:05,02'), 65_020);
  for (const text of ['', 'abc', '1:2:3', '-5', '5.', '1.2345']) assert.equal(parseTime(text), null);
});

test('the clock reads what it shows, in both ways of counting', () => {
  for (const [seconds, exact, text] of [[false, false, '12:34'], [true, false, '754s'], [false, true, '12:34.056'], [true, true, '754.056s']] as const) {
    assert.equal(clockLabel(754_056, seconds, exact), text);
    assert.equal(parseTime(text), exact ? 754_056 : 754_000);
  }
});

test('clan ids separate real clans from the no-clan sentinel', () => {
  assert.equal(realClanId(null), null);
  assert.equal(realClanId(undefined), null);
  assert.equal(realClanId(NO_CLAN_ID), null);
  assert.equal(realClanId(''), null);
  assert.equal(realClanId('42'), '42');
  assert.equal(NO_CLAN_ID, '0');
  assert.equal(clanColorHex(null), NO_CLAN_COLOR);
  assert.equal(clanColorHex(NO_CLAN_ID), NO_CLAN_COLOR);
  assert.match(clanColorCss('42'), /^#[0-9a-f]{6}$/);
  assert.equal(clanColorCss(null), `#${NO_CLAN_COLOR.toString(16).padStart(6, '0')}`);
});

test('distance defaults share one source', () => {
  assert.deepEqual(DISTANCE_DEFAULTS, { full: 100, label: 500, decor: 800, max: 2000 });
});

test('orderedItems places recorded slots first and fills the gaps', () => {
  const box: InventoryContainer = { uid: '1', slots: 3, items: [item({ uid: 'a', slot: 2 }), item({ uid: 'b', slot: 0 }), item({ uid: 'c', slot: 9 })] };
  const placed = orderedItems(box, 3);
  assert.deepEqual(placed.map(entry => entry?.uid ?? null), ['b', 'c', 'a']);
  assert.deepEqual(orderedItems(null, 2), [null, null]);
  // Two items claim one slot: the first takes it and the second finds no free slot.
  const crowded = orderedItems({ uid: '1', slots: 1, items: [item({ uid: 'a', slot: 0 }), item({ uid: 'b', slot: 0 })] }, 1);
  assert.deepEqual(crowded.map(entry => entry?.uid ?? null), ['a']);
  for (const size of [-1, 0.5, Number.MAX_SAFE_INTEGER + 2]) assert.throws(() => orderedItems(box, size), RangeError);
});

test('item and container keys are content-derived and cannot collide on text', () => {
  assert.equal(itemKey(item({ uid: null })), '[null,7,0,1,null,null,null]');
  assert.notEqual(itemKey(item({ shortname: 'a|b' })), itemKey(item({ shortname: 'a', displayName: 'b' })));
  const box: InventoryContainer = { uid: '1', slots: 2, items: [item({ uid: 'a', slot: 0 })] };
  assert.notEqual(containerKey(box), containerKey({ ...box, items: [item({ uid: 'a', slot: 0, amount: 2 })] }));
  assert.equal(containerKey(null), 'absent');
});

test('item image URLs are encoded', () => {
  assert.equal(itemImageUrl('ammo.rifle'), 'https://cdn.carbonmod.gg/items/ammo.rifle.png');
  assert.equal(itemImageUrl('a/b'), 'https://cdn.carbonmod.gg/items/a%2Fb.png');
});

test('sameValue compares plain data by content', () => {
  const row = { a: [1, null, { b: 'x' }], c: undefined };
  assert.ok(sameValue(row, structuredClone(row)));
  for (const other of [{ a: [1, null, { b: 'y' }], c: undefined }, { a: [1, null], c: undefined }, { a: row.a }, { ...row, d: 1 }, { a: row.a, d: undefined }, { a: { 0: 1 }, c: undefined }, null, 1]) {
    assert.equal(sameValue(row, other), false);
    assert.equal(sameValue(other, row), false);
  }
  assert.equal(sameValue([], {}), false);
});

test('the position has the signs of the game and no minus zero', () => {
  assert.deepEqual(positionTexts([120.04, 35, -480.26]), ['-120.0', '35.0', '-480.3']);
  assert.deepEqual(positionTexts([0, -0.01, 0.04]), ['0.0', '0.0', '0.0']);
});

test('every clan colour is visible as a mark, and a bright one stays as it is', () => {
  for (let id = 1; id < 300; id++) assert.ok(markContrast(clanMarkColor(String(id))) >= 3, String(id));
  assert.equal(clanMarkColor(null), 0x9aa0a6);
});
