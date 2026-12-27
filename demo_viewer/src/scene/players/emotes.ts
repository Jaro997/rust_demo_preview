import type { Components } from '../../replay/types.ts';
import { LayerPlayer, Parameters, type ClipSource } from './animator.ts';
import type { Pose } from './pose.ts';
import type { Gesture, Rig } from './rig.ts';

export type Emote = NonNullable<Components['emote']>;

/** Seconds in which an emote covers the other movements, and gives them back. */
const FADE = 0.25;
/** After a jump into an emote, its first seconds pass in small steps, so that each
 * state of the machine follows the one before it. */
const FINE_STEP = 0.1, FINE_STEPS = 40;

/** Seconds before its end at which a movement stops, because some begin again there. */
const LAST = 1e-3;

/** When an emote ends by itself. */
const endOf = ({ startMs }: Emote, { looped, seconds }: Gesture): number => looped ? Infinity : startMs + seconds * 1000;

/** One of the two layers for emotes. */
interface Track {
  readonly player: LayerPlayer;
  gesture: Gesture;
  /** The emote still goes on. */
  on: boolean;
  /** It is over, but its last movement still has to pass. */
  closing: boolean;
  /** Share of the layer in the pose. */
  weight: number;
}

/** Plays the emotes of a player over the other movements. */
export class EmotePlayer {
  private readonly rig: Rig;
  private readonly bones: number;
  private readonly clips: ClipSource;
  private readonly parameters: Parameters;
  private readonly tracks = new Map<string, Track>();
  private emote: Emote | null = null;
  private missing = false;

  constructor(rig: Rig, bones: number, clips: ClipSource) {
    this.rig = rig;
    this.bones = bones;
    this.parameters = new Parameters(rig.controller);
    this.clips = name => {
      const clip = clips(name);
      if (!clip) this.missing = true;
      return clip;
    };
  }

  /** An emote shows. */
  get active(): boolean { return this.tracks.size > 0; }

  /** The thing in the hands is not visible. */
  get hidesHeld(): boolean {
    for (const { gesture, on } of this.tracks.values()) if (on && gesture.hidesHeld) return true;
    return false;
  }

  /** Share by which the upper body still turns to the view. */
  get turns(): number {
    let share = 1;
    for (const { gesture, weight } of this.tracks.values()) if (!gesture.turns) share = Math.min(share, 1 - weight);
    return share;
  }

  /** Take the emote of the player at this moment, `seconds` after the last one. After a
   * jump the emote shows at once, in the middle of its movement. */
  follow(emote: Emote | null, timeMs: number, seconds: number, jumped: boolean): void {
    if (!emote && !this.active) { this.emote = null; return; }
    const before = this.emote;
    if (jumped) this.tracks.clear();
    else this.advance(seconds, timeMs);
    this.emote = emote;
    if (emote && (jumped || before?.id !== emote.id || before.startMs !== emote.startMs)) this.begin(emote, timeMs, jumped);
    else if (emote?.rps && !before?.rps) this.decide(emote.rps);
    const gesture = emote && this.gestureOf(emote);
    if (!gesture || timeMs >= endOf(emote, gesture)) this.end();
  }

  private gestureOf({ id }: Emote): Gesture | undefined { return this.rig.gestures[id]; }

  private begin(emote: Emote, timeMs: number, jumped: boolean): void {
    const gesture = this.gestureOf(emote);
    if (!gesture) return;
    const age = Math.max(timeMs - emote.startMs, 0) / 1000;
    if (timeMs >= endOf(emote, gesture)) return;
    const name = gesture.full ? 'PlayerGestureFullBody' : 'PlayerGestureUpperBody';
    let track = this.tracks.get(name);
    for (const other of this.tracks.values()) if (other !== track) other.on = false;
    if (!track) {
      const layer = this.rig.controller.layers.find(one => one.name === name);
      if (!layer) return;
      track = { player: new LayerPlayer(this.rig.controller, layer, this.bones, this.clips), gesture, on: true, closing: false, weight: 0 };
    }
    this.missing = false;
    if (!track.player.show(gesture.state, track.weight > 0 ? FADE : 0)) return;
    this.tracks.set(name, track);
    track.gesture = gesture;
    track.on = true;
    track.closing = false;
    this.parameters.clearTriggers();
    // The hands of a game of rock, paper, scissors come at their own moment.
    const { rps } = emote, first = rps ? Math.min(Math.max(rps.tMs - emote.startMs, 0) / 1000, age) : age;
    this.pass(track.player, first);
    if (rps) {
      this.decide(rps);
      this.pass(track.player, age - first);
    }
    if (jumped) track.weight = Math.min(age / FADE, 1);
  }

  private pass(player: LayerPlayer, seconds: number): void {
    for (let i = 0, left = seconds; left > 0; i++) {
      const step = i < FINE_STEPS ? Math.min(left, FINE_STEP) : left;
      player.update(step, this.parameters);
      left -= step;
    }
    player.update(0, this.parameters);
  }

  private decide({ hand, outcome }: NonNullable<Emote['rps']>): void {
    this.parameters.set('rps_selection', hand);
    this.parameters.set('rps_win', outcome);
    this.parameters.fire('rps_madeSelection');
  }

  private end(): void {
    for (const track of this.tracks.values()) {
      // Some emotes have a movement that ends them, such as hands that come down.
      if (!track.on) continue;
      track.on = false;
      const { state } = track.player;
      this.parameters.fire('endGestureLoop');
      track.player.update(0, this.parameters);
      track.closing = track.player.state !== state;
      this.parameters.clearTriggers();
    }
  }

  private advance(seconds: number, timeMs: number): void {
    const { emote } = this;
    for (const [name, track] of this.tracks) {
      const { player, gesture, on } = track;
      // An emote without a loop stops with its last picture, and fades from there.
      const left = gesture.looped ? seconds : on && emote ? (endOf(emote, gesture) - timeMs) / 1000 + seconds - LAST : 0;
      player.update(Math.min(Math.max(left, 0), seconds), this.parameters);
      if (track.closing && player.left <= FADE) track.closing = false;
      if (!track.closing) track.weight = Math.min(Math.max(track.weight + (on ? seconds : -seconds) / FADE, 0), 1);
      if (!on && track.weight === 0) this.tracks.delete(name);
    }
  }

  /** New movements have arrived. An emote that lacked them begins again and catches up. */
  loaded(timeMs: number): void {
    const { emote } = this;
    if (!this.missing || !emote) return;
    for (const track of this.tracks.values()) if (track.on) { this.begin(emote, timeMs, true); return; }
  }

  /** Lay the emotes over the pose, with `scratch` as the place to work. */
  apply(pose: Pose, scratch: Pose, rest: Pose): void {
    for (const { player, weight } of this.tracks.values()) if (weight > 0 && player.sample(scratch, rest)) pose.mix(scratch, weight, player.only);
  }
}
