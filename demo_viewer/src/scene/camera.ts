import * as THREE from 'three';
import type { Vec3 } from '../replay/types.ts';

/** Default fly speed in metres per second and default vertical field of view in
 * degrees. The settings show the same defaults. */
export const DEFAULT_CAMERA_SPEED = 12;
export const DEFAULT_CAMERA_FOV = 60;
export const MIN_CAMERA_SPEED = 0.25;
export const MAX_CAMERA_SPEED = 300;
/** Fly speeds in metres per second that the settings stop at. */
export const FLY_SPEEDS: readonly number[] = [0.25, 0.5, 1, 2, 3, 5, 8, 12, 18, 25, 40, 60, 90, 140, 200, 300];

/** Look rotation in radians per pixel, before the sensitivity setting. It is the same for
 * every camera. */
const LOOK = 0.0032;
/** A larger turn from one event is a glitch of the locked mouse, not a hand movement. */
const MAX_TURN = Math.PI / 2;
/** Distance of the follow camera in metres, until the user has another one. */
const FOLLOW_DISTANCE = 4;
export const MIN_FOLLOW_DISTANCE = 1.5;
export const MAX_FOLLOW_DISTANCE = 60;
/** One notch of the wheel changes the distance by this factor. */
const DISTANCE_STEP = 1.2;
/** Smallest distance to the player when the ground is in the way. */
const ORBIT_LEAST = 0.1;
/** What is this near to the player always shows, in metres. */
const LEAST_OPEN = 0.4;
/** Less than this many metres before the camera need no cut. */
const LEAST_CUT = 0.2;
/** Pitch clamp: stay just short of straight up or straight down, where the yaw
 * axis is undefined and the view flips. */
const FLY_PITCH_LIMIT = Math.PI / 2 - 0.01;
const ORBIT_PITCH_LIMIT = Math.PI / 2 - 0.02;
/** The follow camera starts at least this far above the player, in radians. */
const FOLLOW_PITCH_MIN = 0.2, FOLLOW_PITCH_MAX = 0.9;
/** Where the follow camera looks for an open place: around the player, first low and then
 * high, in degrees. */
const TRY_AROUND: readonly number[] = [35, -35, 70, -70, 110, -110, 180];
const TRY_ABOVE: readonly number[] = [20, 45];
/** Metres without a wall that make a place open. */
const OPEN_ROOM = 2.5;
/** Where the free camera looks at explosions from: this far away and this far above, in
 * metres. The base around them may begin this far before them. */
const OVERLOOK_AWAY = 35, OVERLOOK_ABOVE = 20, OVERLOOK_BASE = 12;
/** Rates of the smoothing, per second. */
const FLY_EASE = 16, FOCUS_EASE = 12, DISTANCE_EASE = 12, EYE_EASE = 60, ZOOM_OUT_EASE = 5, ZOOM_IN_EASE = 30, OPEN_EASE = 25, CLOSE_EASE = 4;
/** Up to this playback speed player view shows each recorded aim exactly. */
const EXACT_PACE = 0.5;
/** A target that jumps farther than this (metres) is a seek or a teleport. */
const SNAP_DISTANCE = 12;
/** Hands and weapon belong to the view of the player. They go when the user looks this
 * far away from it. */
const HANDS_ANGLE = THREE.MathUtils.degToRad(3);

const FORWARD: readonly string[] = ['KeyW'], BACK: readonly string[] = ['KeyS'], LEFT: readonly string[] = ['KeyA'], RIGHT: readonly string[] = ['KeyD'];
const UP: readonly string[] = ['ShiftLeft', 'ShiftRight'], DOWN: readonly string[] = ['KeyC', 'ControlLeft', 'ControlRight'];
/** Keys that move the free camera. The first ones also leave a player. */
export const FLY_KEYS: ReadonlySet<string> = new Set([...FORWARD, ...BACK, ...LEFT, ...RIGHT]);
export const HEIGHT_KEYS: ReadonlySet<string> = new Set([...UP, ...DOWN]);

/** `free` flies, `orbit` circles a player, `eyes` stands at the head of a player. */
export type CameraRig = 'free' | 'orbit' | 'eyes';

/** Pose at a distance from the target that keeps the horizontal view direction.
 * The camera looks down on the target, so the ground does not hide it. */
export function orbitStart(orientation: THREE.Quaternion, least = FOLLOW_PITCH_MIN, most = FOLLOW_PITCH_MAX): { yaw: number; pitch: number } {
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(orientation);
  return {
    yaw: Math.atan2(-forward.x, -forward.z),
    pitch: THREE.MathUtils.clamp(Math.asin(THREE.MathUtils.clamp(-forward.y, -1, 1)), least, most),
  };
}

/** Fly speed after some notches of the wheel. */
export function wheelSpeed(speed: number, steps: number): number {
  let value = speed;
  for (let i = 0; i < Math.abs(steps); i++) {
    value = steps > 0 ? FLY_SPEEDS.find(step => step > value) ?? MAX_CAMERA_SPEED : FLY_SPEEDS.filter(step => step < value).at(-1) ?? MIN_CAMERA_SPEED;
  }
  return value;
}

function orbitDirection(yaw: number, pitch: number, out: THREE.Vector3): THREE.Vector3 {
  return out.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
}

type Angles = [yaw: number, pitch: number];

/** The first of some places with `enough` free metres, else the one with the most. */
function mostOpen(places: readonly Angles[], enough: number, metresAt: (...angles: Angles) => number): Angles {
  let best = places[0]!, most = -Infinity;
  for (const place of places) {
    const metres = metresAt(...place);
    if (metres <= most) continue;
    [best, most] = [place, metres];
    if (metres >= enough) break;
  }
  return best;
}

/** The camera of the viewer. Call `update` while paused as well as during playback. It
 * knows neither the mouse nor the keyboard: the page turns it and says which keys move it. */
export class FlyCamera {
  readonly camera = new THREE.PerspectiveCamera(DEFAULT_CAMERA_FOV, 1, 0.1, 30_000);
  /** Look speed relative to the default. */
  sensitivity = 1;
  /** Mouse forward looks down. */
  invert = false;
  /** Playback speed, or zero while the replay stands still. */
  pace = 0;
  /** Shortens the way from the focus to the camera when the ground blocks it. */
  clearance: ((focus: THREE.Vector3, direction: THREE.Vector3, distance: number) => number) | undefined;
  /** Metres of the same way up to the first wall. */
  walls: ((focus: THREE.Vector3, direction: THREE.Vector3, distance: number) => number) | undefined;
  /** Free metres of `distance` in a direction that the camera has not tried yet. Less than
   * `enough` need not be exact. */
  room: ((focus: THREE.Vector3, direction: THREE.Vector3, distance: number, enough: number) => number) | undefined;
  /** Free metres of the way back to a point from a place at `distance` in a direction. */
  outside: ((focus: THREE.Vector3, direction: THREE.Vector3, distance: number) => number) | undefined;

  private readonly isEditing: (target: unknown) => boolean;
  private readonly keys = new Set<string>();
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly move = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private rigValue: CameraRig = 'free';
  private speedValue = DEFAULT_CAMERA_SPEED;
  private readonly orbitTarget = new THREE.Vector3(); // desired focus (player spot)
  private readonly orbitFocus = new THREE.Vector3();  // smoothed focus the rig tracks
  private readonly orbitOffset = new THREE.Vector3();
  private orbitYaw = 0;
  private orbitPitch = 0;
  /** Distance that the user wants, and the same on its smooth way there. */
  private wantedDistance = FOLLOW_DISTANCE;
  private orbitDistance = FOLLOW_DISTANCE;
  /** Distance that draws. It is shorter than `orbitDistance` above rising ground. */
  private shownDistance = FOLLOW_DISTANCE;
  /** Metres before the player that show. Farther away the walls are cut off. */
  private open = Infinity;
  /** The follow camera takes its place at once. */
  private orbitFresh = false;
  private readonly eye = new THREE.Vector3();
  /** Where the player looks, and if the recording says it. */
  private readonly eyeTurn = new THREE.Quaternion();
  private eyeKnown = false;
  /** The user looks around from the head of the player. */
  private ownTurn = false;
  private eyeFresh = true;

  constructor(isEditing: (target: unknown) => boolean) {
    this.isEditing = isEditing;
  }

  // ---------------------- mouse and keys ----------------------

  /** Turn by a movement of the mouse in pixels. */
  turn(dx: number, dy: number): void {
    const angle = (pixels: number): number => THREE.MathUtils.clamp(pixels * LOOK * this.sensitivity, -MAX_TURN, MAX_TURN);
    const right = angle(dx), down = angle(this.invert ? -dy : dy);
    if (this.rigValue === 'orbit') {
      this.orbitYaw -= right;
      this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch + down, -ORBIT_PITCH_LIMIT, ORBIT_PITCH_LIMIT);
      this.applyOrbit();
      return;
    }
    this.euler.setFromQuaternion(this.camera.quaternion, 'YXZ');
    this.euler.y -= right;
    this.euler.x = THREE.MathUtils.clamp(this.euler.x - down, -FLY_PITCH_LIMIT, FLY_PITCH_LIMIT);
    this.euler.z = 0;
    this.camera.quaternion.setFromEuler(this.euler);
  }

  /** These keys are down and move the free camera until `drop`. */
  hold(codes: Iterable<string>): void { for (const code of codes) this.keys.add(code); }

  drop(code: string): void { this.keys.delete(code); }

  /** Forget held keys, for example when a menu takes the keyboard. */
  clearInput(): void {
    this.keys.clear();
    this.velocity.set(0, 0, 0);
  }

  private held(codes: readonly string[]): boolean { return codes.some(code => this.keys.has(code)); }

  // ---------------------- values ----------------------

  get rig(): CameraRig { return this.rigValue; }

  get speed(): number { return this.speedValue; }

  set speed(value: number) {
    if (!Number.isFinite(value) || value < 0) throw new RangeError('camera speed must be finite and nonnegative');
    this.speedValue = value;
  }

  /** Distance of the follow camera that the user wants. */
  get distance(): number { return this.wantedDistance; }

  set distance(value: number) {
    if (!Number.isFinite(value)) throw new RangeError('follow distance must be finite');
    this.wantedDistance = THREE.MathUtils.clamp(value, MIN_FOLLOW_DISTANCE, MAX_FOLLOW_DISTANCE);
  }

  /** Go some notches of the wheel away from the player, or towards the player. Towards
   * starts where the camera is, which beside a hill is nearer than wanted. */
  changeDistance(steps: number): void {
    const from = steps < 0 && this.squeezed ? Math.min(this.shownDistance, this.wantedDistance) : this.wantedDistance;
    this.distance = from * DISTANCE_STEP ** steps;
  }

  /** The ground holds the follow camera near the player. */
  private get squeezed(): boolean { return this.shownDistance < this.orbitDistance - 0.01; }

  get fov(): number { return this.camera.fov; }

  set fov(value: number) {
    if (!Number.isFinite(value) || value <= 0 || value >= 180) throw new RangeError('camera fov must be finite and within (0, 180)');
    if (value === this.camera.fov) return;
    this.camera.fov = value;
    // The scene's resize handler owns the aspect ratio; only the fov changes here.
    this.camera.updateProjectionMatrix();
  }

  /** How many times larger things look than without a sight. */
  set zoom(value: number) {
    if (value === this.camera.zoom) return;
    this.camera.zoom = value;
    this.camera.updateProjectionMatrix();
  }

  get position(): Vec3 {
    return this.camera.position.toArray();
  }

  setPosition(value: Vec3): void {
    if (!value.every(Number.isFinite)) throw new RangeError('camera position must be finite');
    this.camera.position.fromArray(value);
    this.velocity.set(0, 0, 0);
  }

  // ---------------------- rigs ----------------------

  /** Fly freely from the current spot and view direction. */
  free(): void {
    if (this.rigValue === 'free') return;
    this.rigValue = 'free';
    this.velocity.set(0, 0, 0);
    this.euler.setFromQuaternion(this.camera.quaternion, 'YXZ');
    this.euler.z = 0;
    this.camera.quaternion.setFromEuler(this.euler);
  }

  /** Circle a point, from now on and without a flight there. The camera keeps its
   * direction when the place behind the player is open, else it looks for a better one.
   * `exact`: it keeps the direction anyway. */
  orbit(focus: Vec3, exact = false): void {
    if (!focus.every(Number.isFinite)) throw new RangeError('orbit focus must be finite');
    if (this.rigValue !== 'orbit') {
      const start = exact ? orbitStart(this.camera.quaternion, -ORBIT_PITCH_LIMIT, ORBIT_PITCH_LIMIT) : orbitStart(this.camera.quaternion);
      this.orbitYaw = start.yaw;
      this.orbitPitch = start.pitch;
      this.rigValue = 'orbit';
    }
    this.orbitDistance = this.shownDistance = this.wantedDistance;
    this.orbitFresh = true;
    this.orbitTarget.fromArray(focus);
    this.orbitFocus.copy(this.orbitTarget);
    if (!exact) this.findOpenPlace();
    this.applyOrbit();
  }

  private findOpenPlace(): void {
    const { room, orbitYaw, orbitPitch, wantedDistance: distance } = this;
    if (!room) return;
    const places: Angles[] = [[orbitYaw, orbitPitch]];
    for (const above of TRY_ABOVE) for (const around of TRY_AROUND) places.push([orbitYaw + THREE.MathUtils.degToRad(around), THREE.MathUtils.degToRad(above)]);
    const enough = Math.min(OPEN_ROOM, distance);
    [this.orbitYaw, this.orbitPitch] = mostOpen(places, enough, (yaw, pitch) => room(this.orbitFocus, orbitDirection(yaw, pitch, this.orbitOffset), distance, enough));
  }

  /** Move the point that the camera circles. */
  track(focus: Vec3): void {
    this.orbitTarget.fromArray(focus);
    if (this.orbitTarget.distanceTo(this.orbitFocus) > SNAP_DISTANCE) this.orbitFocus.copy(this.orbitTarget);
  }

  /** Stand at a pair of eyes. `direction` is where the player looks, a unit vector in
   * renderer space, or null when nobody knows. `own`: the user looks around. `cut`: take
   * the place at once, because the player or the time is another one. */
  look(eye: Vec3, direction: Vec3 | null, { own, cut }: { own: boolean; cut: boolean }): void {
    if (cut || this.rigValue !== 'eyes') this.eyeFresh = true;
    this.rigValue = 'eyes';
    this.eye.fromArray(eye);
    this.ownTurn = own;
    this.eyeKnown = direction !== null;
    if (direction) {
      this.euler.set(
        THREE.MathUtils.clamp(Math.asin(THREE.MathUtils.clamp(direction[1], -1, 1)), -FLY_PITCH_LIMIT, FLY_PITCH_LIMIT),
        Math.atan2(-direction[0], -direction[2]), 0, 'YXZ');
      this.eyeTurn.setFromEuler(this.euler);
    }
    if (this.eye.distanceTo(this.camera.position) > SNAP_DISTANCE) this.eyeFresh = true;
  }

  /** Where the player looks while the user looks around, or null when both are the same. */
  get playerTurn(): THREE.Quaternion | null { return this.rigValue === 'eyes' && this.ownTurn && this.eyeKnown ? this.eyeTurn : null; }

  /** The user looks so far away that the hands of the player are not in the picture. */
  get awayFromPlayer(): boolean {
    if (this.rigValue !== 'eyes' || !this.ownTurn) return false;
    return !this.eyeKnown || this.camera.quaternion.angleTo(this.eyeTurn) > HANDS_ANGLE;
  }

  /** Go to an open place near a point, look at it, and fly on from there. */
  frameTarget(focus: Vec3): void {
    this.orbit(focus);
    this.update(0);
    this.free();
  }

  /** A place in the open with a view of a point from above. It keeps the present direction
   * when nothing stands in the way. */
  overlook(focus: Vec3): { position: Vec3; direction: Vec3 } {
    const { outside } = this, point = new THREE.Vector3(...focus), way = new THREE.Vector3();
    const distance = Math.hypot(OVERLOOK_AWAY, OVERLOOK_ABOVE), above = Math.atan2(OVERLOOK_ABOVE, OVERLOOK_AWAY), { yaw } = orbitStart(this.camera.quaternion);
    const places = [0, ...TRY_AROUND].map((around): Angles => [yaw + THREE.MathUtils.degToRad(around), above]);
    const best = outside ? mostOpen(places, distance - OVERLOOK_BASE, (...angles) => outside(point, orbitDirection(...angles, way), distance)) : places[0]!;
    orbitDirection(...best, way);
    return { position: point.addScaledVector(way, distance).toArray(), direction: way.negate().toArray() };
  }

  private applyOrbit(): void {
    orbitDirection(this.orbitYaw, this.orbitPitch, this.orbitOffset);
    this.camera.position.copy(this.orbitFocus).addScaledVector(this.orbitOffset, this.shownDistance);
    this.camera.lookAt(this.orbitFocus);
  }

  /** Metres before the camera without walls, so that none of them hides the player. */
  get cut(): number { return this.rigValue === 'orbit' && this.shownDistance - this.open > LEAST_CUT ? this.shownDistance - this.open : 0; }

  /** The largest cut that is possible from here. */
  get deepestCut(): number { return this.rigValue === 'orbit' ? Math.max(0, this.shownDistance - LEAST_OPEN) : 0; }

  /** Distance between the follow camera and its player. */
  get followDistance(): number { return this.shownDistance; }

  update(dtSeconds: number): void {
    if (!Number.isFinite(dtSeconds) || dtSeconds < 0) throw new RangeError('camera delta must be finite and nonnegative');
    // A bound camera moves on while a control has focus: only the fly keys belong to it.
    if (this.rigValue === 'orbit') this.circle(dtSeconds);
    else if (this.rigValue === 'eyes') this.stand(dtSeconds);
    else this.fly(dtSeconds);
  }

  private circle(dtSeconds: number): void {
    const ease = (rate: number): number => 1 - Math.exp(-dtSeconds * rate);
    // In a fast replay the player must not run away from the camera.
    this.orbitFocus.lerp(this.orbitTarget, ease(FOCUS_EASE * Math.max(1, this.pace)));
    const { squeezed, shownDistance: last } = this;
    this.orbitDistance += (this.wantedDistance - this.orbitDistance) * ease(DISTANCE_EASE);
    if (!squeezed) this.shownDistance = this.orbitDistance;
    this.applyOrbit();
    // Ask for the whole way at once, not for a little more in every picture.
    const way = Math.max(ORBIT_LEAST, this.clearance?.(this.orbitFocus, this.orbitOffset, Math.max(this.orbitDistance, this.wantedDistance)) ?? Infinity);
    const free = Math.min(way, this.orbitDistance), before = this.shownDistance;
    // Move back slowly, but show not even one picture from below the ground.
    this.shownDistance = Math.min(way, before + (free - before) * (this.orbitFresh ? 1 : ease(free < before ? ZOOM_IN_EASE : ZOOM_OUT_EASE)));
    this.applyOrbit();
    this.openWalls(last, ease);
    this.orbitFresh = false;
  }

  /** Move the cut to the first wall before the player. `last` is the distance of the
   * picture before. */
  private openWalls(last: number, ease: (rate: number) => number): void {
    const distance = this.shownDistance;
    const free = Math.max(LEAST_OPEN, this.walls?.(this.orbitFocus, this.orbitOffset, distance) ?? distance);
    // Without a cut there is nothing to ease while the distance changes.
    if (this.orbitFresh || (free >= distance && this.open > last - LEAST_CUT)) { this.open = free; return; }
    const open = Math.min(this.open, distance);
    this.open = open + (free - open) * ease(free < open ? OPEN_EASE : CLOSE_EASE);
  }

  private stand(dtSeconds: number): void {
    // Lag would show a shot beside its target.
    const exact = this.eyeFresh || this.pace <= EXACT_PACE;
    const share = exact ? 1 : 1 - Math.exp(-dtSeconds * EYE_EASE * this.pace);
    this.camera.position.lerp(this.eye, share);
    if (!this.ownTurn) this.camera.quaternion.slerp(this.eyeTurn, share);
    this.eyeFresh = false;
  }

  private fly(dtSeconds: number): void {
    if (this.isEditing(document.activeElement)) { this.velocity.set(0, 0, 0); return; }
    this.forward.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
    this.right.set(1, 0, 0).applyQuaternion(this.camera.quaternion);
    this.move.set(0, 0, 0);
    if (this.held(FORWARD)) this.move.add(this.forward);
    if (this.held(BACK)) this.move.sub(this.forward);
    if (this.held(RIGHT)) this.move.add(this.right);
    if (this.held(LEFT)) this.move.sub(this.right);
    if (this.held(UP)) this.move.y += 1;
    else if (this.held(DOWN)) this.move.y -= 1;
    if (this.move.lengthSq()) this.move.normalize().multiplyScalar(this.speedValue);
    this.velocity.lerp(this.move, 1 - Math.exp(-dtSeconds * FLY_EASE));
    if (!this.move.lengthSq() && this.velocity.lengthSq() < 1e-4) this.velocity.set(0, 0, 0);
    if (this.velocity.lengthSq()) this.camera.position.addScaledVector(this.velocity, Math.min(dtSeconds, 0.1));
  }
}
