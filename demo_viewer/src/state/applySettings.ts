// Hands the settings of the page over to the scene and the sound, and only what changed.

import type { ReplaySound } from '../audio/replaySound.ts';
import type { GraphicsSettings } from '../graphics.ts';
import type { ReplayScene } from '../scene/replayScene.ts';
import { panels } from './panels.ts';
import type { ReplayUI } from './replayUi.ts';
import type { ViewerSettings } from './settings.ts';
import { isEditingTarget } from './shortcuts.ts';

/** Values that make new buffers, so a drag applies them only now and then (ms). */
const SLOW: ReadonlySet<string> = new Set<keyof GraphicsSettings>(['resolution', 'shadowDistance']);
const SLOW_MS = 150;

/** Nothing but slow values differs. */
function onlySlow(before: GraphicsSettings, after: GraphicsSettings): boolean {
  return (Object.keys(after) as (keyof GraphicsSettings)[]).every(key => before[key] === after[key] || SLOW.has(key));
}

/** Runs something at once, and again at the earliest after a while. The last call always
 * runs. */
class Paced {
  private readonly run: () => void;
  private readonly restMs: number;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private waiting = false;

  constructor(run: () => void, restMs: number) {
    this.run = run;
    this.restMs = restMs;
  }

  call(): void {
    if (this.timer !== undefined) { this.waiting = true; return; }
    this.now();
  }

  /** Run without waiting. */
  now(): void {
    this.stop();
    this.run();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.waiting) this.now();
    }, this.restMs);
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.waiting = false;
  }
}

/** Ctrl+Z takes back a setting while a panel with settings is open. A text field keeps
 * its own undo. */
export function bindUndo(ui: ReplayUI, signal: AbortSignal): void {
  window.addEventListener('keydown', event => {
    const { settings, find } = panels.get();
    if (!event.ctrlKey || event.shiftKey || event.key !== 'z' || !(settings || find) || isEditingTarget(event.target)) return;
    event.preventDefault();
    ui.undo();
  }, { signal });
}

export function bindSettings(ui: ReplayUI, scene: ReplayScene, sound: ReplaySound, signal: AbortSignal): void {
  let last: ViewerSettings | null = null;
  const graphics = new Paced(() => { if (last) scene.setGraphics(last.graphics); }, SLOW_MS);
  signal.addEventListener('abort', () => graphics.stop(), { once: true });
  ui.onSettings = (settings, whole = false) => {
    const before = whole ? null : last;
    last = settings;
    const changed = (...keys: (keyof ViewerSettings)[]): boolean => before === null || keys.some(key => before[key] !== settings[key]);
    if (changed('sound', 'volume', 'gameVolume', 'voiceVolume', 'ambientVolume')) sound.configure(settings);
    // The scene compares the single values by itself.
    if (changed('view', 'labels')) scene.applyViewToggles(settings.view, settings.labels);
    if (changed('nameDistance', 'dotDistance')) scene.setPlayerLabelDistances(settings.nameDistance, settings.dotDistance);
    if (changed('infoHidden', 'eyesNames', 'wallNames')) scene.setInfoRules({ infoHidden: settings.infoHidden, eyesNames: settings.eyesNames, wallNames: settings.wallNames });
    if (changed('graphics')) {
      if (before && onlySlow(before.graphics, settings.graphics)) graphics.call();
      else graphics.now();
    }
    if (changed('fov')) scene.controls.fov = settings.fov;
    if (changed('sensitivity')) scene.controls.sensitivity = settings.sensitivity / 100;
    if (changed('invertLook')) scene.controls.invert = settings.invertLook;
    // The wheel changes the speed for one demo, so another setting must not touch it.
    if (changed('flySpeed')) scene.controls.speed = settings.flySpeed;
  };
  void scene.catalogLoad.then(() => ui.setGameFiles(scene.gameFiles));
}
