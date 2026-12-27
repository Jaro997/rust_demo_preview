import * as THREE from 'three';
import type { Vec3 } from '../../replay/types.ts';
import { HARD, type Gait } from '../../audio/footsteps.ts';
import type { Foot } from '../../audio/gait.ts';
import { LayerPlayer, Parameters } from './animator.ts';
import { ArmsPlayer, SprintPlayer } from './arms.ts';
import { FAR_KIND, FINE_KIND, type Crowd, type Member } from './crowd.ts';
import { EmotePlayer, type Emote } from './emotes.ts';
import { dressedMeshes, loadLook, modelLevel, release, shapesOf, type Look, type Outfit } from './look.ts';
import { Aim, Motion, PLAYER, POSE, Run, Sway, wrap, type Sample } from './motion.ts';
import { Placed, Pose, chainOf, turnOf } from './pose.ts';
import type { PlayerFiles } from './playerFiles.ts';
import type { FigureLimits } from './quality.ts';
import type { Held } from './rig.ts';
import { BoneTexture, type Skeletons } from './skeletons.ts';
import { StandIn } from './standIn.ts';

/** What the recording says about a player at one moment. */
export interface PlayerState extends Sample {
  /** Bits of the player, as opposed to those of the pose. */
  readonly status: number;
  readonly poseType: number;
  readonly ladder: number;
  readonly water: number;
  /** How a seat is turned, or null. */
  readonly seat: THREE.Quaternion | null;
  readonly emote: Emote | null;
}

/** A movement that the recording reports, by the number of the game. */
export interface PlayerSignal { readonly tMs: number; readonly signal: number; readonly text: string | null }

/** Height of a standing player in metres. */
const HEIGHT = 1.8;
/** Smallest heights in pixels for each level of the meshes, finest first. */
const LEVEL_PIXELS = [420, 170, 70];
/** The shape of a weapon may be wrong by this many pixels. */
const MODEL_ERROR = 1;
/** Levels of the clothes, and error in metres of the things, in the two meshes that stand in
 * for a figure. */
const FAR_LEVEL = 2, FAR_ERROR = 0.02, FINE_LEVEL = 1, FINE_ERROR = 0.004;
/** A figure gives up a finer way to draw only below this share of the size that it needs, so
 * that it does not change back and forth. It gets the next one ready a little early. */
const KEEPS = 0.88, EARLY = 0.7, LETS_GO = 0.45;
/** Below this height in pixels the coarse triangles are enough, also for the shadow. */
export const COARSE_PIXELS = 48, COARSE_SHADOW = 260;
/** Meshes with full materials whose buffers go to the graphics card in one picture. */
const WARMS = 3;
/** Things on the body are not drawn when the player is smaller than this, in pixels. */
const CARRIED_PIXELS = 26;
/** A small figure keeps its pose until a limb would jump some pixels, but for no more than so
 * many pictures. A foot on the ground moves back as fast as the player runs. */
const MOST_KEPT = 4;
/** Below this height in pixels nobody can follow the limbs, and a pose may last longer. */
const TINY = 24, TINY_KEPT = 12;
/** Metres per second at which limbs of a player move who lies, who stands, and who does something. */
const LIES = 0.1, STANDS = 0.5, ACTS = 2;
/** Nobody sees more poses in a second than one for each of these times. */
const SHORTEST = 0.0065;
/** Seconds after which the state machines go on, so that every step is heard in time. */
const LONGEST = 0.05;

/** Whether a figure of this height keeps its pose for another picture. `seconds` is how old
 * the pose will be then, and `speed` how fast the limbs move. */
export const keepsPose = (skipped: number, seconds: number, speed: number, pixels: number, { smooth, jump }: Pick<FigureLimits, 'smooth' | 'jump'>): boolean =>
  seconds < SHORTEST || (pixels < smooth && skipped < (pixels < TINY ? TINY_KEPT : MOST_KEPT) && seconds * speed * pixels / HEIGHT < jump);

/** How a figure draws. */
export const Way = { nothing: 0, far: 1, fine: 2, full: 3 } as const;
export type Way = typeof Way[keyof typeof Way];

const FORWARD = new THREE.Vector3(0, 0, 1);
const ONE = new THREE.Vector3(1, 1, 1);
const DEGREES = Math.PI / 180;
/** Largest correction of the direction of a weapon, and of the head. */
const MAX_LEAD = 75 * DEGREES, MAX_FACE = 45 * DEGREES;
/** The upper body follows the weapon with this rate in a second, `SpineFollowSmoothSpeed`
 * of the player prefab. [I: which movement it means.] */
const FOLLOW = 32;
/** Share of the swing of the chest that the head makes up for. The runs of the game leave
 * about as much of it. */
const STEADY_HEAD = 0.8;
/** Seconds in which a gesture of the hands takes over from the body. */
const HANDS_FADE = 0.2;

const SLEEPING = PLAYER.sleeping, DOWN = PLAYER.wounded | PLAYER.incapacitated;

/** Signals of the game that start a movement of the hands. */
const TRIGGERS: Readonly<Record<number, string>> = { 0: 'attack', 1: 'attack_alt', 3: 'reload', 4: 'deploy', 10: 'throw' };
const GESTURE = 12;
/** Seconds of a signal in the past that can still show. */
const MEMORY = 5;

/** Seconds after which a weapon is ready that a player has just drawn. */
const DRAWN = 3;
/** How much the pose of the hands holds the arms and the head. */
interface Holds { readonly left: number; readonly right: number; readonly head: number }
const NONE: Holds = { left: 0, right: 0, head: 0 };
const ALL: Holds = { left: 1, right: 1, head: 1 };

const _quaternion = new THREE.Quaternion();
const _position = new THREE.Vector3();
const _direction = new THREE.Vector3();
const _bone = new THREE.Matrix4();
const UP = new THREE.Vector3(0, 1, 0);
const _matrix = new THREE.Matrix4();
const _look: Vec3 = [0, 0, 0];

/** One player: body, clothes, weapon, and how they move. */
export class Figure {
  readonly group = new THREE.Group();
  readonly world = new THREE.Matrix4();
  readonly motion = new Motion();
  private readonly files: PlayerFiles;
  private readonly shared: Skeletons;
  /** Transforms from the rest pose, three rows of four numbers for each bone. */
  private readonly skin: Float32Array;
  /** The same for the large meshes. */
  private readonly bones: BoneTexture;
  private passed = -1;
  private readonly parameters: Parameters;
  private readonly body: LayerPlayer;
  private readonly hands: LayerPlayer;
  private readonly gestures: LayerPlayer;
  private readonly emotes: EmotePlayer;
  private readonly aim: Aim;
  private readonly sway = new Sway();
  private readonly run = new Run();
  /** What the thing in the hands does with the arms, when it has movements of its own. */
  private arms: ArmsPlayer | null = null;
  private sprint: SprintPlayer | null = null;
  private held: Held | null = null;
  /** False when the first thing in the hands has come since the last moment. */
  private settled = true;
  /** How much a gesture of the hands shows. */
  private gesture = 0;
  private readonly chest: number;
  private readonly headChain: readonly number[];
  private weaponChain: readonly number[] = [];
  private readonly pose: Pose;
  private readonly layer: Pose;
  private readonly placed: Placed;
  private look?: Look;
  private signature = '';
  /** The meshes with full materials, by their level. */
  private readonly levels = new Map<number, THREE.SkinnedMesh[]>();
  private level = -1;
  /** Meshes of this level whose buffers the graphics card has. */
  private warmed = 0;
  private warming = -1;
  /** How the figure draws now. */
  way: Way = Way.nothing;
  private readonly crowd: Crowd;
  /** Row of the bones in the texture of the crowd. */
  private readonly row: number;
  private rowRevision = -1;
  /** The meshes that stand in for the figure. The one of the last clothes stays until the new
   * one is there. */
  private far?: StandIn;
  private lastFar?: StandIn;
  private fine?: StandIn;
  private armed = 0;
  private lead = 0;
  private leadUp = 0;
  private aiming = 0;
  /** Pictures since the last pose. */
  private skipped: number;
  private version = -1;
  private time = 0;
  /** Seconds since the last pose, and since the last step of the state machines. */
  private waited = 0;
  private late = 0;
  private lying = false;
  /** What the recording says now, for the next step of the state machines. */
  private relaxed = false;
  private flags = 0;
  private water = 0;
  private ladder = 0;
  private poseType = 0;
  private stowed = false;
  /** Grows with each new pose. */
  revision = 0;
  disposed = false;

  constructor(files: PlayerFiles, shared: Skeletons, crowd: Crowd) {
    this.files = files;
    this.shared = shared;
    this.crowd = crowd;
    this.row = crowd.bones.take();
    // Figures that skip pictures do not all move in the same one.
    this.skipped = this.row & 3;
    const { rig } = shared;
    const count = rig.bones.length;
    this.skin = new Float32Array(count * 12);
    this.bones = new BoneTexture(count);
    this.parameters = new Parameters(rig.controller);
    const layer = (name: string): LayerPlayer => {
      const found = rig.controller.layers.find(one => one.name === name);
      if (!found) throw new Error(`the skeleton has no layer ${name}`);
      return new LayerPlayer(rig.controller, found, count, files.clip);
    };
    this.body = layer('Body');
    this.hands = layer('Hands');
    this.gestures = layer('Gestures');
    this.emotes = new EmotePlayer(rig, count, files.clip);
    this.aim = new Aim(rig.bones);
    this.chest = shared.byName.get('spine4') ?? 0;
    this.headChain = chainOf(rig.bones, shared.byName.get('head') ?? 0);
    this.pose = new Pose(count);
    this.layer = new Pose(count);
    this.placed = new Placed(count);
    this.group.matrixAutoUpdate = this.group.matrixWorldAutoUpdate = false;
  }

  /** It went or turned since the last picture. */
  moved = false;
  /** The clothes could not be loaded. */
  failed = false;

  /** Clothes and movements are there. */
  get ready(): boolean { return this.look !== undefined && this.revision > 0; }

  /** Load what the player has on now. The old clothes stay until the new ones are there. */
  wear(outfit: Outfit): void {
    const signature = JSON.stringify(outfit);
    if (signature === this.signature) return;
    this.signature = signature;
    void loadLook(this.files, this.shared, outfit).then(look => {
      if (this.disposed || this.signature !== signature) { release(look); return; }
      const first = this.look === undefined;
      this.undress();
      this.look = look;
      this.hold(look.held, first);
      this.waited = Infinity;
      this.files.settled();
    }, () => {
      // Try again with the next change.
      this.failed = true;
    });
  }

  /** Move as this thing in the hands wants it. The `first` one is there already. */
  private hold(held: Held | null, first: boolean): void {
    // Other clothes are no reason to draw the weapon again.
    if (held === this.held) return;
    this.held = held;
    const { files, shared } = this, count = shared.rig.bones.length;
    this.hands.overrides = held?.clips ?? {};
    this.arms = held?.arms ? new ArmsPlayer(held.arms, count, files.clip) : null;
    this.sprint = held?.sprint ? new SprintPlayer(held.sprint, count, files.clip) : null;
    this.weaponChain = chainOf(shared.rig.bones, shared.byName.get(held?.bone ?? '') ?? 0);
    if (!first) return;
    this.arms?.update(DRAWN, false, false);
    this.settled = false;
  }

  /** Begin a movement that the recording reports. */
  private signal({ signal, text }: PlayerSignal): void {
    const trigger = TRIGGERS[signal];
    if (trigger && this.arms) this.arms.signal(signal);
    else if (trigger) this.parameters.fire(trigger);
    else if (signal === GESTURE && text) this.hands.show(text, 0.15);
  }

  /** Follow the player. Cheap, and needed for every player in every frame, so that a
   * figure that comes into view is in the middle of its movement. */
  follow(state: PlayerState, seconds: number, signals: readonly PlayerSignal[], timeMs: number): boolean {
    const { motion } = this, { flags, status } = state;
    const mounted = (flags & POSE.mounted) !== 0, seat = mounted ? state.seat : null;
    let look = state.look, ahead = NaN;
    if (seat) {
      const upright = _direction.set(0, 0, 1).applyQuaternion(seat);
      ahead = Math.atan2(upright.x, upright.z);
      // The body leans with a vehicle, so the view counts from there.
      _direction.set(look[0], look[1], look[2]).applyQuaternion(_quaternion.copy(seat).invert()).applyAxisAngle(UP, ahead).toArray(_look);
      look = _look;
    }
    const fresh = motion.update(state, seconds, look);
    this.time = timeMs;
    this.emotes.follow(state.emote, timeMs, seconds, fresh);
    if (seat) motion.body = ahead;
    this.lying = (status & SLEEPING) !== 0 || (flags & POSE.sleeping) !== 0 || ((status & DOWN) !== 0 && (flags & POSE.crawling) === 0);
    if (this.lying) motion.body = motion.view;
    const aims = (flags & POSE.aiming) !== 0;
    this.relaxed = (flags & POSE.relaxed) !== 0 && !aims;
    this.flags = flags;
    this.water = state.water;
    this.ladder = state.ladder;
    this.poseType = state.poseType;
    const share = fresh || !this.settled ? 1 : 1 - Math.exp(-seconds / 0.09);
    this.settled = true;
    this.aiming += (Number(aims) - this.aiming) * share;
    const free = (flags & POSE.onLadder) === 0 && !mounted && state.water < 0.65 && !this.lying && !this.emotes.hidesHeld;
    this.armed += ((free ? this.points(this.relaxed, aims) : 0) - this.armed) * share;
    const { elements } = this.world, [a, b, x, y, z] = [elements[0], elements[8], elements[12], elements[13], elements[14]];
    if (seat) this.world.makeRotationFromQuaternion(seat);
    else this.world.makeRotationY(motion.body);
    this.world.setPosition(state.feet[0], state.feet[1], state.feet[2]);
    this.moved = Math.abs(elements[0] - a) + Math.abs(elements[8] - b) + Math.abs(elements[12] - x) + Math.abs(elements[13] - y) + Math.abs(elements[14] - z) > 1e-4;
    if (fresh) this.restart(signals, timeMs);
    else {
      this.waited += seconds;
      this.late += seconds;
      const before = timeMs - seconds * 1000;
      for (const signal of signals) if (signal.tMs > before && signal.tMs <= timeMs) this.signal(signal);
    }
    return fresh;
  }

  /** Tell the state machines about the player. */
  private tell(seconds: number, fresh: boolean): void {
    const { motion, parameters, flags, relaxed } = this;
    const has = (flag: number): boolean => (flags & flag) !== 0;
    const mounted = has(POSE.mounted);
    // Legs that turn on the spot carry the body, so steps come from the way alone.
    const turned = motion.view - motion.body;
    const sin = Math.sin(turned), cos = Math.cos(turned);
    parameters.set('forward', motion.forward * cos + motion.right * sin);
    parameters.set('right', motion.right * cos - motion.forward * sin);
    parameters.set('speed', this.run.update(motion.pace, seconds, fresh));
    parameters.set('up', motion.up);
    parameters.set('aiming', this.aiming < 0.01 ? 0 : this.aiming > 0.99 ? 1 : this.aiming);
    parameters.set('ducked', has(POSE.ducked));
    parameters.set('grounded', has(POSE.onGround) || mounted || motion.airborne < 0.08);
    parameters.set('nonGroundedTime', motion.airborne);
    parameters.set('onLadder', has(POSE.onLadder));
    parameters.set('ladderType', this.ladder);
    parameters.set('waterlevel', this.water);
    parameters.set('crawling', has(POSE.crawling));
    parameters.set('onPhone', has(POSE.onPhone));
    parameters.set('hasParachute', has(POSE.parachute));
    parameters.set('waitingToCatch', has(POSE.catching));
    parameters.set('posing', mounted);
    parameters.set('poseType', this.poseType);
    parameters.set('vehicleAimYawSpeed', 1);
    parameters.set('relaxGunPose', relaxed);
    parameters.set('relaxFloat', relaxed && motion.pace < 2 ? 1 : 0);
    parameters.set('turning', motion.turning);
    parameters.set('turnPhase', Math.min(motion.turnPhase, 1));
    parameters.set('turnAngle', motion.turnAngle);
    parameters.set('turnCrouch', motion.crouch);
  }

  /** How strictly the upper body turns to the view, from 0 to 1. */
  private points(relaxed: boolean, aiming: boolean): number {
    const { held, motion, run } = this;
    if (held?.muzzle) return relaxed ? 0 : aiming ? 1 : 1 - run.share;
    // Tools do so for a player who aims or is slow. [I: evenly less up to this speed.]
    const slow = held?.arms?.lookSpeed;
    return slow ? aiming ? 1 : Math.max(1 - motion.pace / slow, 0) : 0;
  }

  private restart(signals: readonly PlayerSignal[], timeMs: number): void {
    for (const layer of [this.body, this.hands, this.gestures]) layer.reset();
    this.arms?.reset();
    this.sprint?.reset();
    this.parameters.clearTriggers();
    this.tell(0, true);
    // Let the machine find the state that this moment belongs to.
    for (let i = 0; i < 4; i++) this.step(0.4);
    // A reload that began before this moment goes on.
    let at = NaN;
    for (const signal of signals) {
      if (signal.tMs > timeMs || signal.tMs < timeMs - MEMORY * 1000) continue;
      if (!Number.isNaN(at)) this.step((signal.tMs - at) / 1000);
      this.signal(signal);
      at = signal.tMs;
    }
    if (!Number.isNaN(at)) {
      this.step(0);
      this.step((timeMs - at) / 1000);
    }
    this.late = 0;
    this.waited = Infinity;
  }

  /** The feet that came down in the last `animate`, `ahead` seconds early, and how many
   * seconds ago. */
  steps(ahead: number, found: (foot: Foot, gait: Gait, ago: number) => void): void {
    if (this.lying) return;
    const gait = this.body.state === 'Swim' ? 'swim' : this.parameters.get('relaxFloat') ? 'walk' : this.motion.pace >= HARD ? 'sprint' : 'jog';
    this.body.steps(ahead, (right, ago) => { found(right ? 'right' : 'left', gait, ago); });
  }

  private step(seconds: number): void {
    this.body.update(seconds, this.parameters);
    this.hands.update(seconds, this.parameters);
    this.gestures.update(seconds, this.parameters);
    this.parameters.pass(seconds);
    const busy = !this.hands.state.includes('dle');
    this.gesture = Math.min(Math.max(this.gesture + (busy ? seconds : -seconds) / HANDS_FADE, 0), 1);
    this.arms?.update(seconds, this.aiming > 0.5, this.emotes.active || busy);
    this.sprint?.update(seconds, this.motion.pace);
  }

  /** Give the figure its pose. `pixels` is its height on the screen. A small one moves in
   * steps. True when the state machines went on. */
  animate(pixels: number, limits: FigureLimits): boolean {
    if (this.version !== this.files.version) {
      this.version = this.files.version;
      this.emotes.loaded(this.time);
      this.waited = Infinity;
    }
    // A paused replay needs no new pose.
    if (this.waited === 0) return false;
    const limbs = this.lying ? LIES : this.motion.pace + (this.hands.state.startsWith('Idle') ? STANDS : ACTS);
    const keeps = keepsPose(++this.skipped, this.waited, limbs, pixels, limits);
    if (keeps && this.late < LONGEST) return false;
    this.tell(this.late, false);
    this.step(this.late);
    this.late = 0;
    if (!keeps) this.repose();
    return true;
  }

  private repose(): void {
    const passed = this.waited;
    this.waited = this.skipped = 0;
    const { rig, rest } = this.shared;
    const { pose, layer, placed } = this;
    if (this.lying) {
      const { sleeping, wounded } = rig;
      this.gestures.overrides = this.parameters.get('ducked') || !this.sleeps ? wounded : sleeping;
      if (!this.gestures.sample(pose, rest)) return;
      placed.place(rig.bones, pose);
    } else {
      // A weapon takes three quarters of all bones from the pose of the hands alone, so the
      // body need not work them out.
      const covers = this.carries && this.running === 0 && this.hands.sample(layer, rest);
      if (!this.body.sample(pose, rest, covers ? this.shared.free : null)) return;
      if (covers) pose.mix(layer, 1, this.hands.only);
      const share = covers ? ALL : this.holdArms();
      if (this.emotes.active) this.emotes.apply(pose, layer, rest);
      this.point(passed, this.emotes.active ? NONE : share);
    }
    placed.matrices(this.shared.placed, this.skin);
    this.stow();
    this.revision++;
  }

  /** A weapon that an emote hides shrinks to a point in the mesh for the distance and in
   * the shadow. No clothes hang on its bone. */
  private stow(): void {
    this.stowed = this.emotes.hidesHeld && !this.lying;
    const bone = this.stowed && this.look?.held ? this.shared.byName.get(this.look.held.bone) : undefined;
    if (bone === undefined) return;
    const { skin, placed: { position } } = this;
    for (let row = 0; row < 3; row++) for (let k = 0; k < 4; k++) skin[bone * 12 + row * 4 + k] = k < 3 ? 0 : position[bone * 3 + row];
  }

  sleeps = false;

  /** The pose of the hands holds the thing, which has no movements of the arms itself. */
  private get carries(): boolean { return this.held !== null && !this.arms && Object.keys(this.held.clips).length > 0; }

  /** How much a long weapon is in its pose for a fast run. */
  private get running(): number { return this.sprint ? this.sprint.weight * (1 - this.aiming) : 0; }

  /** Lay what the hands do over the movement of the body. Returns how much it holds the
   * left arm, the right arm, and the head. */
  private holdArms(): Holds {
    const { pose, layer, hands, arms, held } = this;
    const { rest } = this.shared;
    let left = 0, right = 0, head = 0;
    if (arms) {
      [left, right] = arms.apply(pose, layer, rest, this.motion.pace);
      // An attack of most tools takes the head as well.
      if (held?.arms?.both?.includes(this.headChain.at(-1) ?? 0)) head = left;
    }
    // Without movements of its own, a thing leaves the arms to the body. So do empty hands.
    const share = this.carries ? 1 : this.gesture;
    if (share > 0 && hands.sample(layer, rest)) {
      const run = this.running;
      if (run > 0) {
        pose.mix(layer, share, this.shared.exceptLeft);
        pose.mix(layer, share * (1 - run), this.shared.leftArm);
        this.sprint?.apply(pose, rest, run * share);
      } else pose.mix(layer, share, hands.only);
      left = Math.max(left, share * (1 - run));
      right = Math.max(right, share);
      head = Math.max(head, share);
    }
    return { left, right, head };
  }

  /** Turn the upper body to the view, and the weapon with it. */
  private point(passed: number, holds: Holds): void {
    const { rig } = this.shared;
    const { motion, aim, pose, placed, armed } = this;
    // A dance holds the whole body.
    const { turns: loose } = this.emotes;
    const yaw = wrap(motion.view - motion.body) * loose;
    const pitch = motion.pitch * loose;
    aim.follow(yaw, passed);
    const muzzle = this.held?.muzzle;
    if (passed === Infinity) this.lead = this.leadUp = 0;
    // While a hand is off the weapon, its direction says nothing.
    if (muzzle && holds.right > 0 && armed > 0.05 && (this.arms ? this.arms.idle : this.hands.state.startsWith('Idle'))) {
      const turns = passed === Infinity ? 3 : 1, share = 1 - Math.exp(-passed * FOLLOW);
      for (let i = 0; i < turns; i++) {
        aim.set(yaw, pitch, armed, this.lead, this.leadUp);
        const [side, up] = this.direction(this.weaponChain, _direction.set(...muzzle.direction));
        this.lead = limit(this.lead + wrap(yaw - side) * share, MAX_LEAD);
        this.leadUp = limit(this.leadUp + (motion.pitch - up) * share, MAX_LEAD);
      }
    }
    aim.set(yaw, pitch, armed, this.lead, this.leadUp);
    const steady = holds.head * STEADY_HEAD;
    if (steady > 0) {
      // The pose of the hands holds the head still against the chest, which swings. The game
      // turns the head to the view. [I: the client does; the run without a weapon leaves
      // little of the swing to the head as well.]
      aim.face(0, 0);
      const [side, up] = this.direction(this.headChain, _direction.copy(this.shared.face));
      aim.face(limit(wrap(yaw - side) * steady, MAX_FACE), limit((pitch - up) * steady, MAX_FACE));
    }
    const lag = this.sway.update(this.world.elements[13] + placed.position[this.chest * 3 + 1], passed);
    aim.lower(lag * holds.left, lag * holds.right);
    placed.place(rig.bones, pose, aim.twists);
  }

  /** Where `direction` of the last bone of a chain points in the frame of the player: angle
   * around the up axis, and above the horizon. */
  private direction(chain: readonly number[], direction: THREE.Vector3): [side: number, up: number] {
    const { x, y, z } = direction.applyQuaternion(turnOf(chain, this.pose, this.aim.twists, _quaternion)).normalize();
    return [Math.atan2(x, z), Math.asin(Math.min(Math.max(y, -1), 1))];
  }

  /** Choose how to draw the figure at this height on the screen, and bring everything into its
   * place. `full` allows the materials of the game. The one with `fine` may have the better
   * one of the two other meshes, and with `instead` the materials show until that is made. */
  draw(pixels: number, full: boolean, fine: boolean, instead: boolean, limits: FigureLimits): Way {
    const { look } = this;
    if (!look) return this.way = Way.nothing;
    if (this.row >= 0 && (this.far?.member ?? this.lastFar?.member)) {
      this.crowd.bones.move(this.row, this.world, this.rowRevision === this.revision ? null : this.skin);
      this.rowRevision = this.revision;
    }
    if (fine && pixels > limits.fine * EARLY) this.fine ??= this.standIn(FINE_KIND, FINE_LEVEL, FINE_ERROR, false);
    else if (this.fine && pixels < limits.fine * LETS_GO) { this.fine.dispose(); this.fine = undefined; }
    const before = this.way, far = this.drawnFar;
    const wants = full && pixels >= limits.full * (before === Way.full ? KEEPS : 1) ? Way.full
      : pixels >= limits.fine * (before === Way.fine ? KEEPS : 1) ? Way.fine : Way.far;
    let way: Way = wants;
    if (way === Way.fine && !this.fine?.ready) way = instead || !far ? Way.full : Way.far;
    if (way === Way.far && !far) way = this.fine?.ready ? Way.fine : Way.full;
    if (way === Way.full) {
      const other = this.fine?.ready ? Way.fine : far ? Way.far : Way.nothing;
      way = this.drawFull(look, pixels, before !== Way.full && other !== Way.nothing) ? Way.full : other;
    } else this.warming = -1;
    return this.way = way;
  }

  /** Get the meshes with the materials of the game ready. False while the graphics card still
   * lacks some of their buffers, and another mesh has to stand in. */
  private drawFull(look: Look, pixels: number, slowly: boolean): boolean {
    const { group, shared } = this;
    const found = LEVEL_PIXELS.findIndex(limit => pixels >= limit);
    const level = Math.min(found < 0 ? LEVEL_PIXELS.length : found, look.levels - 1);
    let meshes = this.levels.get(level);
    if (!meshes) this.levels.set(level, meshes = dressedMeshes(look, level, this.bones));
    const perMetre = pixels / HEIGHT;
    for (const { model, held, meshes: own, bone, offset, world } of look.carried) {
      const visible = held ? !this.stowed : pixels >= CARRIED_PIXELS;
      const finest = modelLevel(model.levels, MODEL_ERROR / perMetre);
      for (const { mesh, part } of own) {
        mesh.visible = visible;
        mesh.geometry = part.levels[Math.min(finest, part.levels.length - 1)];
      }
      if (slowly) world.makeScale(0, 0, 0); else this.boneMatrix(bone, world).multiply(offset);
    }
    if (slowly) {
      if (this.warming !== level) { this.warming = level; this.warmed = 0; }
      const things = look.carried.flatMap(({ meshes: own }) => own.map(({ mesh }) => mesh)), all = [...meshes, ...things];
      if (this.warmed < all.length) {
        for (const mesh of meshes) mesh.skeleton = shared.nowhere;
        group.children = all.slice(this.warmed, this.warmed += WARMS);
        this.level = -1;
        return false;
      }
      for (const { bone, offset, world } of look.carried) this.boneMatrix(bone, world).multiply(offset);
    }
    this.warming = -1;
    if (this.passed !== this.revision) { this.passed = this.revision; this.bones.set(this.skin); }
    if (level !== this.level) {
      this.level = level;
      for (const mesh of meshes) { mesh.skeleton = this.bones; mesh.matrixWorld = this.world; }
      group.children = [...meshes, ...look.carried.flatMap(({ meshes: own }) => own.map(({ mesh }) => mesh))];
    }
    return true;
  }

  /** The graphics card gets buffers of this figure although another mesh shows. */
  get warms(): boolean { return this.warming >= 0; }

  /** It has no mesh that stands in yet, and can only show with the materials of the game. */
  get bare(): boolean { return this.row >= 0 && !this.caster; }

  /** Its many meshes with the materials of the game are in the picture. */
  get costly(): boolean { return this.way === Way.full || this.warms; }

  /** The mesh for the distance, of these clothes or of the last ones. */
  private get drawnFar(): Member | undefined { return (this.far?.ready ? this.far : this.lastFar)?.member; }

  /** The place in the crowd that draws the figure now. */
  get member(): Member | undefined { return this.way === Way.fine ? this.fine?.member : this.way === Way.far ? this.drawnFar : undefined; }

  /** The mesh that throws the shadow at every distance. */
  get caster(): Member | undefined { return this.drawnFar; }

  /** The place of a bone in the world. */
  boneMatrix(bone: number, out: THREE.Matrix4): THREE.Matrix4 {
    return out.multiplyMatrices(this.world, this.placed.matrix(bone, _bone));
  }

  private standIn(kind: typeof FAR_KIND, level: number, error: number, rough: boolean): StandIn | undefined {
    if (!this.look || this.row < 0) return undefined;
    return new StandIn(this.crowd, kind, this.row, shapesOf(this.look, this.shared, level, error, rough), this.files.prepare);
  }

  /** The mesh of this figure that still needs work, if any. The one for the distance and for
   * the shadow comes first. */
  get unfinished(): StandIn | undefined {
    this.far ??= this.standIn(FAR_KIND, FAR_LEVEL, FAR_ERROR, true);
    if (this.far?.ready && this.lastFar) { this.lastFar.dispose(); this.lastFar = undefined; }
    return this.far?.busy ? this.far : this.fine?.busy ? this.fine : undefined;
  }

  /** Look for textures that came after the pictures were painted. */
  refresh(): boolean {
    const far = this.far?.refresh() ?? false;
    return (this.fine?.refresh() ?? false) || far;
  }

  /** The graphics card has lost the pictures. */
  forget(): void {
    for (const one of [this.far, this.lastFar, this.fine]) one?.dispose();
    this.far = this.lastFar = this.fine = undefined;
    this.rowRevision = this.level = this.warming = -1;
    this.way = Way.nothing;
  }

  /** Where the shot leaves the weapon, in the world, with z along the barrel. */
  muzzle(out: THREE.Matrix4): boolean {
    const muzzle = this.look?.held?.muzzle;
    const thing = this.look?.carried.find(one => one.held && !one.part);
    if (!muzzle || !thing) return false;
    _quaternion.setFromUnitVectors(FORWARD, _direction.set(...muzzle.direction));
    out.compose(_position.set(...muzzle.position), _quaternion, ONE).premultiply(thing.offset).premultiply(this.boneMatrix(thing.bone, _matrix));
    return true;
  }

  /** Place of the head, in the world. */
  headPlace(out: THREE.Vector3): void { out.setFromMatrixPosition(this.boneMatrix(this.headChain.at(-1) ?? 0, _matrix)); }

  /** Place of the thing in the hands, in the world. */
  heldPlace(out: THREE.Matrix4): boolean {
    const thing = this.look?.carried.find(one => one.held && !one.part);
    if (thing) this.boneMatrix(thing.bone, out).multiply(thing.offset);
    return thing !== undefined;
  }

  private undress(): void {
    if (this.look) release(this.look);
    this.look = undefined;
    // Until the new clothes are painted, the old ones still show from afar and as a shadow.
    if (this.far?.ready) { this.lastFar?.dispose(); this.lastFar = this.far; } else this.far?.dispose();
    this.fine?.dispose();
    this.far = this.fine = undefined;
    this.levels.clear();
    this.level = this.warming = -1;
    this.group.children = [];
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.undress();
    this.forget();
    this.crowd.bones.give(this.row);
    this.bones.dispose();
    this.group.removeFromParent();
  }
}

const limit = (angle: number, most: number): number => Math.min(Math.max(angle, -most), most);
