// Decides what the camera does: fly freely, follow a player, or stand at the head of a
// player. The scene moves the camera; the store holds the mode.

import type { Vec3 } from '../replay/types.ts';
import type { PlayerView } from '../scene/worldObjects.ts';
import { neighbour, stateText, walkable } from './players.ts';
import { playerName, type ReplayUI } from './replayUi.ts';
import { showAgain } from './shown.ts';
import { clearMessage, slot } from './slot.ts';
import { getSnapshot } from './store.ts';

/** Height of the point that the follow camera circles, above the feet. */
const FOCUS_HEIGHT = 1.2;
/** A longer step of the replay than this, at normal speed, is a jump (ms). */
const JUMP_MS = 500;
/** So often on this PC a message says how to go back to the player before. */
const TEACH_TIMES = 5;

export interface DirectorScene {
  readonly controls: {
    free(): void;
    orbit(focus: Vec3, exact?: boolean): void;
    track(focus: Vec3): void;
    look(eye: Vec3, direction: Vec3 | null, how: { own: boolean; cut: boolean }): void;
    frameTarget(focus: Vec3): void;
    readonly followDistance: number;
    readonly position: Vec3;
    pace: number;
  };
  playerView(entity: string): PlayerView | null;
  setConcealed(entity: string | null): void;
  setWatched(entity: string | null): void;
  clearAround(eye: Vec3 | null): void;
}

/** The follow camera hides the body below the first distance and shows it again above
 * the second one, in metres. */
const BODY_HIDE = 1, BODY_SHOW = 1.2;

export class CameraDirector {
  private readonly scene: DirectorScene;
  private readonly ui: ReplayUI;
  /** The camera takes its place without a flight on the next frame. */
  private entering = false;
  /** Follow begins with the present direction, whatever stands in the way. */
  private exact = false;
  /** Player view begins with the direction of the player. */
  private hisFirst = false;
  /** The follow camera is so near that it hides the body. */
  private near = false;
  private lastMs = 0;

  constructor(scene: DirectorScene, ui: ReplayUI) {
    this.scene = scene;
    this.ui = ui;
  }

  /** Start a demo in the view of its recorder. Some recordings begin a moment
   * before the recorder is there; the camera waits for them. */
  start(recorderId: string | null): void { this.set(recorderId ? 'eyes' : 'free', recorderId); }

  /** `exact`: from the direction in which the camera looks now. */
  follow(steamId: string, exact = false): void {
    this.enter('follow', steamId);
    this.exact = exact;
  }

  /** See what the player sees. */
  eyes(steamId: string): void { this.enter('eyes', steamId); }

  private enter(mode: 'follow' | 'eyes', steamId: string): void {
    this.set(mode, steamId);
    if (!getSnapshot().active.has(steamId)) this.ui.say(this.absent(steamId));
  }

  private set(mode: 'free' | 'follow' | 'eyes', steamId: string | null): void {
    this.entering = this.hisFirst = true;
    this.exact = false;
    this.ui.setCameraMode(mode, steamId);
    this.ui.hand({ type: 'cameraSet' });
  }

  /** Another player in the present view. Whoever looks around starts in his direction and
   * keeps the mouse. From the free camera it is Follow. */
  watch(steamId: string): void {
    const { mode, targetSteamId, selectedSteamId } = getSnapshot();
    if (mode === 'free') { this.follow(steamId); return; }
    if (steamId === targetSteamId) return;
    this.entering = this.hisFirst = true;
    this.ui.setCameraMode(mode, steamId);
    // The gear of the watched player goes along; that of somebody else stays.
    if (selectedSteamId === targetSteamId) this.ui.select(steamId);
  }

  /** The player before or after the watched one in his group of the player list. */
  neighbour(step: 1 | -1): void {
    const s = getSnapshot();
    const { mode, targetSteamId } = s;
    if (mode === 'free' || !targetSteamId) return;
    const steamId = neighbour(s, targetSteamId, step, row => {
      const view = row && walkable(row) ? this.scene.playerView(row.entity) : null;
      return view !== null && (mode === 'follow' || s.looking || view.direction !== null);
    });
    if (steamId === null) { this.ui.say('Nobody else of this group is here. Tab shows all players.'); return; }
    this.watch(steamId);
    if (showAgain('neighbour', TEACH_TIMES)) this.ui.say(`Now watching ${playerName(s, steamId)}. ${step > 0 ? 'Q' : 'E'} goes back.`);
    // A message about the player before would now name the wrong one.
    else if (slot.get().message?.kind !== 'error') clearMessage();
  }

  /** Leave the player and fly on from the same spot. */
  free(): void {
    this.scene.setConcealed(null);
    this.scene.setWatched(null);
    this.scene.clearAround(null);
    this.scene.controls.free();
    if (getSnapshot().mode !== 'free') this.set('free', null);
  }

  /** Fly to a player and stay there. */
  goTo(steamId: string): void {
    const view = this.viewOf(steamId);
    if (!view) { this.ui.say(this.absent(steamId)); return; }
    this.free();
    this.scene.controls.frameTarget(focusOf(view));
  }

  /** Move the camera with its player. Call before the scene draws. */
  frame(): void {
    const { mode, targetSteamId, active, currentMs, playing, speed, looking } = getSnapshot();
    const { controls } = this.scene;
    controls.pace = playing ? speed : 0;
    const jumped = currentMs < this.lastMs || currentMs - this.lastMs > JUMP_MS * Math.max(1, speed);
    this.lastMs = currentMs;
    if (mode === 'free' || !targetSteamId) return;
    const row = active.get(targetSteamId);
    const view = row ? this.scene.playerView(row.entity) : null;
    // The camera holds still until the player is back.
    this.ui.setTargetWaiting(!view);
    if (!row || !view) return;
    this.scene.setWatched(row.entity);
    if (mode === 'eyes') {
      const own = looking && !(this.hisFirst && view.direction !== null);
      if (view.direction || own) {
        controls.look(view.eye, view.direction, { own, cut: this.entering || jumped });
        this.scene.setConcealed(row.entity);
        this.scene.clearAround(view.eye);
        this.entering = this.hisFirst = false;
        return;
      }
      this.ui.say(`No view recorded for ${playerName(getSnapshot(), targetSteamId)}. Following instead.`);
      this.follow(targetSteamId);
    }
    // In front of a slope the camera can be so near that the body fills the picture.
    this.near = !this.entering && controls.followDistance < (this.near ? BODY_SHOW : BODY_HIDE);
    this.scene.setConcealed(this.near ? row.entity : null);
    this.scene.clearAround(this.entering ? null : controls.position);
    if (this.entering) controls.orbit(focusOf(view), this.exact);
    else controls.track(focusOf(view));
    this.entering = this.exact = false;
  }

  private viewOf(steamId: string): PlayerView | null {
    const entity = getSnapshot().active.get(steamId)?.entity;
    return entity ? this.scene.playerView(entity) : null;
  }

  /** Metres from the camera to the eyes of a player, or null when he has no place. */
  distanceTo(entity: string): number | null {
    const eye = this.scene.playerView(entity)?.eye, { position: [x, y, z] } = this.scene.controls;
    return eye ? Math.hypot(eye[0] - x, eye[1] - y, eye[2] - z) : null;
  }

  private absent(steamId: string): string {
    const s = getSnapshot();
    return `${playerName(s, steamId)} is ${stateText(s, steamId) || 'out of range'}.`;
  }
}

function focusOf(view: PlayerView): Vec3 { return [view.feet[0], view.feet[1] + FOCUS_HEIGHT, view.feet[2]]; }
