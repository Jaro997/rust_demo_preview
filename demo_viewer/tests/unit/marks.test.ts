import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { addMark, markJump, markMoment, markNear, markRows, marks, markTimes, nameMark, openMarks, parseMarks, recordingOf, removeMark, undoRemove, type Mark } from '../../src/state/marks.ts';
import type { EntityState, Manifest, PlayerCatalog } from '../../src/replay/types.ts';
import { ReplayUI } from '../../src/state/replayUi.ts';
import { clearMessage, slot } from '../../src/state/slot.ts';
import { update } from '../../src/state/store.ts';

const KEY = 'rust-demo-preview.marks', RUNNER = '76561190000000001';
const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const stored = new Map<string, string>();
const players = { players: [{ steamId: RUNNER, observations: [{ tMs: 0, name: 'Runner21' }] }] } as unknown as PlayerCatalog;
const mark = (tMs: number, more: Partial<Mark> = {}): Mark =>
  ({ tMs, name: '', mode: 'free', steamId: RUNNER, pose: { position: [1, 2, 3], direction: [0, 0, 1] }, ...more });

beforeEach(() => {
  stored.clear();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, text: string) => stored.set(key, text) },
  });
  openMarks(null);
  openMarks('one');
});
afterEach(() => {
  if (before) Object.defineProperty(globalThis, 'localStorage', before);
  else delete (globalThis as { localStorage?: unknown }).localStorage;
});

test('a recording keeps its name when it is converted', () => {
  const manifest = (recordedAtRaw: string | null): Pick<Manifest, 'demo' | 'durationMs'> => ({ demo: { version: 3, recorderId: null, recordedAtRaw, recordedAtIso: null }, durationMs: 1000 });
  assert.equal(recordingOf(manifest('638'), 'a.dem'), '638 1000');
  assert.equal(recordingOf(manifest('638'), 'b.rustpack'), '638 1000');
  for (const file of ['raid 1.5.dem', 'raid 1.5.rustpack', 'raid 1.5-replay.rustreplay']) assert.equal(recordingOf(manifest(null), file), 'raid 1.5');
});

test('marks stand in the order of time and belong to their recording', () => {
  addMark(mark(5000));
  addMark(mark(2000));
  assert.deepEqual(markTimes(), [2000, 5000]);
  openMarks('two');
  assert.deepEqual(markTimes(), []);
  addMark(mark(9000));
  openMarks('one');
  assert.deepEqual(markTimes(), [2000, 5000]);
  assert.deepEqual([...parseMarks(stored.get(KEY)!).keys()], ['one', 'two']);
});

test('a second mark at the same time takes the new camera and keeps the name', () => {
  addMark(mark(5000));
  nameMark(marks.get().list[0]!, '  Rockets  ');
  addMark(mark(5000, { mode: 'eyes' }));
  assert.deepEqual(marks.get().list, [mark(5000, { mode: 'eyes', name: 'Rockets' })]);
});

test('Undo brings back what was removed last, until the next change', () => {
  addMark(mark(1000, { name: 'Door' }));
  addMark(mark(2000));
  removeMark(marks.get().list[0]!);
  assert.deepEqual(markTimes(), [2000]);
  openMarks('one');
  undoRemove();
  assert.deepEqual([markTimes(), marks.get().list[0]!.name, marks.get().removed], [[1000, 2000], 'Door', null]);
  removeMark(marks.get().list[0]!);
  addMark(mark(3000));
  undoRemove();
  assert.deepEqual(markTimes(), [2000, 3000]);
  for (const { tMs } of marks.get().list) removeMark(mark(tMs));
  assert.equal(parseMarks(stored.get(KEY)!).size, 0, 'a recording without marks takes no room');
});

test('damaged marks are left out', () => {
  assert.equal(parseMarks(null).size, 0);
  assert.equal(parseMarks('{').size, 0);
  assert.equal(parseMarks('{"marks":7}').size, 0);
  const list = [mark(3), mark(2), { ...mark(1), pose: { position: [0, null, 0], direction: [0, 0, 1] } }, { ...mark(1), mode: 'other' }, { ...mark(1), tMs: '1' }, null];
  assert.deepEqual(parseMarks(JSON.stringify({ marks: { a: list, b: 'x' } })), new Map([['a', [mark(2), mark(3)]], ['b', []]]));
});

test('a jump to a mark brings back its camera', () => {
  const { pose } = mark(0);
  assert.deepEqual(markJump(mark(7)), { tMs: 7, pose });
  assert.deepEqual(markJump(mark(7, { mode: 'follow' })), { tMs: 7, steamId: RUNNER, mode: 'follow', pose });
  assert.deepEqual(markJump(mark(7, { mode: 'eyes' })), { tMs: 7, steamId: RUNNER, mode: 'eyes' });
});

test('the mark under the pointer is the nearest one', () => {
  const list = [mark(1000), mark(1400), mark(3000)];
  assert.equal(markNear(list, 1250, 300)?.tMs, 1400);
  assert.equal(markNear(list, 2000, 300), null);
});

test('a mark without a name says what the camera shows, and the search finds it', () => {
  const list = [mark(1), mark(2, { mode: 'eyes' }), mark(3, { mode: 'follow' }), mark(4, { name: 'Rockets' })];
  const texts = (query: string): string[] => markRows(list, query, players).map(row => row.text);
  assert.deepEqual(texts(''), ['Free camera', 'Runner21\'s view', 'Following Runner21', 'Rockets']);
  assert.deepEqual(texts('rock'), ['Rockets']);
  assert.deepEqual(texts('runn'), ['Runner21\'s view', 'Following Runner21']);
});

test('the key marks the shown time, with the player only while he is there', () => {
  const ui = new ReplayUI();
  ui.live = () => ({ position: [4, 5, 6], direction: [1, 0, 0] }) as unknown as ReturnType<ReplayUI['live']>;
  update(s => { Object.assign(s, { currentMs: 590_000.4, mode: 'follow', targetSteamId: RUNNER, active: new Map([[RUNNER, {} as EntityState]]) }); });
  clearMessage();
  markMoment(ui);
  assert.deepEqual(markTimes(), [], 'no picture yet');
  update(s => { s.pictured = true; });
  markMoment(ui);
  const pose = { position: [4, 5, 6], direction: [1, 0, 0] };
  assert.deepEqual(marks.get().list, [mark(590_000, { mode: 'follow', pose: pose as Mark['pose'] })]);
  assert.equal(slot.get().message?.text, 'Mark at 9:50.');
  update(s => { Object.assign(s, { targetMs: 600_000, active: new Map() }); });
  markMoment(ui);
  assert.deepEqual(marks.get().list[1], mark(600_000, { pose: pose as Mark['pose'] }));
});
