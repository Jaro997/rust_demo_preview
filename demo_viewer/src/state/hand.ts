// The hand of the user: who has the mouse, and what a press, a key, or a button does.
// One function decides everything, and it knows neither the page nor the browser. The
// page tells it what happened and carries out the actions that come back.

import type { Panel } from './panels.ts';
import type { CameraMode } from './store.ts';

/** `cursor`: the arrow points. `held`: the left button is down and turns the camera.
 * `look`: the mouse is locked, or stands in for a lock, and turns the camera. */
export type Hand = 'cursor' | 'held' | 'look';

/** Direction in player view: that of the player, or that of the user. */
export type Aim = 'his' | 'own';

/** `by` tells a key from a click on a button: a click never takes the arrow away. */
export type HandInput =
  | { type: 'view'; view: CameraMode; by: 'key' | 'click' }
  | { type: 'neighbour'; step: 1 | -1; by: 'key' | 'click'; repeat?: boolean }
  /** The key Tab, or a button that does the same. */
  | { type: 'panels'; by?: 'key' | 'click' }
  | { type: 'panel'; panel: Panel; by: 'key' | 'click' }
  | { type: 'escape' }
  | { type: 'escapeUp' }
  | { type: 'cleanPicture' }
  /** A menu is open. The mouse goes back to the scene when it closes, unless the chosen
   * entry opened something. */
  | { type: 'menuOpened' }
  | { type: 'menuClosed'; keepCursor: boolean }
  /** W, A, S, or D went down. */
  | { type: 'fly' }
  /** A key for up or down went down. */
  | { type: 'height' }
  /** Any other key that does something. */
  | { type: 'key' }
  /** A button went down in the picture, at this player. */
  | { type: 'press'; button: 'left' | 'right'; steamId: string | null }
  /** `lost`: the browser never told where the press ended. */
  | { type: 'release'; lost?: boolean }
  | { type: 'move'; dx: number; dy: number }
  /** A button went down beside the open menu. */
  | { type: 'pressBeside'; right: boolean }
  /** The arrow left the window. */
  | { type: 'leave' }
  | { type: 'wheel'; delta: number; pixels: boolean }
  /** The browser gave the mouse, took it, or refused it. */
  | { type: 'locked' }
  | { type: 'unlocked' }
  | { type: 'refused' }
  /** The time of `askAt` has come. */
  | { type: 'waited' }
  | { type: 'blur' }
  | { type: 'focus' }
  /** Something else chose the camera or the player. */
  | { type: 'cameraSet' }
  /** Another demo opens. */
  | { type: 'demo' };

export type HandAction =
  | { type: 'lock' }
  | { type: 'release' }
  | { type: 'turn'; dx: number; dy: number }
  /** The free arrow moved. */
  | { type: 'point' }
  /** The held keys move the free camera from now on. */
  | { type: 'fly' }
  /** The camera stands still until the keys count again. */
  | { type: 'stopFlight' }
  | { type: 'openPanels' }
  | { type: 'openPanel'; panel: Panel }
  | { type: 'closePanel'; panel: Panel }
  /** `teach`: a click did it, so say how they come back. */
  | { type: 'closePanels'; teach: boolean }
  | { type: 'card'; steamId: string | null; informs: boolean }
  | { type: 'cardInforms'; on: boolean }
  | { type: 'openMenu'; steamId: string | null; locked: boolean }
  | { type: 'closeMenu' }
  | { type: 'view'; view: 'follow' | 'eyes'; steamId: string }
  | { type: 'freeCamera' }
  /** Another player in the present view and direction. */
  | { type: 'watch'; steamId: string }
  | { type: 'neighbour'; step: 1 | -1 }
  | { type: 'speed'; steps: number }
  | { type: 'distance'; steps: number }
  | { type: 'cleanPicture'; on: boolean }
  /** The buttons at the edge come for a moment. */
  | { type: 'showButtons' }
  | { type: 'tell'; what: Tell; steamId: string | null };

/** `stays`: the view is there already. `double`: how to follow somebody else. `alone`:
 * the free camera has no other player. */
export type Tell = 'stays' | 'double' | 'nobody' | 'again' | 'alone';

/** What the page shows at the moment of the input. */
export interface PageState {
  /** Time in milliseconds. */
  readonly now: number;
  /** A demo is open. */
  readonly ready: boolean;
  /** Nobody is there yet. */
  readonly starting: boolean;
  readonly camera: CameraMode;
  /** Player that the camera watches, or watched last. */
  readonly watched: string | null;
  readonly recorder: string | null;
  /** The highlighted player. */
  readonly aimed: string | null;
  /** Player of the row under the visible arrow. */
  readonly row: string | null;
  /** Panels that are open, and if one of them takes clicks. */
  readonly shown: Readonly<Record<Panel, boolean>>;
  readonly open: boolean;
  /** Player of the open card. */
  readonly card: string | null;
  readonly menu: { readonly steamId: string | null } | null;
  /** Everything over the picture is hidden. */
  readonly clean: boolean;
}

interface Press {
  button: 'left' | 'right';
  at: number;
  steamId: string | null;
  /** Direction in player view before the press. */
  aim: Aim;
  dx: number;
  dy: number;
  /** It left the place of the press, so it turns the camera. */
  far: boolean;
  /** It has done its work, so the release does nothing. */
  done: boolean;
}

/** A click that can become a double click, with what it has changed. */
interface Tap {
  at: number;
  steamId: string | null;
  /** It took the mouse. */
  took: boolean;
  aim: Aim;
  card: string | null;
}

interface Wheel { at: number; sum: number }

export interface HandState {
  hand: Hand;
  aim: Aim;
  /** The lock is there. Without it, `look` reads the moves of the hidden arrow. */
  locked: boolean;
  /** Time of the one request that waits, or null. Infinity: it waits for the end of the
   * key Escape, which would take the mouse again. */
  askAt: number | null;
  escapeDown: boolean;
  /** Until then the browser refuses the mouse, and each request makes it wait longer. */
  refusedUntil: number;
  /** The browser took the mouse at this time. */
  freedAt: number;
  /** The open menu has interrupted a look. */
  resume: boolean;
  /** The menu moves to another place and keeps that. */
  moved: boolean;
  /** A key opened a panel while the mouse was locked. */
  lent: boolean;
  press: Press | null;
  tap: Tap | null;
  wheel: Wheel;
  steppedAt: number;
  blurred: boolean;
  focusedAt: number;
}

export function initialHand(): HandState {
  return {
    hand: 'cursor', aim: 'his', locked: false, askAt: null, escapeDown: false, refusedUntil: -Infinity, freedAt: -Infinity,
    resume: false, moved: false, lent: false, press: null, tap: null, wheel: { at: -Infinity, sum: 0 },
    steppedAt: -Infinity, blurred: false, focusedAt: -Infinity,
  };
}

/** After Escape, Chrome refuses the mouse for about 1.25 s. */
const REFUSED_MS = 1300;
/** An Escape this soon after the browser took the mouse is the one that did it. */
const ESCAPE_GRACE_MS = 250;
/** A press this soon after the window came back only brought it back. */
const FOCUS_MS = 200;
/** Longest time between the two presses of a double click. */
const DOUBLE_MS = 500;
/** A drag is longer than both. Every other press is a click. */
const DRAG_PX = 8, DRAG_MS = 250;
/** Time between two players while the key is held. */
const REPEAT_MS = 250;
/** One notch of the wheel, and the pause that forgets a part of one. */
const NOTCH_PX = 100, NOTCH_MS = 200;

const PANELS: readonly Panel[] = ['players', 'events', 'settings', 'find'];

/** One input on its way. `open` and `card` follow what the actions change. */
interface Step {
  readonly state: HandState;
  readonly page: PageState;
  readonly actions: HandAction[];
  open: boolean;
  card: string | null;
}

export function next(before: HandState, input: HandInput, page: PageState): { state: HandState; actions: HandAction[] } {
  const step: Step = { state: { ...before }, page, actions: [], open: page.open, card: page.card };
  run(step, input);
  settle(step, before.hand === 'look');
  return { state: step.state, actions: step.actions };
}

function run(step: Step, input: HandInput): void {
  const { state, page, actions } = step;
  switch (input.type) {
    case 'view': return view(step, input.view, input.by === 'key');
    case 'neighbour': return neighbour(step, input.step, input.repeat ?? false);
    case 'panels': return togglePanels(step, input.by !== 'click');
    case 'panel': return togglePanel(step, input.panel, input.by === 'key');
    case 'escape':
      state.escapeDown = true;
      return escape(step);
    case 'escapeUp':
      state.escapeDown = false;
      if (state.askAt === Infinity) state.askAt = Math.max(page.now, state.refusedUntil);
      return;
    case 'cleanPicture': return toggleClean(step);
    case 'menuOpened': return menuOpened(step);
    case 'menuClosed': return menuClosed(step, input.keepCursor);
    case 'fly': return fly(step);
    case 'height':
      keyDown(step);
      if (page.camera === 'free' && !step.open) actions.push({ type: 'fly' });
      return;
    case 'key': return keyDown(step);
    case 'press': return press(step, input.button, input.steamId);
    case 'release': return release(step, input.lost ?? false);
    case 'move': return move(step, input.dx, input.dy);
    case 'pressBeside':
      state.moved = input.right && state.resume;
      state.resume = false;
      actions.push({ type: 'closeMenu' });
      return;
    case 'leave':
      if (state.askAt !== null) state.hand = 'cursor';
      return;
    case 'wheel': return wheel(step, input.delta, input.pixels);
    case 'locked':
      if (state.hand === 'look') state.locked = true;
      else actions.push({ type: 'release' });
      return;
    case 'unlocked': return unlocked(step);
    case 'refused': return refused(step);
    case 'waited':
      state.askAt = null;
      if (state.hand === 'look' && !state.locked) actions.push({ type: 'lock' });
      return;
    case 'blur':
      Object.assign(state, { hand: 'cursor', resume: false, lent: false, press: null, tap: null, escapeDown: false, blurred: true });
      actions.push({ type: 'stopFlight' });
      return;
    case 'focus':
      if (state.blurred) state.focusedAt = page.now;
      state.blurred = false;
      return;
    case 'cameraSet':
      endDrag(state);
      state.aim = 'his';
      if (page.camera === 'eyes') state.hand = 'cursor';
      return;
    case 'demo':
      Object.assign(state, { hand: 'cursor', aim: 'his', resume: false, lent: false, press: null, tap: null });
      actions.push({ type: 'stopFlight' });
  }
}

/** The lock and the card follow the hand. */
function settle(step: Step, before: boolean): void {
  const { state, page, actions } = step;
  const look = state.hand === 'look';
  if (look === before) return;
  const changes: HandAction[] = [];
  if (look) {
    state.resume = state.lent = false;
    if (state.escapeDown) state.askAt = Infinity;
    else if (page.now < state.refusedUntil) state.askAt = state.refusedUntil;
    else changes.push({ type: 'lock' });
  } else {
    if (state.locked) changes.push({ type: 'release' });
    state.locked = false;
    state.askAt = null;
  }
  if (step.card !== null) changes.push({ type: 'cardInforms', on: look });
  actions.unshift(...changes);
}

// ---------------------- parts that many inputs share ----------------------

/** The camera shows what the player saw, and the mouse turns nothing there. */
const recorded = ({ state, page }: Step): boolean => page.camera === 'eyes' && state.aim === 'his';

function endDrag(state: HandState): void {
  if (state.press) state.press = { ...state.press, done: true };
  if (state.hand === 'held') state.hand = 'cursor';
}

/** A key ends a drag and closes the menu, and then does its own work. */
function keyDown(step: Step): void {
  const { state, page, actions } = step;
  endDrag(state);
  state.tap = null;
  if (!page.menu) return;
  actions.push({ type: 'closeMenu' });
  if (state.resume && !recorded(step)) state.hand = 'look';
  state.resume = false;
}

function closePanels(step: Step, teach = false): void {
  if (!step.open) return;
  step.actions.push({ type: 'closePanels', teach });
  step.open = false;
  step.card = null;
  step.state.lent = false;
}

/** Whatever opens something ends the clean picture. */
function endClean({ page, actions }: Step): void {
  if (page.clean) actions.push({ type: 'cleanPicture', on: false });
}

// ---------------------- keys and buttons ----------------------

/** The player whom a menu or a row names. V goes where the line at the top says, so the
 * row under the arrow counts only for F. */
function namedFor(view: CameraMode, { menu, row }: Pick<PageState, 'menu' | 'row'>): string | null {
  return menu?.steamId ?? (view === 'follow' ? row : null);
}

/** The player that F and V take: the named one, then the watched one. Only F takes a player
 * whom one points at, and only in the free camera, so that no key ends at a stranger. */
export function playerFor(view: 'follow' | 'eyes', page: Pick<PageState, 'camera' | 'menu' | 'row' | 'aimed' | 'watched' | 'recorder'>): string | null {
  const named = namedFor(view, page);
  if (named !== null) return named;
  const pointed = view === 'follow' && page.camera === 'free' ? page.aimed : null;
  return pointed ?? page.watched ?? page.recorder;
}

function view(step: Step, wanted: CameraMode, byKey: boolean): void {
  const { state, page, actions } = step;
  const steamId = wanted === 'free' ? null : playerFor(wanted, page);
  const named = namedFor(wanted, page);
  keyDown(step);
  if (wanted === 'free') {
    if (page.camera !== 'free') actions.push({ type: 'freeCamera' });
    state.aim = 'his';
    return;
  }
  if (steamId === null) { actions.push({ type: 'tell', what: 'nobody', steamId }); return; }
  const there = page.camera === wanted && steamId === page.watched && (wanted === 'follow' || state.aim === 'his');
  if (!there) actions.push({ type: 'view', view: wanted, steamId });
  else if (wanted === 'follow' && named === null && page.aimed !== null && page.aimed !== steamId) actions.push({ type: 'tell', what: 'double', steamId: page.aimed });
  else actions.push({ type: 'tell', what: 'stays', steamId });
  state.aim = 'his';
  if (wanted === 'eyes') state.hand = 'cursor';
  else if (byKey && !step.open) state.hand = 'look';
}

function neighbour(step: Step, by: 1 | -1, repeat: boolean): void {
  const { state, page, actions } = step;
  if (repeat && page.now - state.steppedAt < REPEAT_MS) return;
  keyDown(step);
  if (page.starting) return;
  if (page.camera === 'free') {
    if (!repeat) actions.push({ type: 'tell', what: 'alone', steamId: page.watched ?? page.recorder });
    return;
  }
  state.steppedAt = page.now;
  actions.push({ type: 'neighbour', step: by });
}

function fly(step: Step): void {
  const { state, page, actions } = step;
  if (!page.ready || page.starting) return;
  keyDown(step);
  closePanels(step);
  if (page.camera !== 'free') actions.push({ type: 'freeCamera' });
  state.aim = 'his';
  state.hand = 'look';
  actions.push({ type: 'fly' });
}

function togglePanels(step: Step, byKey: boolean): void {
  const { state, actions } = step;
  keyDown(step);
  endClean(step);
  if (state.hand !== 'look' && step.open) {
    closePanels(step);
    if (byKey && !recorded(step)) state.hand = 'look';
    return;
  }
  state.hand = 'cursor';
  actions.push({ type: 'stopFlight' }, { type: 'openPanels' });
}

function togglePanel(step: Step, panel: Panel, byKey: boolean): void {
  const { state, page, actions } = step;
  keyDown(step);
  if (page.shown[panel]) {
    actions.push({ type: 'closePanel', panel });
    // The mouse was locked before the key opened it.
    if (byKey && state.lent && !PANELS.some(other => other !== panel && page.shown[other])) state.hand = 'look';
    return;
  }
  endClean(step);
  if (state.hand === 'look') state.lent = byKey;
  state.hand = 'cursor';
  actions.push({ type: 'stopFlight' }, { type: 'openPanel', panel });
}

function toggleClean(step: Step): void {
  const { page, actions } = step;
  keyDown(step);
  if (!page.clean) closePanels(step);
  actions.push({ type: 'cleanPicture', on: !page.clean });
}

/** One step back for each press. It never changes the camera. */
function escape(step: Step): void {
  const { state, page, actions } = step;
  if (page.now - state.freedAt < ESCAPE_GRACE_MS) return;
  if (page.menu) { keyDown(step); return; }
  const looked = state.hand === 'look';
  keyDown(step);
  if (looked) {
    state.hand = 'cursor';
    actions.push({ type: 'showButtons' });
  } else if (page.shown.find) actions.push({ type: 'closePanel', panel: 'find' });
  else if (step.open) closePanels(step);
  else if (page.clean) actions.push({ type: 'cleanPicture', on: false });
  else actions.push({ type: 'showButtons' });
}

function menuOpened(step: Step): void {
  const { state, actions } = step;
  state.resume ||= state.moved || state.hand === 'look';
  state.moved = false;
  endDrag(state);
  state.hand = 'cursor';
  actions.push({ type: 'stopFlight' }, { type: 'showButtons' });
}

function menuClosed(step: Step, keepCursor: boolean): void {
  const { state } = step;
  if (state.resume && !keepCursor && !recorded(step)) state.hand = 'look';
  state.resume = false;
}

// ---------------------- mouse ----------------------

function press(step: Step, button: 'left' | 'right', steamId: string | null): void {
  const { state, page } = step;
  if (state.press) return;
  const { tap } = state;
  state.tap = null;
  const now: Press = { button, at: page.now, steamId, aim: state.aim, dx: 0, dy: 0, far: false, done: true };
  state.press = now;
  if (!page.ready || page.now - state.focusedAt < FOCUS_MS) return;
  if (button === 'right') { rightPress(step, steamId); return; }
  if (tap && page.now - tap.at <= DOUBLE_MS && (tap.took || steamId === null || steamId === tap.steamId)) { double(step, tap); return; }
  if (state.hand === 'look') lockedClick(step, now);
  else now.done = false;
}

function rightPress(step: Step, steamId: string | null): void {
  const { state, actions } = step;
  const locked = state.hand === 'look';
  state.resume = locked || state.moved;
  state.moved = false;
  state.hand = 'cursor';
  endClean(step);
  actions.push({ type: 'openMenu', steamId, locked });
}

function move(step: Step, dx: number, dy: number): void {
  const { state, page, actions } = step;
  if (state.hand === 'look') { actions.push({ type: 'turn', dx, dy }); return; }
  const { press } = state;
  if (!press || press.done) { actions.push({ type: 'point' }); return; }
  const moved: Press = { ...press, dx: press.dx + dx, dy: press.dy + dy };
  state.press = moved;
  if (press.far) { actions.push({ type: 'turn', dx, dy }); return; }
  if (Math.hypot(moved.dx, moved.dy) <= DRAG_PX) return;
  moved.far = true;
  state.hand = 'held';
  if (page.camera === 'eyes') state.aim = 'own';
  actions.push({ type: 'turn', dx: moved.dx, dy: moved.dy });
}

function release(step: Step, lost: boolean): void {
  const { state, page } = step;
  const { press } = state;
  state.press = null;
  if (!press || press.done) return;
  if (lost || (press.far && page.now - press.at > DRAG_MS)) state.hand = 'cursor';
  else freeClick(step, press);
}

function freeClick(step: Step, { at, steamId, aim }: Press): void {
  const { state, page, actions } = step;
  const opens = step.open && steamId !== null;
  state.tap = { at, steamId, took: !opens, aim, card: step.card };
  if (opens) {
    state.hand = 'cursor';
    actions.push({ type: 'card', steamId, informs: false });
    return;
  }
  closePanels(step, true);
  if (page.camera === 'eyes') state.aim = 'own';
  state.hand = 'look';
}

function lockedClick(step: Step, { at, steamId, aim }: Press): void {
  const { state, page, actions, card } = step;
  // The followed player always stands at the crosshair.
  const hit = page.camera === 'follow' && steamId === page.watched ? null : steamId;
  state.tap = { at, steamId: hit, took: false, aim, card };
  if (hit === null && card === null) return;
  if (hit !== null) endClean(step);
  actions.push({ type: 'card', steamId: hit, informs: hit !== null });
}

/** The player of the first press counts, whoever is there at the second one. */
function double(step: Step, tap: Tap): void {
  const { state, page, actions } = step;
  if (tap.steamId === null) return;
  if (!tap.took && state.hand === 'look') actions.push({ type: 'card', steamId: tap.card, informs: tap.card !== null });
  if (page.camera === 'eyes') state.aim = tap.aim;
  if (recorded(step)) state.hand = 'cursor';
  actions.push({ type: 'watch', steamId: tap.steamId });
}

/** Whole notches in a sum of small steps. */
export function notches(before: Wheel, delta: number, pixels: boolean, now: number): { wheel: Wheel; steps: number } {
  if (!pixels) return { wheel: { at: now, sum: 0 }, steps: Math.sign(delta) };
  const goesOn = now - before.at <= NOTCH_MS && before.sum * delta >= 0;
  const sum = (goesOn ? before.sum : 0) + delta;
  const steps = Math.trunc(sum / NOTCH_PX);
  return { wheel: { at: now, sum: sum - steps * NOTCH_PX }, steps };
}

function wheel(step: Step, delta: number, pixels: boolean): void {
  const { state, page, actions } = step;
  const { wheel, steps } = notches(state.wheel, delta, pixels, page.now);
  state.wheel = wheel;
  if (steps === 0 || page.camera === 'eyes') return;
  actions.push(page.camera === 'free' ? { type: 'speed', steps: -steps } : { type: 'distance', steps });
}

// ---------------------- lock ----------------------

/** Escape took the mouse. The page gets no key for it. */
function unlocked(step: Step): void {
  const { state, page, actions } = step;
  if (!state.locked) return;
  state.locked = false;
  state.freedAt = page.now;
  state.refusedUntil = page.now + REFUSED_MS;
  state.hand = 'cursor';
  actions.push({ type: 'showButtons' });
}

function refused(step: Step): void {
  const { state, page, actions } = step;
  if (state.hand !== 'look' || state.locked || state.askAt !== null) return;
  state.refusedUntil = page.now + REFUSED_MS;
  state.hand = 'cursor';
  actions.push({ type: 'tell', what: 'again', steamId: null });
}
