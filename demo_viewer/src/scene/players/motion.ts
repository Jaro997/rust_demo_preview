import type { Vec3 } from '../../replay/types.ts';
import type { Twist } from './pose.ts';
import type { Bone } from './rig.ts';

// What a player does, from where they stand and look: speed for the steps, turns on the
// spot, and how far the upper body is ahead of the legs. The game derives the same
// things from the same data.

/** Bits of the recorded model state. */
export const POSE = { ducked: 1, onGround: 4, sleeping: 8, sprinting: 16, onLadder: 32, flying: 64, aiming: 128, mounted: 512, relaxed: 1024, onPhone: 2048, crawling: 4096, parachute: 32768, catching: 262144 } as const;
/** Bits of the recorded player flags. */
export const PLAYER = { sleeping: 16, wounded: 64, incapacitated: 524288 } as const;

/** A player at one moment, in renderer space. */
export interface Sample {
  readonly feet: Vec3;
  /** Unit direction of the view. */
  readonly look: Vec3;
  /** Speed of what the player stands on, or null on the ground of the world. */
  readonly platform: Vec3 | null;
  /** Metres per second over what the player stands on, or null when only the way tells
   * it. The length of the way swings with the times of the samples, and legs that
   * follow it hurry and linger. */
  readonly run: Vec3 | null;
  readonly flags: number;
}

const STILL = 0.5;
/** Seconds over which the speed is smoothed. */
const SPEED_TIME = 0.09;
/** Faster than this, in metres per second, the player was moved and did not walk. */
const TELEPORT = 45;
const BLEND_LEGS = 0.12;
/** The legs follow at once beyond this angle, and after a moment beyond the smaller one. */
const TURN_FAR = 52, TURN_NEAR = 12, TURN_WAIT = 0.35;
/** Seconds of a turn, and the share of it after which the body faces its goal. */
const LONG_TURN = { seconds: 1.833, done: 0.596 }, SHORT_TURN = { seconds: 1.5, done: 0.489 }, SMALL_TURN = { seconds: 1.5, done: 0.213 };
const DEGREES = Math.PI / 180;

export const wrap = (angle: number): number => angle - Math.round(angle / (2 * Math.PI)) * 2 * Math.PI;
const approach = (seconds: number, time: number): number => 1 - Math.exp(-seconds / time);
const smooth = (share: number): number => { const s = Math.min(Math.max(share, 0), 1); return s * s * (3 - 2 * s); };

/** How much faster legs turn that are far behind. */
const turnSpeed = (degrees: number): number => degrees <= 45 ? 1 : degrees <= 90 ? 1 + (degrees - 45) / 45 * 0.35 : 1.35 + Math.min((degrees - 90) / 90, 1) * 0.25;

export class Motion {
  /** Angle of the view and of the legs around the up axis of the renderer. */
  view = 0;
  body = 0;
  /** Angle of the view above the horizon. */
  pitch = 0;
  /** Speed forwards, to the right of the player, and upwards, in metres per second. */
  forward = 0;
  right = 0;
  up = 0;
  turning = false;
  /** Angle of this turn in degrees, positive to the right, and its progress. */
  turnAngle = 0;
  turnPhase = 0;
  crouch = 0;
  /** Seconds since the player left the ground. */
  airborne = 0;
  private started = false;
  private readonly feet: Vec3 = [0, 0, 0];
  /** Way since the last sample. */
  private readonly moved: Vec3 = [0, 0, 0];
  private readonly speed: Vec3 = [0, 0, 0];
  private waited = 0;
  private turnFrom = 0;

  get pace(): number { return Math.hypot(this.forward, this.right); }

  /** Forget everything before the next sample. */
  reset(): void { this.started = false; }

  /** Take the player `seconds` after the last sample. Returns true when the player
   * appeared or was moved. `look` replaces the direction of the sample. */
  update({ feet, look: seen, platform, run, flags }: Sample, seconds: number, look = seen): boolean {
    const flat = Math.hypot(look[0], look[2]);
    // Straight up or down has no direction of its own.
    if (flat > 1e-3) this.view = Math.atan2(look[0], look[2]);
    this.pitch = Math.atan2(look[1], flat);
    const { feet: last, moved } = this;
    for (let k = 0; k < 3; k++) { moved[k] = feet[k] - last[k]; last[k] = feet[k]; }
    const fresh = !this.started || seconds < 0 || seconds > 1 || Math.hypot(moved[0], moved[1], moved[2]) > TELEPORT * seconds + 1;
    this.started = true;
    if (fresh) {
      this.body = this.view;
      for (let k = 0; k < 3; k++) this.speed[k] = run?.[k] ?? 0;
      this.split();
      this.turnPhase = this.turnAngle = this.waited = this.airborne = 0;
      this.turning = false;
      this.crouch = (flags & POSE.ducked) !== 0 ? 1 : 0;
      return true;
    }
    if (seconds === 0) return false;
    const share = approach(seconds, SPEED_TIME);
    for (let k = 0; k < 3; k++) this.speed[k] += ((run ? run[k] : moved[k] / seconds - (platform?.[k] ?? 0)) - this.speed[k]) * share;
    this.split();
    this.crouch += (((flags & POSE.ducked) !== 0 ? 1 : 0) - this.crouch) * approach(seconds, 0.08);
    this.airborne = (flags & POSE.onGround) !== 0 ? 0 : this.airborne + seconds;
    this.turn(seconds, (flags & (POSE.mounted | POSE.onLadder | POSE.crawling | POSE.sleeping)) !== 0);
    return false;
  }

  /** The speed as the player sees it. */
  private split(): void {
    const sin = Math.sin(this.view), cos = Math.cos(this.view);
    this.forward = this.speed[0] * sin + this.speed[2] * cos;
    // The renderer mirrors x, so the right hand of a player is on this side.
    this.right = -this.speed[0] * cos + this.speed[2] * sin;
    this.up = this.speed[1];
  }

  private turn(seconds: number, fixed: boolean): void {
    const ahead = wrap(this.view - this.body);
    if (fixed || this.pace > STILL) {
      this.turning = false;
      this.waited = 0;
      this.body = wrap(this.body + ahead * approach(seconds, BLEND_LEGS));
      return;
    }
    const degrees = Math.abs(ahead) / DEGREES;
    if (!this.turning) {
      this.waited = degrees > TURN_NEAR ? this.waited + seconds : 0;
      if (degrees <= TURN_FAR && this.waited < TURN_WAIT) return;
      this.turning = true;
      this.turnPhase = this.waited = 0;
      this.turnFrom = this.body;
      // A positive angle of the renderer goes to the left of the player.
      this.turnAngle = -ahead / DEGREES;
    }
    const size = Math.abs(this.turnAngle);
    const { seconds: length, done } = size > 112 ? LONG_TURN : size > 30 ? SHORT_TURN : SMALL_TURN;
    this.turnPhase += seconds * turnSpeed(degrees) / length;
    const goal = -this.turnAngle * DEGREES;
    this.body = wrap(this.turnFrom + goal * smooth(this.turnPhase / done));
    // The rest of the clip only settles the feet. A new turn may cut it short.
    if (this.turnPhase >= 1 || (this.turnPhase > done && Math.abs(wrap(this.view - this.body)) > TURN_NEAR * DEGREES)) this.turning = false;
  }
}

/** How a part of the upper body follows a turn of the view, with the numbers of the game's
 * player prefab: from which angle on, how fast, how far, and with which delay in seconds. */
interface Segment { readonly onset: number; readonly gain: number; readonly max: number; readonly time: number }
const HEAD: Segment = { onset: 0, gain: 1.6, max: 30, time: 0.02 };
const CHEST: Segment = { onset: 14, gain: 1, max: 20, time: 0.05 };
const SPINE: Segment = { onset: 28, gain: 0.9, max: 14, time: 0.08 };
const PELVIS: Segment = { onset: 42, gain: 0.8, max: 11, time: 0.11 };
/** The head turns no farther than this against the chest, in degrees. */
const HEAD_LIMIT = 45;

/** Degrees that a part takes of a turn. This formula is in the server's code. */
export const capacity = ({ onset, gain, max }: Segment, degrees: number): number =>
  degrees <= onset ? 0 : max * (1 - Math.exp(-(degrees - onset) * gain / max));

const clamp = (value: number, limit: number): number => Math.min(Math.max(value, -limit), limit);

/** Joints that turn the upper body and the head towards the view. */
export class Aim {
  private readonly spine: Twist[];
  private readonly neck: Twist[];
  private readonly arms: Twist[];
  readonly twists: readonly Twist[];
  /** Turns of chest and spine in degrees, which follow the view with a delay. */
  private chest = 0;
  private waist = 0;

  constructor(bones: readonly Bone[]) {
    const twist = (name: string): Twist[] => {
      const bone = bones.findIndex(one => one.name === name);
      return bone < 0 ? [] : [{ bone, yaw: 0, pitch: 0 }];
    };
    this.spine = ['spine1', 'spine2', 'spine3', 'spine4'].flatMap(twist);
    this.neck = ['neck', 'head'].flatMap(twist);
    this.arms = ['l_upperarm', 'r_upperarm'].flatMap(twist);
    this.twists = [...this.spine, ...this.neck, ...this.arms];
  }

  /** The view has turned by `yaw`, in radians, `seconds` after the last time. The parts
   * join in from the head down, in the order of their angles. [I: the client adds them up.] */
  follow(yaw: number, seconds: number): void {
    const size = Math.abs(yaw) / DEGREES, side = Math.sign(yaw);
    const head = Math.min(capacity(HEAD, size), size);
    const chest = Math.min(capacity(CHEST, size), size - head);
    // The feet hold the pelvis in place, so the lowest joint of the spine takes its share.
    const waist = Math.min(capacity(SPINE, size) + capacity(PELVIS, size), size - head - chest);
    this.chest += (chest * side - this.chest) * approach(seconds, CHEST.time);
    this.waist += (waist * side - this.waist) * approach(seconds, SPINE.time);
  }

  /** Turn by `yaw` and look up by `pitch`, both in radians. Armed players turn the
   * whole upper body, so that the weapon points where they look; `lead` and `leadUp` are
   * how far the weapon misses that. Others mostly turn the head. */
  set(yaw: number, pitch: number, armed: number, lead = 0, leadUp = 0): void {
    const strict = (clamp(yaw, Math.PI / 2) + lead) / this.spine.length * armed;
    const chest = this.chest * DEGREES / 2, waist = this.waist * DEGREES;
    const loose = 1 - armed, bodyPitch = pitch * (0.35 + 0.65 * armed) + leadUp * armed;
    const [low, middle, ...upper] = this.spine;
    // The shares of the two joints of each part are numbers of the prefab as well.
    if (low) low.yaw = strict + waist * 0.45 * loose;
    if (middle) middle.yaw = strict + waist * 0.55 * loose;
    for (const twist of upper) twist.yaw = strict + chest * loose;
    // Turning around the right axis tips the player forwards.
    for (const twist of this.spine) twist.pitch = -bodyPitch / this.spine.length;
    const body = this.spine.reduce((sum, twist) => sum + twist.yaw, 0);
    this.face(clamp(yaw - body, HEAD_LIMIT * DEGREES), pitch - bodyPitch);
  }

  /** Turn the neck and the head by these angles against the chest. */
  face(yaw: number, pitch: number): void {
    for (const twist of this.neck) {
      twist.yaw = yaw / this.neck.length;
      twist.pitch = -pitch / this.neck.length;
    }
  }

  /** Lower both arms by these angles. They turn around the line between the shoulders, so
   * the hands stay together. */
  lower(left: number, right: number): void {
    this.arms.forEach((twist, i) => { twist.pitch = i === 0 ? left : right; });
  }
}

/** The poses of all weapons for a fast run take over between these speeds. */
const RUN_FROM = 5.1, RUN_FULL = 5.4;
/** A run begins above the middle of them, and only ends below this speed. */
const RUN_BEGINS = 5.2, RUN_ENDS = 4.7;
/** Seconds of the change, as long as the game fades the sprint pose of rifles. */
const RUN_FADE = 0.25;

/** Speed for the pose of the hands. Its trees go from the usual hold to the one for a run
 * within 0.2 metres per second, so a runner just at that speed would throw the weapon from
 * one into the other. [I: how the game prevents that is not known.] */
export class Run {
  private on = false;
  /** How much the player runs fast, from 0 to 1. */
  share = 0;

  /** Returns the speed for the trees. Without time in between it takes the goal at once. */
  update(pace: number, seconds: number, fresh: boolean): number {
    this.on = pace > (this.on && !fresh ? RUN_ENDS : RUN_BEGINS);
    const goal = Number(this.on), step = fresh ? 1 : seconds / RUN_FADE;
    this.share += clamp(goal - this.share, step);
    if (this.share === 0) return Math.min(pace, RUN_FROM);
    // The state machine knows a fall by its speed.
    return this.share === 1 ? Math.max(pace, RUN_FULL) : RUN_FROM + (RUN_FULL - RUN_FROM) * this.share;
  }
}

/** Arms that hold something lag behind the body when it goes up and down. The prefab of the
 * player has a section "Arm Secondary Motion" with this stiffness and damping, per second
 * squared and per second. [I: the formula, and that the arms swing around the shoulders.] */
const STIFFNESS = 250, DAMPING = 25;
/** Metres from the shoulders to the hands, and the largest lag in metres. */
const REACH = 0.45, MAX_LAG = 0.07;
/** Seconds of a step of the spring, and the longest time that it follows. */
const SPRING_STEP = 1 / 120, SPRING_REST = 0.12;

export class Sway {
  private body = NaN;
  private arms = 0;
  private speed = 0;

  /** The shoulders are at this height, `seconds` after the last time. Returns by which angle
   * the arms hang behind, positive for down. */
  update(height: number, seconds: number): number {
    if (Number.isNaN(this.body) || seconds <= 0 || seconds > SPRING_REST) {
      this.body = this.arms = height;
      this.speed = 0;
      return 0;
    }
    const steps = Math.ceil(seconds / SPRING_STEP), dt = seconds / steps;
    const from = this.body, rise = (height - from) / seconds;
    for (let i = 1; i <= steps; i++) {
      this.speed += ((from + rise * dt * i - this.arms) * STIFFNESS + (rise - this.speed) * DAMPING) * dt;
      this.arms += this.speed * dt;
    }
    this.body = height;
    this.arms = height + clamp(this.arms - height, MAX_LAG);
    return Math.atan((height - this.arms) / REACH);
  }
}
