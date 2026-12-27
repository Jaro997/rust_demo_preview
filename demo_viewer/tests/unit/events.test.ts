import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatLine, clanMembers, countUntil, eventRows, grow, rowsAround, type EventView } from '../../src/state/events.ts';
import type { ActivityEvent, ChatEvent, EntityState } from '../../src/replay/types.ts';

const sender = (name: string | null): ChatEvent['sender'] => ({ steamId: '76561190000000001', name }) as ChatEvent['sender'];
const chat = [{ seq: 1, tMs: 500, sender: sender('Alice'), text: 'hello' }] as unknown as ChatEvent[];
const BOB = '76561190000000002', DEX = '76561190000000003';
const event = (seq: number, steamId: string, name: string, kind: string, clanId: string | null = null): ActivityEvent =>
  ({ seq, tMs: seq * 100, steamId, name, kind, clanId }) as unknown as ActivityEvent;
const activity = [event(1, BOB, 'Bob', 'died', '7'), event(2, DEX, 'Dex', 'left', '9'), event(3, DEX, 'Dex', 'died', '9')];
const view = (change: Partial<EventView> = {}): EventView => ({ tab: 'deaths', query: '', only: null, leaves: false, ...change });
const names = (change: Partial<EventView>): string[] => eventRows(chat, activity, view(change)).map(row => `${row.who} ${row.text}`);

test('chat lines lose Rust formatting and get the name from the text when needed', () => {
  assert.deepEqual(chatLine(sender('Alice'), '<color=#fa5>hi</color> <3 a<b'), { who: 'Alice', text: 'hi <3 a<b' });
  assert.deepEqual(chatLine(sender(null), '<color=#2effa4>WXRDEN</color>: clan?'), { who: 'WXRDEN', text: 'clan?' });
  assert.deepEqual(chatLine(sender(null), 'no name here'), { who: '76561190000000001', text: 'no name here' });
});

test('deaths and chat are two lists, and leaves come only on demand', () => {
  assert.deepEqual(names({}), ['Bob died', 'Dex died']);
  assert.deepEqual(names({ leaves: true }), ['Bob died', 'Dex went out of range', 'Dex died']);
  assert.deepEqual(names({ tab: 'chat' }), ['Alice hello']);
});

test('the search finds names and Steam IDs, and the text of chat lines', () => {
  assert.deepEqual(names({ query: 'BO' }), ['Bob died']);
  assert.deepEqual(names({ query: DEX }), ['Dex died']);
  assert.deepEqual(names({ query: 'died' }), [], 'every death has this word');
  assert.deepEqual(names({ tab: 'chat', query: 'HELLO' }), ['Alice hello']);
});

test('the lists show only the chosen players', () => {
  assert.deepEqual(names({ only: new Set([DEX]) }), ['Dex died']);
  assert.deepEqual(names({ tab: 'chat', only: new Set([DEX]) }), []);
});

test('the clan holds everybody who was ever seen in it, and the recorder', () => {
  const live = new Map([['4', { entity: '1:0', components: { affiliation: { clanId: '7' } } } as unknown as EntityState]]);
  assert.deepEqual([...clanMembers(activity, live, 'me', '7')], ['me', BOB, '4']);
  assert.deepEqual([...clanMembers(activity, live, 'me', null)], ['me']);
});

test('the line stands after the last row up to now', () => {
  const rows = [100, 200, 200, 300].map(tMs => ({ tMs }));
  assert.deepEqual([0, 100, 199, 200, 999].map(tMs => countUntil(rows, tMs)), [0, 1, 1, 3, 4]);
});

test('the page holds 200 rows around the line, and more on demand', () => {
  assert.deepEqual(rowsAround(0, 1000), { from: 0, size: 200 });
  assert.deepEqual(rowsAround(500, 1000), { from: 400, size: 200 });
  assert.deepEqual(rowsAround(990, 1000), { from: 800, size: 200 });
  assert.deepEqual(rowsAround(20, 50), { from: 0, size: 200 });
  assert.deepEqual(grow({ from: 400, size: 200 }, 200), { from: 400, size: 400 });
  assert.deepEqual(grow({ from: 400, size: 200 }, -200), { from: 200, size: 400 });
  assert.deepEqual(grow({ from: 50, size: 200 }, -200), { from: 0, size: 250 });
});
