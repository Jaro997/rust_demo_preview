import { LayerPlayer, Parameters, lineAt, type ClipSource } from './animator.ts';
import { Pose, select } from './pose.ts';
import type { Arms, Sprint } from './rig.ts';

// What a thing in the hands does with the arms on top of the other movements. The files
// of the game say which bones move, how, and by how much. The code that adds them up is
// in the client only, so the order is an inference: the right arm first, then both.

/** Names of the triggers that the state machines give the signals of the game. */
const TRIGGERS: Readonly<Record<number, readonly string[]>> = { 0: ['Attack', 'UseSelf'], 1: ['AltAttack', 'HealOther'], 3: ['Reload'], 10: ['Throw'] };
const RIGHT = 'RightArmLayerWeight', BOTH = 'BothArmsLayerWeight';

/** A pose that does not move, once its file is there. */
class Still {
  private readonly name: string;
  readonly only: Uint8Array;
  private pose?: Pose;
  constructor(name: string, bones: readonly number[], count: number) {
    this.name = name;
    this.only = select(bones, count);
  }
  mix(into: Pose, weight: number, rest: Pose, clips: ClipSource): void {
    if (weight < 0.001) return;
    if (!this.pose) {
      const clip = clips(this.name);
      if (!clip) return;
      this.pose = new Pose(this.only.length);
      this.pose.clear();
      this.pose.add(clip, 0, 1, this.only);
      this.pose.finish(rest);
    }
    into.mix(this.pose, weight, this.only);
  }
}

/** Follows the state machine of a tool, a grenade, or a small weapon. */
export class ArmsPlayer {
  private readonly arms: Arms;
  private readonly clips: ClipSource;
  private readonly parameters: Parameters;
  private readonly layer: LayerPlayer;
  private readonly right: Uint8Array;
  private readonly both: Uint8Array | null;
  private readonly firm: Uint8Array | null;
  private readonly grip: Still | null;
  /** How much it shows. An emote takes it away. */
  private shown = 1;

  constructor(arms: Arms, bones: number, clips: ClipSource) {
    this.arms = arms;
    this.clips = clips;
    this.parameters = new Parameters(arms.controller);
    this.layer = new LayerPlayer(arms.controller, { ...arms.controller.layers[0], mask: [...arms.bones, ...arms.both ?? []] }, bones, clips);
    this.layer.overrides = arms.clips;
    this.right = select(arms.bones, bones);
    this.both = arms.both && select(arms.both, bones);
    this.firm = arms.firm && select(arms.firm, bones);
    this.grip = arms.grip && new Still(arms.grip.clip, arms.grip.bones, bones);
  }

  /** It only holds the thing, so that a weapon points where its pose says. */
  get idle(): boolean { return this.shown === 1 && this.layer.state.startsWith('Idle'); }

  reset(): void {
    this.layer.reset();
    this.parameters.clearTriggers();
    this.shown = 1;
  }

  signal(signal: number): void {
    const { trigger } = this.arms;
    if (trigger?.signal === signal) this.parameters.fire(trigger.parameter);
    else for (const name of TRIGGERS[signal] ?? []) this.parameters.fire(name);
  }

  update(seconds: number, aiming: boolean, away: boolean): void {
    const { fadeIn, fadeOut, yields } = this.arms;
    const goal = away && yields ? 0 : 1, time = goal ? fadeIn : fadeOut;
    this.shown = time <= 0 ? goal : goal ? Math.min(this.shown + seconds / time, 1) : Math.max(this.shown - seconds / time, 0);
    this.parameters.set('Aiming', aiming);
    this.layer.update(seconds, this.parameters);
    this.parameters.pass(seconds);
  }

  /** Move the arms of a pose. Returns how much the left and the right one belong to it. */
  apply(pose: Pose, scratch: Pose, rest: Pose, pace: number): readonly [left: number, right: number] {
    if (this.shown === 0 || !this.layer.sample(scratch, rest)) return [0, 0];
    const known = (name: string, value: number): number => this.parameters.values.has(name) ? this.parameters.get(name) : value;
    const { bySpeed, cap } = this.arms;
    const right = known(RIGHT, 1) * this.shown;
    const both = this.both ? known(BOTH, 0) * this.shown : 0;
    pose.mix(scratch, right * lineAt(bySpeed, pace / cap), this.right);
    if (this.firm) pose.mix(scratch, right, this.firm);
    this.grip?.mix(pose, this.layer.state.startsWith('Idle') ? right : 0, rest, this.clips);
    if (this.both) pose.mix(scratch, both, this.both);
    return [this.arms.both ? both : right, Math.max(right, both)];
  }
}

/** The right arm carries a long weapon in a fast run. [I: the left one swings with the body
 * then. The pose of the game shows it behind the body, off the weapon, but its mask holds
 * only the right arm, and the pose of the hands would leave the left one in the air.] */
export class SprintPlayer {
  private readonly sprint: Sprint;
  private readonly still: Still;
  private readonly clips: ClipSource;
  private pace = NaN;

  constructor(sprint: Sprint, bones: number, clips: ClipSource) {
    this.sprint = sprint;
    this.clips = clips;
    this.still = new Still(sprint.clip, sprint.bones, bones);
  }

  reset(): void { this.pace = NaN; }

  /** The game follows the speed with this rate. [I: by the same share in equal times.] */
  update(seconds: number, pace: number): void {
    this.pace = Number.isNaN(this.pace) ? pace : this.pace + (pace - this.pace) * (1 - Math.exp(-seconds * this.sprint.rate));
  }

  /** How much the weapon is in this pose, from 0 to 1. */
  get weight(): number { return lineAt(this.sprint.line, this.pace / this.sprint.speed); }

  apply(pose: Pose, rest: Pose, share: number): void {
    this.still.mix(pose, share, rest, this.clips);
  }
}
