import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The launcher page has no build step, so its script is read and run as it is.
type State = { kind: string; text: string; title?: string } | null;
type Text = {
  goOnTime(place: { go_on_ms: number | null } | undefined, length: number | null | undefined): number | null;
  convertedState(row: { demo: string | null; demo_gone?: boolean; pack?: object | null; sharing?: object | null }): State;
  nothingFound(search: string, reader: { left?: number; paused?: boolean }): [title: string, text: string];
  sizeText(bytes: number | null): string;
  roughSize(bytes: number): string;
  clockText(ms: number): string;
  leftText(seconds: number | null): string;
  estimateBytes(bytes: number, known: { before: number; after: number }[]): number;
  toBars(timeline: number[], count: number): number[];
  barsPath(values: number[], height: number, top: number, power: number): string;
  timeMarks(duration: number): number[];
  explosivesText(all: { rockets: number; c4: number; satchels: number; other: number }): string;
};
const script = readFileSync(new URL('../../../crates/launcher/web/text.js', import.meta.url), 'utf8');
const names = ['convertedState', 'goOnTime', 'nothingFound', 'sizeText', 'roughSize', 'clockText', 'leftText', 'estimateBytes', 'toBars', 'barsPath', 'timeMarks', 'explosivesText'];
const text = new Function(`${script}\nreturn { ${names.join(', ')} };`)() as Text;

const MB = 1024 * 1024;

test('sizes and times are short', () => {
  assert.equal(text.sizeText(null), '');
  assert.equal(text.sizeText(3.24 * MB), '3.2 MB');
  assert.equal(text.sizeText(1100 * MB), '1.1 GB');
  assert.equal(text.roughSize(184 * MB), '200 MB');
  assert.equal(text.roughSize(43 * MB), '40 MB');
  assert.equal(text.roughSize(2 * MB), '10 MB');
  assert.equal(text.roughSize(2400 * MB), '2.3 GB');
  assert.equal(text.clockText(3_723_000), '1:02:03');
  assert.equal(text.leftText(null), '');
  assert.equal(text.leftText(3), 'a few seconds left');
  assert.equal(text.leftText(31), 'about 40 seconds left');
  assert.equal(text.leftText(61), 'about 1 minute left');
  assert.equal(text.leftText(200), 'about 3 minutes left');
});

test('a row says what its converted file lacks', () => {
  const pack = { name: 'a.rustpack', bytes: 5 * MB, mtime: null, problem: null, outdated: false, incomplete: false };
  const words = (row: Parameters<Text['convertedState']>[0]): string | undefined => text.convertedState(row)?.text;
  assert.equal(text.convertedState({ demo: 'a.dem', pack: null, sharing: null }), null);
  assert.equal(words({ demo: 'a.dem', pack }), 'Converted: 5.0 MB');
  assert.equal(words({ demo: 'a.dem', pack: { ...pack, outdated: true } }), 'Converted by another version. Convert again');
  const old = { ...pack, incomplete: true };
  assert.equal(words({ demo: 'a.dem', pack: old }), 'Converted with an incomplete list of deaths. Convert again');
  assert.equal(text.convertedState({ demo: 'a.dem', pack: old })?.kind, 'part');
  assert.equal(words({ demo: null, demo_gone: true, pack: old }), 'Converted with an incomplete list of deaths. The .dem is only inside');
  assert.equal(words({ demo: 'a.dem', sharing: pack }), 'Sharing copy: 5.0 MB');
  assert.equal(words({ demo: 'a.dem', pack: { ...old, problem: 'cut off' } }), 'The converted file is damaged. Convert again');
});

test('one can go on where a demo was left, but not at its start or its end', () => {
  const goOn = (ms: number | null): number | null => text.goOnTime({ go_on_ms: ms }, 600_000);
  assert.equal(goOn(754), null);
  assert.equal(goOn(30_000), 30_000);
  assert.equal(goOn(570_000), 570_000);
  assert.equal(goOn(570_001), null);
  assert.equal(goOn(null), null);
  assert.equal(text.goOnTime(undefined, 600_000), null);
  assert.equal(text.goOnTime({ go_on_ms: 40_000 }, undefined), null, 'the length is not known yet');
});

test('a search without a result says if demos are still unread', () => {
  assert.deepEqual(text.nothingFound('x', {}), ['Nothing found', 'No name, map, recorder, or team member here contains "x".']);
  assert.equal(text.nothingFound('x', { left: 4 }).join('. '), 'Nothing found yet. 4 demos are still being read.');
  assert.equal(text.nothingFound('x', { left: 1 })[1], '1 demo is still being read.');
  assert.equal(text.nothingFound('x', { left: 4, paused: true }).join('. '),
    'Nothing found yet. 4 demos are not read. This goes on when no demo is open and no job runs.');
});

test('converted demos make the estimate for the others', () => {
  assert.equal(text.estimateBytes(1000, []), 500);
  assert.equal(text.estimateBytes(1000, [{ before: 100, after: 20 }, { before: 100, after: 40 }]), 300);
});

test('every explosion is in one bar', () => {
  assert.deepEqual(text.toBars([1, 2, 3, 4, 5, 6], 3), [3, 7, 11]);
  assert.deepEqual(text.toBars([1, 2], 40), [1, 2], 'a short demo keeps its steps');
  assert.equal(text.barsPath([0, 5, 10], 20, 10, 1), 'M1.1 20V10.00H1.9V20ZM2.1 20V0.00H2.9V20Z');
  assert.equal(text.barsPath([0], 20, 0, 1), '');
});

test('the marks below a timeline do not touch', () => {
  assert.deepEqual(text.timeMarks(30 * 60_000), [0, 10, 20, 30].map(minute => minute * 60_000));
  // 8:00 would stand on the end at 7:58, and 6:00 is far enough away.
  assert.deepEqual(text.timeMarks(478_000), [0, 120_000, 240_000, 360_000, 478_000]);
});

test('explosives are named only when there were some', () => {
  assert.equal(text.explosivesText({ rockets: 1364, c4: 31, satchels: 1, other: 0 }), '1,364 rockets, 31 C4, 1 satchel');
  assert.equal(text.explosivesText({ rockets: 0, c4: 0, satchels: 0, other: 0 }), 'No explosives');
});
