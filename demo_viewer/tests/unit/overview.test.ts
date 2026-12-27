import assert from 'node:assert/strict';
import { test } from 'node:test';
import { explosionBars, explosionsAt, loadOverview, OverviewLoader, type DemoOverview } from '../../src/state/overview.ts';

const answer = (body: unknown, status = 200) => async (): Promise<Response> => new Response(JSON.stringify(body), { status });

test('the launcher answers with the explosions of a demo', async () => {
  const asked: string[] = [];
  const overview = await loadOverview('a & b.rustpack', undefined, async path => {
    asked.push(path);
    return new Response(JSON.stringify({ stepMs: 10_000, raidTimeline: [0, 33], deathTimeline: [1, 0] }));
  });
  assert.deepEqual(asked, ['/api/overview?demo=a%20%26%20b.rustpack']);
  assert.deepEqual(overview, { stepMs: 10_000, raidTimeline: [0, 33] });
});

test('no overview is no error', async () => {
  for (const [body, status] of [
    [{ error: 'This demo was not read yet.' }, 404],
    [null, 200],
    [{ stepMs: 0, raidTimeline: [1] }, 200],
    [{ stepMs: 10_000 }, 200],
    [{ stepMs: 10_000, raidTimeline: [1, 'x'] }, 200],
  ] as const) assert.equal(await loadOverview('a.dem', undefined, answer(body, status)), null);
  assert.equal(await loadOverview('a.dem', undefined, () => Promise.reject(new Error('no server'))), null);
});

const settle = (): Promise<void> => new Promise(resolve => { setImmediate(resolve); });

test('the launcher is asked again until it has read the demo', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked: string[] = [], shown: DemoOverview[] = [], read = new Map<string, DemoOverview>();
  const loader = new OverviewLoader(overview => { shown.push(overview); }, async name => { asked.push(name); return read.get(name) ?? null; });
  const later = async (): Promise<string[]> => { t.mock.timers.tick(10_000); await settle(); return asked.splice(0); };
  const open = async (name: string | null, opened: number): Promise<string[]> => { loader.update(name, opened); loader.update(name, opened); await settle(); return asked.splice(0); };
  const a = { stepMs: 10_000, raidTimeline: [1] }, b = { stepMs: 10_000, raidTimeline: [2] };
  assert.deepEqual(await open('a.dem', 1), ['a.dem'], 'once, not for every frame');
  assert.deepEqual(await later(), ['a.dem']);
  read.set('a.dem', a);
  assert.deepEqual(await later(), ['a.dem']);
  assert.deepEqual(await later(), [], 'it is there');
  assert.deepEqual(shown, [a]);
  assert.deepEqual(await open('a.dem', 2), ['a.dem'], 'the page forgot it when the file opened again');
  assert.deepEqual(await open('b.dem', 3), ['b.dem']);
  read.set('b.dem', b);
  assert.deepEqual(await open(null, 4), [], 'a dropped file');
  assert.deepEqual(await later(), []);
  assert.deepEqual(shown, [a, a]);
});

test('an answer for a demo that is not open any more is dropped', async () => {
  const answers: ((overview: DemoOverview) => void)[] = [], shown: number[] = [];
  const loader = new OverviewLoader(overview => { shown.push(overview.raidTimeline[0]!); }, () => new Promise(resolve => { answers.push(resolve); }));
  loader.update('a.dem', 1);
  loader.update('b.dem', 2);
  answers[0]!({ stepMs: 1, raidTimeline: [1] });
  answers[1]!({ stepMs: 1, raidTimeline: [2] });
  await settle();
  assert.deepEqual(shown, [2]);
});

test('the text of the timeline counts the explosions of its step', () => {
  const overview = { stepMs: 10_000, raidTimeline: [0, 33] };
  assert.deepEqual([9999, 10_000, 19_999, 20_000].map(tMs => explosionsAt(overview, tMs)), [0, 33, 33, 0]);
  assert.equal(explosionsAt(null, 0), 0);
});

test('one bar for each step with explosions, scaled to the largest one', () => {
  const overview = { stepMs: 10_000, raidTimeline: [20, 0, 10, 1] };
  assert.equal(explosionBars(overview, 40_000, 40, 14), 'M0 14v-14h9v14zM20 14v-7h9v7zM30 14v-1h9v1z');
  assert.equal(explosionBars(overview, 40_000, 8, 14), 'M0 14v-14h2v14zM4 14v-7h2v7zM6 14v-1h2v1z', 'narrow bars have no gap');
  assert.equal(explosionBars(overview, 40_000, 2, 14), 'M0 14v-14h1v14zM1 14v-7h1v7zM1 14v-1h1v1z', 'and none gets lost');
  assert.equal(explosionBars(overview, 30_000, 30, 14), 'M0 14v-14h9v14zM20 14v-7h9v7zM29 14v-1h1v1z', 'a step at the very end stays on the timeline');
  for (const nothing of [explosionBars(overview, 0, 40, 14), explosionBars(overview, 40_000, 0, 14), explosionBars({ stepMs: 10_000, raidTimeline: [0] }, 40_000, 40, 14)]) assert.equal(nothing, '');
});
