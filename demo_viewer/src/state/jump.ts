// Jumps in time and between cameras, and the way back.

import type { Vec3 } from '../replay/types.ts';
import { clockLabel } from '../utils.ts';
import { keyText } from './commands/index.ts';
import { playerName, type ReplayUI } from './replayUi.ts';
import { showAgain } from './shown.ts';
import { getSnapshot, type UiState } from './store.ts';

/** Where the free camera stands and looks, in the space of the renderer. */
export interface CameraPose { position: Vec3; direction: Vec3 }

/** A jump: first the time, then the camera, once the picture of that time is there. */
export interface JumpTarget {
  tMs?: number;
  /** Player for the camera, and how the camera watches. Without `mode`, in the present
   * view, and from the free camera with Follow. `near` is the free camera beside him. */
  steamId?: string;
  mode?: 'follow' | 'eyes' | 'near';
  /** Place of the free camera. Without `direction` it goes on looking the same way. With
   * a player, Follow starts from this direction. */
  pose?: Partial<CameraPose> & Pick<CameraPose, 'position'>;
  /** Message once the jump is done. */
  message?: string;
  /** One of several small steps, such as a drag of the timeline. Steps that follow each
   * other within two seconds are one jump for the way back. */
  joins?: boolean;
}

/** What the camera did before a jump. The free camera also knows its last player. */
export type CameraBefore =
  | { readonly mode: 'free'; readonly steamId: string | null; readonly pose: CameraPose }
  | { readonly mode: 'follow' | 'eyes'; readonly steamId: string };

/** The way back from one jump. It holds only what the jump changed. */
export interface JumpEntry { tMs?: number; camera?: CameraBefore }

/** Steps that can be taken back. */
const MOST_ENTRIES = 10;
/** Small steps with less time between them count as one jump (ms). */
const JOIN_MS = 2000;

/** The last jumps, newest last. */
export class JumpStack {
  private entries: { entry: JumpEntry; steppedAt: number }[] = [];

  add(entry: JumpEntry): JumpEntry {
    this.entries.push({ entry, steppedAt: -Infinity });
    if (this.entries.length > MOST_ENTRIES) this.entries.shift();
    return entry;
  }

  /** A small step from `tMs` at the time `now` of the PC. */
  step(tMs: number, now: number): JumpEntry {
    const last = this.entries.at(-1);
    const entry = last && now - last.steppedAt < JOIN_MS ? last.entry : this.add({ tMs });
    this.entries.at(-1)!.steppedAt = now;
    return entry;
  }

  pop(): JumpEntry | null { return this.entries.pop()?.entry ?? null; }

  clear(): void { this.entries = []; }
}

/** True when a jump changes the camera in a way that one may want back: it leaves the free
 * camera or moves it, or it goes to another player. Another view of the same player does
 * not count. */
export function changesCamera(s: Pick<UiState, 'mode' | 'targetSteamId'>, { steamId, mode, pose }: JumpTarget): boolean {
  if (pose || mode === 'near') return true;
  return steamId !== undefined && (s.mode === 'free' || s.targetSteamId !== steamId);
}

/** What the jumps need from the rest of the viewer. */
export interface JumpDeps {
  /** Show another time. `then` runs with its first picture, unless a newer jump comes first. */
  seek(tMs: number, then: () => void): void;
  cursorMs(): number;
  pose(): CameraPose;
  setPose(pose: NonNullable<JumpTarget['pose']>): void;
  /** Time of the PC (ms). */
  now(): number;
}

export class Jumps {
  private readonly ui: ReplayUI;
  private readonly deps: JumpDeps;
  private readonly stack = new JumpStack();
  /** The running jump may still move the camera. */
  private movesCamera = false;

  constructor(ui: ReplayUI, deps: JumpDeps) {
    this.ui = ui;
    this.deps = deps;
  }

  go(target: JumpTarget): void {
    const { tMs } = target;
    this.movesCamera = tMs !== undefined;
    if (tMs === undefined) {
      this.look(target, null);
      return;
    }
    const entry = this.note(this.deps.cursorMs(), target.joins ?? false);
    this.deps.seek(tMs, () => {
      if (this.movesCamera) this.look(target, entry);
      else if (target.message) this.ui.say(target.message);
    });
  }

  /** A key took the demo away from `tMs`. `joins`: it was a small step. */
  moved(tMs: number, joins: boolean): void {
    this.movesCamera = false;
    this.note(tMs, joins);
  }

  private note(tMs: number, joins: boolean): JumpEntry {
    return joins ? this.stack.step(tMs, this.deps.now()) : this.stack.add({ tMs });
  }

  /** Go back to before the last jump. */
  back(): void {
    const entry = this.stack.pop();
    if (!entry) {
      this.ui.say('Nothing to go back to.');
      return;
    }
    const { tMs, camera } = entry;
    this.movesCamera = tMs !== undefined;
    if (tMs === undefined) {
      this.restore(camera);
      this.ui.say(!camera || camera.mode === 'free' ? 'Back at your last position.' : `Back to ${playerName(getSnapshot(), camera.steamId)}.`);
      return;
    }
    this.deps.seek(tMs, () => {
      if (this.movesCamera) this.restore(camera);
      this.ui.say(`Back at ${clockLabel(tMs, getSnapshot().settings.seconds)}.`);
    });
  }

  /** The user flies off by himself, so a jump that still waits leaves the camera alone. */
  keepCamera(): void { this.movesCamera = false; }

  /** Another demo is open. */
  clear(): void {
    this.stack.clear();
    this.movesCamera = false;
  }

  /** Do the camera part of a jump. `entry` is its way back, when it also changed the time. */
  private look(target: JumpTarget, entry: JumpEntry | null): void {
    const { steamId, mode, pose, tMs, message } = target, s = getSnapshot(), { camera } = this.ui;
    if (steamId !== undefined && (tMs !== undefined || mode === 'near') && !s.active.has(steamId)) {
      this.ui.say(`${playerName(s, steamId)} is out of range at ${clockLabel(s.currentMs, s.settings.seconds)}.`);
      return;
    }
    const changes = changesCamera(s, target);
    if (changes) {
      const before: CameraBefore = s.mode === 'free' || s.targetSteamId === null
        ? { mode: 'free', steamId: s.targetSteamId, pose: this.deps.pose() }
        : { mode: s.mode, steamId: s.targetSteamId };
      if (entry) entry.camera = before;
      else this.stack.add({ camera: before });
    }
    const view = mode ?? (s.mode === 'free' ? 'follow' : s.mode);
    if (pose) {
      camera.free();
      this.deps.setPose(pose);
    }
    if (steamId !== undefined && (changes || view !== s.mode)) {
      if (mode === undefined) camera.watch(steamId);
      else if (view === 'near') camera.goTo(steamId);
      else if (view === 'eyes') camera.eyes(steamId);
      else camera.follow(steamId, pose !== undefined);
    }
    // A moment of a player is worth his own direction, also for a user who looks around.
    if (steamId !== undefined && tMs !== undefined && mode === undefined && s.mode === 'eyes' && s.looking) camera.eyes(steamId);
    if (message) this.ui.say(message);
    else if (changes && s.settings.hintLevel !== 'off' && showAgain('jump-back', 1)) this.ui.say(`${keyText('jump-back')} goes back.`);
  }

  private restore(before: CameraBefore | undefined): void {
    if (!before) return;
    const { camera } = this.ui;
    if (before.mode === 'free') {
      camera.free();
      // V then takes the player from before the jump.
      this.ui.setCameraMode('free', before.steamId);
      this.deps.setPose(before.pose);
    } else if (before.mode === 'follow') camera.follow(before.steamId);
    else camera.eyes(before.steamId);
  }
}
