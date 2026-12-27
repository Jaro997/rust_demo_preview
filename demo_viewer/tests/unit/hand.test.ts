// Every cell of the input table, on a page that does what the actions say.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initialHand, next, notches, playerFor, type HandAction, type HandInput, type HandState, type PageState } from '../../src/state/hand.ts';
import type { Panel } from '../../src/state/panels.ts';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const NO_PANELS: Record<Panel, boolean> = { players: false, events: false, settings: false, find: false };

/** Ann records, Bob and Cid are others. The camera watches Ann, or watched her last. */
class Page {
  state: HandState = initialHand();
  now = 10_000;
  /** The browser gives the mouse at once. */
  grants = true;
  requests: number[] = [];
  log: string[] = [];
  informs = false;
  facts: Mutable<PageState> = {
    now: 0, ready: true, starting: false, camera: 'free', watched: 'Ann', recorder: 'Ann', aimed: null, row: null,
    shown: { ...NO_PANELS }, open: false, card: null, menu: null, clean: false,
  };

  get page(): PageState {
    const { shown, card } = this.facts;
    return { ...this.facts, now: this.now, open: Object.values(shown).some(Boolean) || (card !== null && !this.informs) };
  }

  send(input: HandInput): this {
    const { state, actions } = next(this.state, input, this.page);
    this.state = state;
    for (const action of actions) this.apply(action);
    return this;
  }

  wait(ms: number): this {
    this.now += ms;
    if (this.state.askAt !== null && this.now >= this.state.askAt) this.send({ type: 'waited' });
    return this;
  }

  press(steamId: string | null = null, button: 'left' | 'right' = 'left'): this { return this.send({ type: 'press', button, steamId }); }

  click(steamId: string | null = null): this { return this.press(steamId).wait(80).send({ type: 'release' }); }

  double(first: string | null, second = first): this { return this.click(first).wait(120).click(second); }

  drag(steamId: string | null = null): this {
    this.press(steamId);
    for (let i = 0; i < 6; i++) this.wait(100).send({ type: 'move', dx: 10, dy: 0 });
    return this;
  }

  private apply(action: HandAction): void {
    const { facts } = this;
    switch (action.type) {
      case 'lock':
        this.requests.push(this.now);
        if (this.grants) this.send({ type: 'locked' });
        break;
      case 'release': this.log.push('release'); this.send({ type: 'unlocked' }); break;
      case 'stopFlight': case 'showButtons': this.log.push(action.type); break;
      case 'openPanels':
        facts.shown = { ...facts.shown, players: true };
        if (facts.camera !== 'free') facts.card ??= facts.watched;
        break;
      case 'openPanel': facts.shown = { ...facts.shown, [action.panel]: true }; break;
      case 'closePanel': facts.shown = { ...facts.shown, [action.panel]: false }; break;
      case 'closePanels':
        facts.shown = NO_PANELS;
        facts.card = null;
        if (action.teach) this.log.push('teach');
        break;
      case 'card': facts.card = action.steamId; this.informs = action.informs; break;
      case 'cardInforms': this.informs = action.on; break;
      case 'openMenu':
        facts.menu = { steamId: action.steamId };
        this.log.push(action.locked ? 'menu at the crosshair' : 'menu at the arrow');
        this.send({ type: 'menuOpened' });
        break;
      case 'closeMenu': facts.menu = null; this.send({ type: 'menuClosed', keepCursor: true }); break;
      case 'view': facts.camera = action.view; facts.watched = action.steamId; this.send({ type: 'cameraSet' }); break;
      case 'freeCamera': facts.camera = 'free'; this.send({ type: 'cameraSet' }); break;
      case 'watch':
        facts.watched = action.steamId;
        if (facts.camera === 'free') { facts.camera = 'follow'; this.send({ type: 'cameraSet' }); }
        break;
      case 'cleanPicture': facts.clean = action.on; break;
      case 'turn': this.log.push(`turn ${action.dx} ${action.dy}`); break;
      case 'neighbour': this.log.push(action.step > 0 ? 'next' : 'previous'); break;
      case 'speed': case 'distance': this.log.push(`${action.type} ${action.steps}`); break;
      case 'tell': this.log.push([action.what, action.steamId].filter(Boolean).join(' ')); break;
      default: this.log.push(action.type);
    }
  }

  /** What one sees, in words. */
  get sight(): string {
    const { camera, watched, shown, card, menu, clean } = this.facts;
    const parts = [camera === 'free' ? 'free' : `${camera} ${watched}${this.state.aim === 'own' ? ' own' : ''}`, this.state.hand];
    parts.push(...(Object.keys(shown) as Panel[]).filter(panel => shown[panel]));
    if (card) parts.push(this.informs ? `info ${card}` : `card ${card}`);
    if (menu) parts.push(`menu ${menu.steamId ?? 'scene'}`);
    if (clean) parts.push('clean');
    return parts.join(', ');
  }

  /** The menu closes by itself, by a row or by Escape. */
  closeMenu(keepCursor = false): this {
    this.facts.menu = null;
    return this.send({ type: 'menuClosed', keepCursor });
  }
}

const COLUMNS = ['free, cursor', 'free, look', 'follow Ann, cursor', 'follow Ann, look', 'eyes Ann, cursor', 'eyes Ann own, cursor', 'eyes Ann own, look'] as const;
type Column = typeof COLUMNS[number];
const PANEL_COLUMNS: readonly Column[] = ['free, cursor', 'follow Ann, cursor', 'eyes Ann, cursor', 'eyes Ann own, cursor'];

/** A page in the state of a column of the table. */
function at(column: Column): Page {
  const page = new Page();
  page.facts.camera = column.startsWith('free') ? 'free' : column.startsWith('follow') ? 'follow' : 'eyes';
  if (column.includes('own') || column.endsWith('look')) page.click().wait(1000);
  if (column.includes('own') && column.endsWith('cursor')) page.send({ type: 'panels' }).wait(100).send({ type: 'escape' }).wait(1000);
  assert.equal(page.sight, column);
  page.log = [];
  return page;
}

const withPanel = (column: Column): Page => {
  const page = at(column);
  page.facts.shown = { ...NO_PANELS, events: true };
  return page;
};

/** One test for each cell. An expected text is what one sees, then ` > ` and what else happened. */
function row(name: string, act: (page: Page) => void, columns: readonly Column[], start: (column: Column) => Page, expected: readonly string[]): void {
  assert.equal(expected.length, columns.length);
  columns.forEach((column, index) => {
    test(`${name}: ${column}`, () => {
      const page = start(column);
      act(page);
      const [sight, log] = expected[index]!.split(' > ');
      assert.equal(page.sight, sight);
      const seen = page.log.filter(entry => !['release', 'stopFlight', 'showButtons', 'teach'].includes(entry) && !entry.startsWith('turn 10'));
      assert.equal(seen.join(', '), log ?? '');
    });
  });
}

const plain = (name: string, act: (page: Page) => void, expected: readonly string[]): void => row(name, act, COLUMNS, at, expected);

// ---------------------- without a panel ----------------------

plain('move the mouse', page => page.send({ type: 'move', dx: 3, dy: 4 }), [
  'free, cursor > point', 'free, look > turn 3 4', 'follow Ann, cursor > point', 'follow Ann, look > turn 3 4',
  'eyes Ann, cursor > point', 'eyes Ann own, cursor > point', 'eyes Ann own, look > turn 3 4',
]);
plain('left click beside players', page => page.click(), [
  'free, look', 'free, look', 'follow Ann, look', 'follow Ann, look', 'eyes Ann own, look', 'eyes Ann own, look', 'eyes Ann own, look',
]);
plain('left click beside players with a card that informs', page => {
  page.facts.card = 'Cid';
  page.informs = true;
  if (page.state.hand !== 'look') page.facts.card = null;
  page.click();
}, ['free, look', 'free, look', 'follow Ann, look', 'follow Ann, look', 'eyes Ann own, look', 'eyes Ann own, look', 'eyes Ann own, look']);
plain('left click on a player', page => page.click('Bob'), [
  'free, look', 'free, look, info Bob', 'follow Ann, look', 'follow Ann, look, info Bob',
  'eyes Ann own, look', 'eyes Ann own, look', 'eyes Ann own, look, info Bob',
]);
test('left click on the followed player: follow Ann, look', () => {
  assert.equal(at('follow Ann, look').click('Ann').sight, 'follow Ann, look');
});
plain('left drag, held', page => page.drag(), [
  'free, held', 'free, look', 'follow Ann, held', 'follow Ann, look', 'eyes Ann own, held', 'eyes Ann own, held', 'eyes Ann own, look',
]);
plain('left drag, over', page => page.drag().send({ type: 'release' }), [
  'free, cursor', 'free, look', 'follow Ann, cursor', 'follow Ann, look', 'eyes Ann own, cursor', 'eyes Ann own, cursor', 'eyes Ann own, look',
]);
plain('double click on a player', page => page.double('Bob'), [
  'follow Bob, look', 'follow Bob, look', 'follow Bob, look', 'follow Bob, look', 'eyes Bob, cursor', 'eyes Bob own, look', 'eyes Bob own, look',
]);
plain('right click on a player', page => page.press('Bob', 'right'), [
  'free, cursor, menu Bob > menu at the arrow', 'free, cursor, menu Bob > menu at the crosshair',
  'follow Ann, cursor, menu Bob > menu at the arrow', 'follow Ann, cursor, menu Bob > menu at the crosshair',
  'eyes Ann, cursor, menu Bob > menu at the arrow', 'eyes Ann own, cursor, menu Bob > menu at the arrow',
  'eyes Ann own, cursor, menu Bob > menu at the crosshair',
]);
for (const target of ['Bob', null]) {
  plain(`right click ${target ? 'on a player' : 'beside players'}, menu closed again`, page => {
    page.press(target, 'right').send({ type: 'release' }).closeMenu();
    page.log = [];
  }, COLUMNS);
}
plain('wheel forward', page => page.send({ type: 'wheel', delta: -100, pixels: true }), [
  'free, cursor > speed 1', 'free, look > speed 1', 'follow Ann, cursor > distance -1', 'follow Ann, look > distance -1',
  'eyes Ann, cursor', 'eyes Ann own, cursor', 'eyes Ann own, look',
]);
plain('W A S D', page => page.send({ type: 'fly' }), COLUMNS.map(() => 'free, look > fly'));
plain('Shift, Ctrl, C', page => page.send({ type: 'height' }), [
  'free, cursor > fly', 'free, look > fly', 'follow Ann, cursor', 'follow Ann, look', 'eyes Ann, cursor', 'eyes Ann own, cursor', 'eyes Ann own, look',
]);
plain('F', page => page.send({ type: 'view', view: 'follow', by: 'key' }), [
  'follow Ann, look', 'follow Ann, look', 'follow Ann, look > stays Ann', 'follow Ann, look > stays Ann', 'follow Ann, look', 'follow Ann, look', 'follow Ann, look',
]);
plain('V', page => page.send({ type: 'view', view: 'eyes', by: 'key' }), [
  'eyes Ann, cursor', 'eyes Ann, cursor', 'eyes Ann, cursor', 'eyes Ann, cursor', 'eyes Ann, cursor > stays Ann', 'eyes Ann, cursor', 'eyes Ann, cursor',
]);
plain('E', page => page.send({ type: 'neighbour', step: 1, by: 'key' }), COLUMNS.map(column => column.startsWith('free') ? `${column} > alone Ann` : `${column} > next`));
plain('Q', page => page.send({ type: 'neighbour', step: -1, by: 'key' }), COLUMNS.map(column => column.startsWith('free') ? `${column} > alone Ann` : `${column} > previous`));
plain('Tab', page => page.send({ type: 'panels' }), [
  'free, cursor, players', 'free, cursor, players', 'follow Ann, cursor, players, card Ann', 'follow Ann, cursor, players, card Ann',
  'eyes Ann, cursor, players, card Ann', 'eyes Ann own, cursor, players, card Ann', 'eyes Ann own, cursor, players, card Ann',
]);
for (const panel of ['events', 'settings', 'find'] as const) {
  plain(`the key of ${panel}`, page => page.send({ type: 'panel', panel, by: 'key' }), COLUMNS.map(column => `${column.replace('look', 'cursor')}, ${panel}`));
  plain(`the key of ${panel}, twice`, page => page.send({ type: 'panel', panel, by: 'key' }).send({ type: 'panel', panel, by: 'key' }), COLUMNS);
}
plain('Escape', page => page.send({ type: 'escape' }), COLUMNS.map(column => column.replace('look', 'cursor')));
test('Escape at the end only shows the buttons, and before that it ends the clean picture', () => {
  const page = at('follow Ann, cursor');
  page.facts.clean = true;
  assert.equal(page.send({ type: 'escape' }).sight, 'follow Ann, cursor');
  assert.deepEqual(page.log, []);
  page.send({ type: 'escape' });
  assert.deepEqual(page.log, ['showButtons']);
});

// ---------------------- with a panel ----------------------

const open = (name: string, act: (page: Page) => void, expected: readonly string[]): void => row(`panel open, ${name}`, act, PANEL_COLUMNS, withPanel, expected);

open('left click on a player', page => page.click('Bob'), PANEL_COLUMNS.map(column => `${column}, events, card Bob`));
test('panel open, left click on the followed player opens his card', () => {
  assert.equal(withPanel('follow Ann, cursor').click('Ann').sight, 'follow Ann, cursor, events, card Ann');
});
open('left click beside players', page => page.click(), ['free, look', 'follow Ann, look', 'eyes Ann own, look', 'eyes Ann own, look']);
open('left drag', page => page.drag().send({ type: 'release' }), [
  'free, cursor, events', 'follow Ann, cursor, events', 'eyes Ann own, cursor, events', 'eyes Ann own, cursor, events',
]);
open('double click on a player', page => page.double('Bob'), [
  'follow Bob, cursor, events, card Bob', 'follow Bob, cursor, events, card Bob', 'eyes Bob, cursor, events, card Bob', 'eyes Bob own, cursor, events, card Bob',
]);
open('right click', page => page.press('Bob', 'right'), PANEL_COLUMNS.map(column => `${column}, events, menu Bob > menu at the arrow`));
open('wheel', page => page.send({ type: 'wheel', delta: 100, pixels: true }), [
  'free, cursor, events > speed -1', 'follow Ann, cursor, events > distance 1', 'eyes Ann, cursor, events', 'eyes Ann own, cursor, events',
]);
open('W A S D', page => page.send({ type: 'fly' }), PANEL_COLUMNS.map(() => 'free, look > fly'));
open('Shift, Ctrl, C', page => page.send({ type: 'height' }), PANEL_COLUMNS.map(column => `${column}, events`));
open('F', page => page.send({ type: 'view', view: 'follow', by: 'key' }), [
  'follow Ann, cursor, events', 'follow Ann, cursor, events > stays Ann', 'follow Ann, cursor, events', 'follow Ann, cursor, events',
]);
open('V', page => page.send({ type: 'view', view: 'eyes', by: 'key' }), [
  'eyes Ann, cursor, events', 'eyes Ann, cursor, events', 'eyes Ann, cursor, events > stays Ann', 'eyes Ann, cursor, events',
]);
open('Q and E', page => page.send({ type: 'neighbour', step: 1, by: 'key' }).send({ type: 'neighbour', step: -1, by: 'key' }), [
  'free, cursor, events > alone Ann, alone Ann', 'follow Ann, cursor, events > next, previous', 'eyes Ann, cursor, events > next, previous', 'eyes Ann own, cursor, events > next, previous',
]);
open('its own key', page => page.send({ type: 'panel', panel: 'events', by: 'key' }), PANEL_COLUMNS);
open('Tab', page => page.send({ type: 'panels' }), ['free, look', 'follow Ann, look', 'eyes Ann, cursor', 'eyes Ann own, look']);
open('Escape', page => page.send({ type: 'escape' }), PANEL_COLUMNS);

test('the row under the arrow counts for F, and V goes where the line at the top says', () => {
  const page = { camera: 'free', menu: null, row: 'Bob', aimed: null, watched: 'Ann', recorder: 'Ann' } as const;
  assert.equal(playerFor('follow', page), 'Bob');
  assert.equal(playerFor('eyes', page), 'Ann');
  assert.equal(playerFor('eyes', { ...page, menu: { steamId: 'Cid' } }), 'Cid');
});

// ---------------------- with a menu ----------------------

const menu = (column: Column = 'free, cursor'): Page => {
  const page = at(column).press('Bob', 'right').send({ type: 'release' });
  page.log = [];
  return page;
};

test('menu: Escape closes it and gives the mouse back', () => {
  assert.equal(menu('free, look').send({ type: 'escape' }).sight, 'free, look');
  assert.equal(menu().send({ type: 'escape' }).sight, 'free, cursor');
});
test('menu: a printed key works for the player of the menu', () => {
  assert.equal(menu('follow Ann, look').send({ type: 'view', view: 'follow', by: 'key' }).sight, 'follow Bob, look');
  assert.equal(menu('follow Ann, look').send({ type: 'view', view: 'eyes', by: 'key' }).sight, 'eyes Bob, cursor');
});
test('menu: any other key closes it and does its work', () => {
  assert.equal(menu('free, look').send({ type: 'key' }).sight, 'free, look');
  assert.equal(menu('follow Ann, cursor').send({ type: 'fly' }).sight, 'free, look');
});
test('menu: Tab closes it and brings the panels', () => {
  assert.equal(menu('free, look').send({ type: 'panels' }).sight, 'free, cursor, players');
  assert.equal(menu().send({ type: 'panels' }).sight, 'free, cursor, players');
});
test('menu: a left press beside it counts as a normal press', () => {
  const page = menu().send({ type: 'pressBeside', right: false });
  assert.equal(page.sight, 'free, cursor');
  assert.equal(page.click().sight, 'free, look');
});
test('menu from a locked mouse: a left press on a button leaves the arrow', () => {
  assert.equal(menu('free, look').send({ type: 'pressBeside', right: false }).sight, 'free, cursor');
});
test('menu: a right press beside it moves the menu, and the mouse still goes back', () => {
  const page = menu('free, look').send({ type: 'pressBeside', right: true }).press(null, 'right');
  assert.equal(page.sight, 'free, cursor, menu scene');
  assert.equal(page.closeMenu().sight, 'free, look');
});
test('menu: an entry that opens something keeps the arrow', () => {
  assert.equal(menu('free, look').closeMenu(true).sight, 'free, cursor');
});
test('menu: Player view from a locked mouse ends with the arrow, whatever comes first', () => {
  const first = menu('free, look').closeMenu();
  first.facts.camera = 'eyes';
  assert.equal(first.send({ type: 'cameraSet' }).sight, 'eyes Ann, cursor');
  const last = menu('free, look');
  last.facts.camera = 'eyes';
  assert.equal(last.send({ type: 'cameraSet' }).closeMenu().sight, 'eyes Ann, cursor');
});
test('menu of a row in a panel: closing it leaves the arrow', () => {
  const page = withPanel('free, cursor').send({ type: 'menuOpened' });
  assert.equal(page.closeMenu().sight, 'free, cursor, events');
});
test('sheet of all keys: Escape closes only the sheet, Tab and a click beside it close all', () => {
  const sheet = (): Page => {
    const page = withPanel('free, cursor');
    page.facts.shown = { ...page.facts.shown, find: true };
    return page;
  };
  assert.equal(sheet().send({ type: 'escape' }).sight, 'free, cursor, events');
  assert.equal(sheet().send({ type: 'panels' }).sight, 'free, look');
  assert.equal(sheet().click().sight, 'free, look');
});

// ---------------------- cases that hid dead clicks ----------------------

test('a click that brings the window back does nothing else', () => {
  const page = at('free, cursor').send({ type: 'blur' }).wait(5000).send({ type: 'focus' }).wait(60).click();
  assert.equal(page.sight, 'free, cursor');
  assert.equal(page.press(null, 'right').send({ type: 'release' }).sight, 'free, cursor');
  assert.equal(page.wait(200).click().sight, 'free, look');
});
test('the first press after a demo opened looks, although the window just got its focus', () => {
  assert.equal(new Page().send({ type: 'demo' }).send({ type: 'focus' }).click().sight, 'free, look');
});
test('a lock that arrives too late goes back', () => {
  const page = at('free, cursor');
  page.grants = false;
  page.click().send({ type: 'panels' });
  assert.deepEqual(page.log.filter(entry => entry === 'release'), []);
  page.send({ type: 'locked' });
  assert.equal(page.sight, 'free, cursor, players');
  assert.deepEqual(page.log.filter(entry => entry === 'release'), ['release']);
});

/** The browser took the mouse by Escape. */
const escaped = (column: Column): Page => {
  const page = at(column).send({ type: 'unlocked' });
  page.requests = [];
  page.log = [];
  return page;
};

test('Escape and a click after 0.2 s: the mouse turns at once, and one request comes after 1.3 s', () => {
  const page = escaped('free, look');
  assert.equal(page.sight, 'free, cursor');
  const from = page.now;
  page.wait(200).click();
  assert.equal(page.sight, 'free, look');
  page.send({ type: 'move', dx: 7, dy: 0 }).wait(600);
  assert.deepEqual(page.requests, []);
  assert.ok(page.log.includes('turn 7 0'));
  page.wait(420);
  assert.deepEqual(page.requests, [from + 1300]);
  assert.equal(page.state.locked, true);
  page.wait(5000);
  assert.equal(page.requests.length, 1);
});
test('Escape, a click, and Tab after 0.5 s: no request', () => {
  const page = escaped('free, look').wait(200).click().wait(300).send({ type: 'panels' }).wait(3000);
  assert.equal(page.sight, 'free, cursor, players');
  assert.deepEqual(page.requests, []);
});
test('Escape and W after 0.2 s fly and turn at once', () => {
  const page = escaped('follow Ann, look').wait(200).send({ type: 'fly' }).send({ type: 'move', dx: 7, dy: 0 });
  assert.equal(page.sight, 'free, look');
  assert.deepEqual(page.log, ['fly', 'turn 7 0']);
});
test('the one request fails: the arrow comes back with a message, and the next click works', () => {
  const page = escaped('free, look').wait(200).click();
  page.grants = false;
  page.wait(1200).send({ type: 'refused' }).send({ type: 'refused' });
  assert.equal(page.sight, 'free, cursor');
  assert.deepEqual(page.log.filter(entry => entry === 'again'), ['again']);
  assert.equal(page.wait(50).click().sight, 'free, look');
});
test('the arrow leaves the window: only the stand-in ends', () => {
  assert.equal(escaped('free, look').wait(200).click().send({ type: 'leave' }).sight, 'free, cursor');
  assert.equal(at('free, look').send({ type: 'leave' }).sight, 'free, look');
});
test('Escape ends the stand-in too, but not in the moment that freed the mouse', () => {
  const page = escaped('free, look');
  page.facts.shown = { ...NO_PANELS, events: true };
  assert.equal(page.wait(100).send({ type: 'escape' }).sight, 'free, cursor, events');
  page.facts.shown = NO_PANELS;
  assert.equal(page.wait(200).click().wait(100).send({ type: 'escape' }).sight, 'free, cursor');
});
test('W held, then a panel: the flight stops', () => {
  const page = at('free, look').send({ type: 'fly' }).send({ type: 'panel', panel: 'events', by: 'key' });
  assert.equal(page.sight, 'free, cursor, events');
  assert.ok(page.log.includes('stopFlight'));
});
test('the left button is down and V comes: the drag is over', () => {
  const page = at('follow Ann, cursor').drag().send({ type: 'view', view: 'eyes', by: 'key' });
  assert.equal(page.sight, 'eyes Ann, cursor');
  page.log = [];
  page.send({ type: 'move', dx: 50, dy: 0 }).send({ type: 'release' });
  assert.equal(page.sight, 'eyes Ann, cursor');
  assert.deepEqual(page.log, ['point']);
});
test('two buttons together: only the first counts', () => {
  assert.equal(at('free, cursor').press().press('Bob', 'right').send({ type: 'release' }).sight, 'free, look');
});
test('the clean picture ends before something opens', () => {
  const clean = (): Page => {
    const page = at('free, look').send({ type: 'cleanPicture' });
    assert.equal(page.sight, 'free, look, clean');
    return page;
  };
  assert.equal(clean().send({ type: 'panels' }).sight, 'free, cursor, players');
  for (const panel of ['events', 'settings', 'find'] as const) assert.equal(clean().send({ type: 'panel', panel, by: 'key' }).sight, `free, cursor, ${panel}`);
  assert.equal(clean().press('Bob', 'right').sight, 'free, cursor, menu Bob');
  assert.equal(clean().click('Bob').sight, 'free, look, info Bob');
  assert.equal(clean().click().sight, 'free, look, clean');
  assert.equal(clean().send({ type: 'fly' }).sight, 'free, look, clean');
  assert.equal(clean().send({ type: 'view', view: 'follow', by: 'key' }).sight, 'follow Ann, look, clean');
  assert.equal(clean().send({ type: 'cleanPicture' }).sight, 'free, look');
  assert.equal(withPanel('free, cursor').send({ type: 'cleanPicture' }).sight, 'free, cursor, clean');
});
test('nobody is there yet: W does nothing', () => {
  const page = at('eyes Ann, cursor');
  page.facts.starting = true;
  assert.equal(page.send({ type: 'fly' }).sight, 'eyes Ann, cursor');
  assert.deepEqual(page.log, []);
});
test('the card of a locked mouse stays through keys and wheel, and becomes a panel with the arrow', () => {
  const informed = (): Page => at('follow Ann, look').click('Bob').wait(1000);
  assert.equal(informed().send({ type: 'fly' }).sight, 'free, look, info Bob');
  assert.equal(informed().send({ type: 'wheel', delta: 100, pixels: true }).sight, 'follow Ann, look, info Bob');
  assert.equal(informed().send({ type: 'view', view: 'follow', by: 'key' }).sight, 'follow Ann, look, info Bob');
  assert.equal(informed().send({ type: 'neighbour', step: 1, by: 'key' }).sight, 'follow Ann, look, info Bob');
  assert.equal(informed().send({ type: 'view', view: 'eyes', by: 'key' }).sight, 'eyes Ann, cursor, card Bob');
  assert.equal(informed().send({ type: 'panels' }).sight, 'follow Ann, cursor, players, card Bob');
  assert.equal(informed().send({ type: 'unlocked' }).sight, 'follow Ann, cursor, card Bob');
  assert.equal(informed().press(null, 'right').closeMenu().sight, 'follow Ann, look, info Bob');
  assert.equal(informed().click('Cid').sight, 'follow Ann, look, info Cid');
  assert.equal(informed().click().sight, 'follow Ann, look');
  assert.equal(informed().click('Ann').sight, 'follow Ann, look', 'the followed player counts as nobody');
});
test('a pinned panel and a locked mouse: Tab brings arrow and panels', () => {
  const page = at('free, look').send({ type: 'panels' });
  assert.equal(page.sight, 'free, cursor, players');
});
test('a search field has the keys: Tab takes the panels away', () => {
  assert.equal(withPanel('free, cursor').send({ type: 'panels' }).sight, 'free, look');
});

// ---------------------- click, drag, double click, wheel ----------------------

test('click or drag: only far and long is a drag', () => {
  const pressed = (px: number, ms: number): string => at('free, cursor').press().wait(ms).send({ type: 'move', dx: px, dy: 0 }).send({ type: 'release' }).sight;
  assert.equal(pressed(12, 120), 'free, look');
  assert.equal(pressed(0, 300), 'free, look');
  assert.equal(pressed(60, 600), 'free, cursor');
});
test('a drag turns from 8 px on and counts them too', () => {
  const page = at('free, cursor').press();
  for (const dx of [5, 3, 2, 4]) page.send({ type: 'move', dx, dy: 0 });
  assert.deepEqual(page.log, ['turn 10 0', 'turn 4 0']);
  assert.equal(page.state.hand, 'held');
});
test('a drag that comes back to its start is still a drag', () => {
  const page = at('free, cursor').press().wait(200).send({ type: 'move', dx: 60, dy: 0 }).wait(200).send({ type: 'move', dx: -60, dy: 0 }).send({ type: 'release' });
  assert.equal(page.sight, 'free, cursor');
});
test('double click: the first press counts, and no card is left', () => {
  assert.equal(at('free, cursor').double('Bob').sight, 'follow Bob, look');
  assert.equal(at('free, cursor').double('Bob', 'Cid').sight, 'follow Bob, look', 'Cid stands at the crosshair after the lock');
  assert.equal(at('free, cursor').double(null, 'Cid').sight, 'free, look');
  assert.equal(at('free, look').double('Bob', null).sight, 'follow Bob, look');
  const other = at('free, look').click('Cid').wait(1000).double('Bob');
  assert.equal(other.sight, 'follow Bob, look, info Cid', 'the card from before is back');
});
test('double click: another player at the second press is a new click, when the first did not take the mouse', () => {
  assert.equal(at('free, look').double('Bob', 'Cid').sight, 'free, look, info Cid');
  assert.equal(at('free, look').double(null, 'Cid').sight, 'free, look, info Cid');
  assert.equal(withPanel('free, cursor').double('Bob', 'Cid').sight, 'free, cursor, events, card Cid');
});
test('two slow clicks are no double click, from press to press', () => {
  const page = at('free, look').press('Bob').wait(100).send({ type: 'release' }).wait(401).click('Bob');
  assert.equal(page.sight, 'free, look, info Bob');
  assert.equal(at('free, look').press('Bob').wait(100).send({ type: 'release' }).wait(400).click('Bob').sight, 'follow Bob, look');
});
test('wheel: a notch is 100 px, or one step of a mouse without pixels', () => {
  const sum = (deltas: readonly [delta: number, wait: number][], pixels = true): number => {
    let wheel = { at: -Infinity, sum: 0 }, total = 0, now = 0;
    for (const [delta, wait] of deltas) {
      const result = notches(wheel, delta, pixels, now += wait);
      wheel = result.wheel;
      total += result.steps;
    }
    return total;
  };
  const many = (count: number, delta: number, wait = 16): [number, number][] => Array.from({ length: count }, () => [delta, wait]);
  assert.equal(sum(many(1, 100)), 1);
  assert.equal(sum(many(10, 10)), 1);
  assert.equal(sum([...many(3, 10), [0, 300], ...many(8, 10)]), 0);
  assert.equal(sum([...many(9, 10), [-10, 16], ...many(2, 10)]), 0, 'another direction starts anew');
  assert.equal(sum(many(1, -240)), -2);
  assert.equal(sum(many(2, 3), false), 2);
});

// ---------------------- which player a key takes ----------------------

const key = (view: 'follow' | 'eyes') => ({ type: 'view', view, by: 'key' }) as const;

test('F takes the highlighted player only in the free camera, and V never', () => {
  const free = at('free, look');
  free.facts.aimed = 'Bob';
  assert.equal(free.send(key('follow')).sight, 'follow Bob, look');
  const eyes = at('free, look');
  eyes.facts.aimed = 'Bob';
  assert.equal(eyes.send(key('eyes')).sight, 'eyes Ann, cursor');
  const follow = at('follow Ann, look');
  follow.facts.aimed = 'Bob';
  assert.equal(follow.send(key('follow')).sight, 'follow Ann, look');
  assert.deepEqual(follow.log, ['double Bob']);
});
test('the row under the arrow counts in every camera, an open card never', () => {
  for (const column of ['free, cursor', 'follow Ann, cursor', 'eyes Ann, cursor'] as const) {
    const page = withPanel(column);
    page.facts.row = 'Bob';
    page.facts.card = 'Cid';
    assert.equal(page.send(key('follow')).sight, 'follow Bob, cursor, events, card Cid');
  }
  const card = withPanel('free, cursor');
  card.facts.card = 'Cid';
  assert.equal(card.send(key('eyes')).sight, 'eyes Ann, cursor, events, card Cid');
});
test('without a last player the keys take the recorder, and without him nobody', () => {
  const page = at('free, look');
  page.facts.watched = null;
  assert.equal(page.send(key('follow')).sight, 'follow Ann, look');
  const nobody = at('free, cursor');
  nobody.facts.watched = nobody.facts.recorder = null;
  assert.equal(nobody.send(key('follow')).sight, 'free, cursor');
  assert.deepEqual(nobody.log, ['nobody']);
});
test('a click on a camera button leaves the arrow', () => {
  assert.equal(at('free, cursor').send({ type: 'view', view: 'follow', by: 'click' }).sight, 'follow Ann, cursor');
  assert.equal(at('eyes Ann own, cursor').send({ type: 'view', view: 'free', by: 'click' }).sight, 'free, cursor');
  assert.equal(at('free, cursor').send({ type: 'panels', by: 'click' }).send({ type: 'panels', by: 'click' }).sight, 'free, cursor');
});
test('a held E steps four times in a second', () => {
  const page = at('follow Ann, look').send({ type: 'neighbour', step: 1, by: 'key' });
  for (let i = 0; i < 60; i++) page.wait(1000 / 60).send({ type: 'neighbour', step: 1, by: 'key', repeat: true });
  assert.ok(page.log.length >= 4 && page.log.length <= 5, String(page.log.length));
});
test('another panel stays open: the key of the first one leaves the arrow', () => {
  const page = at('free, look').send({ type: 'panel', panel: 'events', by: 'key' }).send({ type: 'panel', panel: 'players', by: 'click' });
  assert.equal(page.send({ type: 'panel', panel: 'events', by: 'key' }).sight, 'free, cursor, players');
});
test('Escape in a menu gives the mouse back when the key is up, because its end would take the mouse again', () => {
  const page = menu('free, look').send({ type: 'escape' });
  const asked = page.requests.length;
  assert.equal(page.sight, 'free, look');
  page.wait(80).send({ type: 'move', dx: 5, dy: 0 });
  assert.equal(page.requests.length, asked, 'the hidden arrow turns the camera');
  page.send({ type: 'escapeUp' }).wait(0);
  assert.equal(page.requests.length, asked + 1);
  assert.equal(page.state.locked, true);
  page.send({ type: 'escapeUp' }).wait(2000);
  assert.equal(page.requests.length, asked + 1);
});
test('a press whose end the browser never told does nothing', () => {
  const page = at('free, cursor').press().wait(80).send({ type: 'release', lost: true });
  assert.equal(page.sight, 'free, cursor');
  assert.equal(at('free, cursor').drag().send({ type: 'release', lost: true }).sight, 'free, cursor');
  assert.equal(page.click().sight, 'free, look', 'the next press counts');
});
