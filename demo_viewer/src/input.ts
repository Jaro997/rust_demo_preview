// Keys and mouse of the page. This file only translates: `state/hand.ts` decides what a key
// or a click means, and what it decides is carried out here.

import type { ReplayUI } from './state/replayUi.ts';
import type { ReplayScene } from './scene/replayScene.ts';
import { FLY_KEYS, HEIGHT_KEYS, wheelSpeed } from './scene/camera.ts';
import { aim } from './state/aim.ts';
import { commandFor, keyText } from './state/commands/index.ts';
import { DistanceMemory, storedDistance } from './state/followDistance.ts';
import { initialHand, next, type HandAction, type HandInput, type PageState, type Tell } from './state/hand.ts';
import { inAppWindow, moveCursor } from './state/host.ts';
import { changesCamera } from './state/jump.ts';
import { anyPanelOpen, closePanel, closePanels, openPanel, panels } from './state/panels.ts';
import { playerName } from './state/replayUi.ts';
import { isEditingTarget } from './state/shortcuts.ts';
import { showAgain } from './state/shown.ts';
import { clearMessage, say, slot } from './state/slot.ts';
import { getSnapshot, update } from './state/store.ts';

/** The player under the pointer is looked up this often (ms). */
const AIM_MS = 80;
/** A pointer that stays this long on a player did not only pass (ms). */
const REST_MS = 150;
/** The arrow must move so far before it means the row below it (px). */
const ROW_PX = 3;
/** An arrow that rests this long hides, in player view and in the clean picture (ms). */
const HIDE_MS = 3000, HIDE_CLEAN_MS = 2000;
/** Below this width there is no room for the player list and the events (px). */
const WIDE_PX = 1240;
/** So often on this PC a message says how something comes back. */
const TEACH_BACK = 3;
const CLICK_AGAIN = 'Click again to look around.';

/** The hand decides about these commands, so it needs to know what was open before. */
const BY_HAND: ReadonlySet<string> = new Set(['follow', 'eyes', 'free', 'next-player', 'previous-player', 'clean', 'players', 'events', 'settings', 'find']);
/** Keys that a control uses while the keyboard has the focus on it. */
const CONTROL_KEYS: ReadonlySet<string> = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Enter']);
/** A text field has no use for these. */
const FUNCTION_KEY = /^F\d+$/;

export interface PageInput {
  /** Everything that waits for a time. Call once per frame. */
  frame(): void;
}

interface Arrow { readonly x: number; readonly y: number; readonly target: EventTarget | null }

class Input implements PageInput {
  private readonly ui: ReplayUI;
  private readonly scene: ReplayScene;
  private readonly canvas: HTMLCanvasElement;
  private readonly root = document.documentElement;
  private state = initialHand();
  /** The free arrow, or null while it is outside the window. */
  private arrow: Arrow | null = null;
  private movedAt = -Infinity;
  /** Pixels that the arrow has moved since it came. */
  private way = 0;
  /** The arrow has rested so long that it hides. */
  private resting = false;
  /** Flight keys that are down, also while they do nothing. */
  private readonly held = new Set<string>();
  private aimedAt = -Infinity;
  /** Player under the pointer, and since when. */
  private under: { readonly steamId: string | null; readonly since: number } = { steamId: null, since: 0 };
  private shooting: ReadonlySet<string> | null = null;
  private readonly distance: DistanceMemory;

  constructor(ui: ReplayUI, scene: ReplayScene) {
    this.ui = ui;
    this.scene = scene;
    this.canvas = ui.canvas;
    const { controls } = scene;
    controls.distance = storedDistance() ?? controls.distance;
    this.distance = new DistanceMemory(controls.distance);
  }

  // ---------------------- hand ----------------------

  send(input: HandInput): void {
    const before = this.state.hand;
    const { state, actions } = next(this.state, input, this.page());
    this.state = state;
    const { hand, aim: direction, locked } = state;
    if (hand === 'cursor' && before === 'look') this.way = 0;
    // The page misses a key that comes up while another window is in front.
    if (input.type === 'blur' || input.type === 'demo') this.held.clear();
    const looking = direction === 'own';
    const s = getSnapshot();
    if (s.hand !== hand || s.looking !== looking) update(draft => { draft.hand = hand; draft.looking = looking; });
    // Without the lock, the arrow hides and the page lets it through to the scene.
    this.root.classList.toggle('mouse-looks', hand === 'look' && !locked);
    for (const action of actions) this.run(action);
    // A key that stayed down flies on after a menu or a panel.
    if (hand === 'look' && before !== 'look' && getSnapshot().mode === 'free') this.scene.controls.hold(this.held);
  }

  private page(): PageState {
    const s = getSnapshot(), { players, events, settings, find } = panels.get();
    return {
      now: performance.now(), ready: s.manifest !== null, starting: s.starting, camera: s.mode, watched: s.targetSteamId, recorder: s.recorderId,
      aimed: aim.get().steamId, row: this.row(), shown: { players, events, settings, find }, open: anyPanelOpen(), card: s.selectedSteamId,
      menu: s.menu && { steamId: s.menu.kind === 'player' ? s.menu.steamId : null }, clean: s.uiHidden,
    };
  }

  private run(action: HandAction): void {
    const { ui, scene: { controls } } = this;
    switch (action.type) {
      case 'lock': this.lock(); return;
      case 'release': if (document.pointerLockElement) document.exitPointerLock(); return;
      case 'turn': controls.turn(action.dx, action.dy); return;
      case 'point': return;
      case 'fly': ui.keepCamera(); controls.hold(this.held); return;
      case 'stopFlight': controls.clearInput(); return;
      case 'openPanels': this.openPanels(); return;
      case 'openPanel': openPanel(action.panel); return;
      case 'closePanel': closePanel(action.panel); this.keysToScene(); return;
      case 'closePanels': this.closePanels(action.teach); return;
      case 'card': panels.set({ cardInforms: action.informs }); ui.select(action.steamId); return;
      case 'cardInforms': panels.set({ cardInforms: action.on }); return;
      case 'openMenu': this.openMenu(action.steamId, action.locked); return;
      case 'closeMenu': ui.closeMenu(true); this.keysToScene(); return;
      case 'view': this.view(action.view, action.steamId); return;
      case 'freeCamera': ui.keepCamera(); ui.camera.free(); return;
      case 'watch': ui.jump({ steamId: action.steamId }); return;
      case 'neighbour': ui.keepCamera(); ui.camera.neighbour(action.step); return;
      case 'speed':
        controls.speed = wheelSpeed(controls.speed, action.steps);
        ui.say(`Fly speed ${controls.speed} m/s`);
        return;
      case 'distance': controls.changeDistance(action.steps); return;
      case 'cleanPicture': this.showClean(action.on); return;
      case 'showButtons': this.movedAt = performance.now(); ui.showButtons(); return;
      case 'tell':
        if (action.what !== 'alone' || showAgain('no-neighbour', TEACH_BACK)) ui.say(this.tellText(action.what, action.steamId));
        return;
    }
  }

  /** Another player counts as a jump, so one can go back to the view before. */
  private view(mode: 'follow' | 'eyes', steamId: string): void {
    const { ui } = this;
    if (changesCamera(getSnapshot(), { steamId })) ui.jump({ steamId, mode });
    else ui.camera[mode](steamId);
  }

  private lock(): void {
    // Old browsers give no promise.
    const asked = this.canvas.requestPointerLock() as Promise<void> | undefined;
    asked?.catch(() => { this.send({ type: 'refused' }); });
  }

  private tellText(what: Tell, steamId: string | null): string {
    const name = steamId === null ? '' : playerName(getSnapshot(), steamId);
    if (what === 'stays') return `W A S D leaves ${name}.`;
    if (what === 'double') return `Double-click ${name} to follow.`;
    if (what === 'alone') return `${keyText('previous-player')} and ${keyText('next-player')} work in Follow and View.${name ? ` ${keyText('eyes')} goes back to ${name}.` : ''}`;
    return what === 'nobody' ? 'Point at a player first.' : CLICK_AGAIN;
  }

  /** The list always comes, and the gear of the watched player. */
  private openPanels(): void {
    const { again } = panels.get(), { mode, targetSteamId, selectedSteamId } = getSnapshot();
    if (again.events && window.innerWidth >= WIDE_PX) openPanel('events');
    openPanel('players');
    const card = selectedSteamId ?? (mode === 'free' ? again.card : targetSteamId);
    if (card !== null && card !== selectedSteamId) this.ui.select(card);
  }

  private closePanels(teach: boolean): void {
    const { players, events, settings } = panels.get(), { selectedSteamId } = getSnapshot();
    closePanels();
    // The scene takes the mark of the player away.
    if (selectedSteamId !== null) this.ui.select(null);
    this.keysToScene();
    if (!teach || !showAgain('panels-back', TEACH_BACK)) return;
    const onlyEvents = events && !players && selectedSteamId === null;
    const [key, what] = settings ? ['settings', 'Settings'] : onlyEvents ? ['events', 'Events'] : ['players', 'the panels'];
    this.ui.say(`${keyText(key)} brings ${what} back.`);
  }

  private openMenu(steamId: string | null, locked: boolean): void {
    const { x, y } = locked || !this.arrow ? this.center() : this.arrow;
    this.ui.openMenu(steamId === null ? { kind: 'scene', x, y } : { kind: 'player', steamId, x, y });
    if (locked) moveCursor(x, y);
  }

  private showClean(on: boolean): void {
    update(s => {
      s.uiHidden = on;
      s.cleanInfo = false;
      if (on) s.tip = null;
    });
    clearMessage();
    if (on && showAgain('clean', TEACH_BACK)) say(`${keyText('clean')} brings everything back.`, 'clean');
  }

  // ---------------------- mouse ----------------------

  private center(): { x: number; y: number } {
    const bounds = this.canvas.getBoundingClientRect();
    return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
  }

  press(event: PointerEvent): void {
    const button = event.button === 0 ? 'left' : event.button === 2 ? 'right' : null;
    if (!event.isPrimary || button === null) return;
    // The browser tells of a second button as a move, so this is a new press.
    if (this.state.press) this.send({ type: 'release', lost: true });
    if (!document.pointerLockElement) {
      this.arrow = { x: event.clientX, y: event.clientY, target: event.target };
      try {
        this.canvas.setPointerCapture(event.pointerId);
      } catch {
        // A lock that comes at this moment already takes every move.
      }
    }
    const steamId = this.resting ? null : this.showAim(performance.now(), button === 'right');
    this.movedAt = performance.now();
    this.send({ type: 'press', button, steamId });
  }

  move(event: PointerEvent): void {
    const { movementX: dx, movementY: dy } = event;
    if (!document.pointerLockElement) {
      this.arrow = { x: event.clientX, y: event.clientY, target: event.target };
      this.way += Math.hypot(dx, dy);
      if (dx !== 0 || dy !== 0) this.movedAt = performance.now();
    }
    if (dx !== 0 || dy !== 0) this.send({ type: 'move', dx, dy });
  }

  leave(): void {
    this.arrow = null;
    this.send({ type: 'leave' });
  }

  wheel(event: WheelEvent): void {
    event.preventDefault();
    // With Shift, which flies up, the wheel turns to the side.
    this.send({ type: 'wheel', delta: event.deltaY || event.deltaX, pixels: event.deltaMode === WheelEvent.DOM_DELTA_PIXEL });
  }

  lockChanged(): void {
    const locked = document.pointerLockElement === this.canvas;
    this.send({ type: locked ? 'locked' : 'unlocked' });
    if (locked && slot.get().message?.text === CLICK_AGAIN) clearMessage();
  }

  // ---------------------- highlight ----------------------

  /** Player of the row under the visible arrow. */
  private row(): string | null {
    const { arrow } = this;
    if (!arrow || this.resting || this.state.hand !== 'cursor' || this.way <= ROW_PX) return null;
    return arrow.target instanceof Element ? arrow.target.closest<HTMLElement>('[data-player]')?.dataset.player ?? null : null;
  }

  /** Find and mark the player under the crosshair or under the arrow. `anybody`: also the
   * followed player, who always stands at the crosshair. */
  private showAim(now: number, anybody = false): string | null {
    const { scene, ui, arrow, state: { hand } } = this;
    const s = getSnapshot(), crosshair = hand === 'look';
    const over = arrow !== null && arrow.target === this.canvas && !this.resting && hand === 'cursor' && s.menu === null;
    this.aimedAt = now;
    if (s.manifest === null || (!crosshair && !over)) { this.mark(null, null, false, now); return null; }
    const at = crosshair ? null : { x: arrow!.x, y: arrow!.y }, { x, y } = at ?? this.center();
    const followed = crosshair && s.mode === 'follow' ? s.active.get(s.targetSteamId ?? '')?.entity ?? null : null;
    const hit = scene.pickPlayer(x, y, crosshair, followed);
    const steamId = ui.steamIdOf(hit?.entity ?? null);
    this.mark(steamId === null ? null : hit!.entity, steamId, hit?.named ?? false, now, at);
    if (steamId !== null || !anybody || followed === null) return steamId;
    return ui.steamIdOf(scene.pickPlayer(x, y, crosshair)?.entity ?? null);
  }

  private mark(entity: string | null, steamId: string | null, named: boolean, now: number, at: { x: number; y: number } | null = null): void {
    if (steamId !== this.under.steamId) this.under = { steamId, since: now };
    const rested = steamId !== null && now - this.under.since >= REST_MS;
    const before = aim.get().at;
    this.scene.setAimed(entity);
    aim.set({
      steamId, named, rested, sighted: this.scene.sighted,
      at: steamId === null ? null : before && at && before.x === at.x && before.y === at.y ? before : at,
    });
    // Only with a panel on the page a click opens his card.
    this.root.classList.toggle('opens-card', at !== null && steamId !== null && anyPanelOpen());
  }

  // ---------------------- keys ----------------------

  keyDown(event: KeyboardEvent): void {
    const { code, repeat, target } = event, app = inAppWindow();
    const s = getSnapshot();
    if (s.manifest === null) {
      if (code === 'F11' && app) this.command(event);
      return;
    }
    if (event.altKey || event.metaKey) return;
    if (code === 'Tab') {
      if (isEditingTarget(target)) (target as HTMLElement).blur();
      this.command(event);
      return;
    }
    if (isEditingTarget(target) && !FUNCTION_KEY.test(code)) {
      if (code !== 'Escape') return;
      event.preventDefault();
      (target as HTMLElement).blur();
      this.keysToScene();
      // With nothing to clear, the same press goes on and closes the panel.
      if (!repeat && (target as HTMLInputElement).value === '') this.send({ type: 'escape' });
      return;
    }
    // A browser has work of its own for letters with Ctrl. In the app, Ctrl only flies down,
    // but it still copies a selected text.
    const ctrl = event.ctrlKey || code === 'ControlLeft' || code === 'ControlRight';
    if (ctrl && (!app || !(getSelection()?.isCollapsed ?? true))) return;
    if (this.ownsKey(target, code)) return;
    // Held keys do not close a menu.
    if (repeat && s.menu !== null) { event.preventDefault(); return; }
    if (code === 'Escape') { if (!repeat) this.send({ type: 'escape' }); return; }
    if (FLY_KEYS.has(code) || HEIGHT_KEYS.has(code)) {
      event.preventDefault();
      if (repeat) return;
      this.held.add(code);
      this.send({ type: FLY_KEYS.has(code) ? 'fly' : 'height' });
      return;
    }
    this.command(event);
  }

  private command(event: KeyboardEvent): void {
    const command = commandFor(event.code);
    if (!command) return;
    event.preventDefault();
    if (event.repeat && !command.repeats) return;
    if (!BY_HAND.has(command.id) && !event.repeat) this.send({ type: 'key' });
    command.run?.(this.ui, event.repeat);
  }

  keyUp({ code }: KeyboardEvent): void {
    if (code === 'Escape') this.send({ type: 'escapeUp' });
    this.held.delete(code);
    this.scene.controls.drop(code);
  }

  /** A control has these keys while the keyboard is on it. */
  private ownsKey(target: EventTarget | null, code: string): boolean {
    if (!(target instanceof HTMLElement) || target === this.canvas || target === document.body) return false;
    return target.matches(':focus-visible') && CONTROL_KEYS.has(code);
  }

  /** Give the keys to the scene when nothing has them. */
  keysToScene(): void {
    setTimeout(() => {
      const focused = document.activeElement;
      if (focused === null || focused === document.body) this.canvas.focus({ preventScroll: true });
    }, 0);
  }

  /** A mouse click leaves the keys to the viewer. Otherwise Space would press the button
   * that was clicked last. */
  releaseFocus(): void {
    setTimeout(() => {
      const focused = document.activeElement;
      if (!(focused instanceof HTMLElement) || focused === this.canvas || isEditingTarget(focused)) return;
      // The list of a select closes when it loses the focus.
      if (focused.closest('select, [role="menu"]')) return;
      focused.blur();
      this.keysToScene();
    }, 0);
  }

  // ---------------------- time ----------------------

  frame(): void {
    const now = performance.now(), { state, scene } = this, s = getSnapshot();
    if (state.askAt !== null && now >= state.askAt) this.send({ type: 'waited' });
    scene.setCleanInfo(s.uiHidden ? !s.cleanInfo : null);
    if (scene.shooting !== this.shooting) {
      this.shooting = scene.shooting;
      const players = new Set([...scene.shooting].flatMap(entity => this.ui.steamIdOf(entity) ?? []));
      update(draft => { draft.shooting = players; });
    }
    this.rest(now);
    if (now - this.aimedAt >= AIM_MS) this.showAim(now);
    this.distance.watch(scene.controls.distance, now);
  }

  /** An arrow that nobody moves covers nothing. */
  private rest(now: number): void {
    const { uiHidden, mode, playing, menu } = getSnapshot(), idle = now - this.movedAt;
    const over = this.arrow?.target === this.canvas && this.state.hand === 'cursor' && menu === null;
    const resting = over && (uiHidden ? idle > HIDE_CLEAN_MS : mode === 'eyes' && playing && !anyPanelOpen() && idle > HIDE_MS);
    if (resting === this.resting) return;
    this.resting = resting;
    this.root.classList.toggle('arrow-rests', resting);
  }
}

export function bindInput(ui: ReplayUI, scene: ReplayScene, signal: AbortSignal): PageInput {
  const { canvas } = ui;
  const input = new Input(ui, scene);
  ui.hand = change => { input.send(change); };

  canvas.addEventListener('pointerdown', event => { input.press(event); }, { signal });
  // The right button opens a menu, which has the keyboard from then on.
  canvas.addEventListener('mousedown', event => { if (event.button === 2) event.preventDefault(); }, { signal });
  canvas.addEventListener('wheel', event => { input.wheel(event); }, { signal, passive: false });
  window.addEventListener('pointermove', event => { input.move(event); }, { signal });
  window.addEventListener('pointerup', () => { input.send({ type: 'release' }); input.releaseFocus(); }, { signal });
  window.addEventListener('pointercancel', () => { input.send({ type: 'release', lost: true }); }, { signal });
  document.documentElement.addEventListener('pointerleave', () => { input.leave(); }, { signal });
  // The press goes on to what is below it, so no click is lost.
  window.addEventListener('pointerdown', event => {
    if (!getSnapshot().menu || (event.target instanceof Element && event.target.closest('[role="menu"]'))) return;
    input.send({ type: 'pressBeside', right: event.button === 2 });
  }, { signal, capture: true });
  window.addEventListener('contextmenu', event => { event.preventDefault(); }, { signal });
  document.addEventListener('pointerlockchange', () => { input.lockChanged(); }, { signal });
  document.addEventListener('pointerlockerror', () => { input.send({ type: 'refused' }); }, { signal });
  window.addEventListener('blur', () => { input.send({ type: 'blur' }); }, { signal });
  window.addEventListener('focus', () => { input.send({ type: 'focus' }); }, { signal });

  window.addEventListener('keydown', event => { input.keyDown(event); }, { signal });
  window.addEventListener('keyup', event => { input.keyUp(event); }, { signal });
  // A click on the text of a checkbox moves the focus after the pointer is up.
  // A click with detail 0 comes from the keyboard, which keeps its focus.
  window.addEventListener('click', event => { if (event.detail > 0) input.releaseFocus(); }, { signal });
  // A select gives the keys back once something was picked with the mouse.
  let mouse = false;
  window.addEventListener('pointerdown', () => { mouse = true; }, { signal, capture: true });
  window.addEventListener('keydown', () => { mouse = false; }, { signal, capture: true });
  window.addEventListener('change', event => { if (mouse && event.target instanceof HTMLSelectElement) event.target.blur(); }, { signal });
  return input;
}
