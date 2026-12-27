import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { bindHost, inAppWindow, moveCursor, openLink, showDemoList, showLauncherSettings } from '../../src/state/host.ts';
import { HostDemo, PlaceReport, type HostPlayer } from '../../src/state/hostDemo.ts';
import type { ReplayInput } from '../../src/replay/source.ts';
import type { Phase } from '../../src/state/playback.ts';

interface Page {
  ipc?: { postMessage(message: string): void };
  document?: unknown;
  devicePixelRatio?: number;
  __openDemo?: (name: string, startMs: number | null, again: boolean) => void;
  __pauseDemo?: () => void;
  __fileSaved?: (name: string | null, folder: string) => void;
}
const page = globalThis as unknown as Page;

const asked: string[] = [];
beforeEach(() => {
  asked.length = 0;
  page.ipc = { postMessage: message => { asked.push(message); } };
});

test('each request has one form', () => {
  assert.equal(inAppWindow(), true);
  showDemoList();
  showLauncherSettings();
  openLink('https://steamcommunity.com/profiles/1');
  assert.deepEqual(asked, ['launcher', 'launcher:settings', 'open:https://steamcommunity.com/profiles/1']);
  delete page.ipc;
  assert.equal(inAppWindow(), false);
  showDemoList();
  assert.equal(asked.length, 3, 'a browser has no launcher window');
});

test('the arrow moves in pixels of the display, and only after the lock', () => {
  const document = Object.assign(new EventTarget(), { pointerLockElement: null as object | null, focused: true, hasFocus: (): boolean => document.focused });
  page.document = document;
  page.devicePixelRatio = 1.5;
  moveCursor(100, 33);
  assert.deepEqual(asked, ['cursor:150,50']);
  document.pointerLockElement = {};
  moveCursor(10, -4);
  assert.equal(asked.length, 1, 'Windows would move it back');
  document.pointerLockElement = null;
  document.dispatchEvent(new Event('pointerlockchange'));
  document.dispatchEvent(new Event('pointerlockchange'));
  assert.deepEqual(asked.slice(1), ['cursor:15,0']);
  document.focused = false;
  moveCursor(10, 10);
  assert.equal(asked.length, 2, 'another program is in front');
  delete page.document;
  delete page.devicePixelRatio;
});

test('the launcher reaches the page until the page ends', () => {
  const calls: unknown[] = [];
  const end = new AbortController();
  bindHost({ open: (...all) => calls.push(all), pause: () => calls.push('pause'), saved: (...all) => calls.push(all) }, end.signal);
  page.__openDemo?.('a.dem', null, true);
  page.__pauseDemo?.();
  page.__fileSaved?.('a.png', 'Downloads');
  assert.deepEqual(calls, [['a.dem', null, true], 'pause', ['a.png', 'Downloads']]);
  end.abort();
  assert.equal(page.__openDemo, undefined);
  assert.equal(page.__pauseDemo, undefined);
  assert.equal(page.__fileSaved, undefined);
});

class FakePlayer implements HostPlayer {
  state: { phase: Phase; playing: boolean } = { phase: 'open', playing: false };
  opened = 0;
  calls: unknown[] = [];
  openFile(file: ReplayInput, startMs?: number): void { this.opened++; this.state.phase = 'loading'; this.calls.push(['open', file.name, startMs]); }
  setStart(start: { startMs?: number; play?: boolean }): void { this.calls.push(['start', start]); }
  pause(): void { this.calls.push('pause'); }
  resume(): void { this.calls.push('resume'); }
  seek(tMs: number): void { this.calls.push(['seek', tMs]); }
  take(): unknown[] { return this.calls.splice(0); }
}

test('WATCH on the open demo plays on', () => {
  const player = new FakePlayer(), demo = new HostDemo(player);
  demo.watch('a.dem', 1000);
  assert.deepEqual(player.take(), [['open', 'a.dem', 1000]]);
  assert.equal(demo.openName, 'a.dem');
  player.state = { phase: 'paused', playing: false };
  demo.watch('a.dem', null, true);
  assert.deepEqual(player.take(), ['resume']);
  demo.watch('a.dem', 0, true);
  assert.deepEqual(player.take(), ['resume', ['seek', 0]], 'the beginning is a start time too');
  player.state = { phase: 'playing', playing: true };
  demo.watch('a.dem', null, true);
  assert.deepEqual(player.take(), []);
  demo.pause();
  assert.deepEqual(player.take(), ['pause']);
});

test('a demo that still loads takes the new start', () => {
  const player = new FakePlayer(), demo = new HostDemo(player);
  demo.watch('a.dem');
  player.take();
  demo.pause();
  demo.watch('a.dem', null, true);
  demo.watch('a.dem', 5000, true);
  assert.deepEqual(player.take(), [['start', { play: false }], ['start', { play: true }], ['start', { play: true, startMs: 5000 }]]);
});

test('every other WATCH loads', () => {
  const player = new FakePlayer(), demo = new HostDemo(player);
  const loads = (name: string, again: boolean): boolean => {
    demo.watch(name, null, again);
    const [first] = player.take();
    player.state = { phase: 'paused', playing: false };
    return Array.isArray(first) && first[0] === 'open';
  };
  assert.equal(loads('a.dem', false), true);
  assert.equal(loads('b.dem', true), true, 'another demo');
  assert.equal(loads('b.dem', true), false);
  assert.equal(loads('b.dem', false), true, 'the file has changed');
  player.openFile({ name: 'b.dem', demo: 'b.dem' });
  player.take();
  assert.equal(demo.openName, null, 'somebody dropped a file');
  assert.equal(loads('b.dem', true), true);
  player.state = { phase: 'error', playing: false };
  assert.equal(loads('b.dem', true), true, 'the demo failed');
});

test('the launcher hears of a pause, of a jump, and every 10 s', () => {
  const sent: string[] = [];
  const place = new PlaceReport((tMs, name) => sent.push(`${name} ${tMs}`));
  const take = (): string[] => sent.splice(0);
  place.update('a.dem', 'loading', 0, 0);
  place.update('a.dem', 'ready', 0, 100);
  place.update('a.dem', 'playing', 16, 116);
  place.update('a.dem', 'playing', 9000, 9000);
  assert.deepEqual(take(), []);
  place.update('a.dem', 'playing', 10_000.4, 10_000);
  assert.deepEqual(take(), ['a.dem 10000']);
  place.update('a.dem', 'paused', 12_000, 12_000);
  place.update('a.dem', 'paused', 12_000, 40_000);
  assert.deepEqual(take(), ['a.dem 12000'], 'a demo that stands still is reported once');
  place.update('a.dem', 'seeking', 12_000, 41_000);
  place.update('a.dem', 'paused', 600_000, 41_500);
  assert.deepEqual(take(), ['a.dem 600000']);
  place.update('a.dem', 'playing', 600_100, 41_600);
  place.update('a.dem', 'buffering', 600_100, 41_700);
  place.update('a.dem', 'ended', 700_000, 45_000);
  assert.deepEqual(take(), ['a.dem 700000']);
  place.update('b.dem', 'loading', 0, 60_000);
  place.update('b.dem', 'playing', 50, 60_100);
  assert.deepEqual(take(), [], 'the count starts again');
  place.update(null, 'paused', 9000, 90_000);
  assert.deepEqual(take(), [], 'a dropped file');
});
