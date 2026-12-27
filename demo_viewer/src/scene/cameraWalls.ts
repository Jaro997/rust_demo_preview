import * as THREE from 'three';
import type { Hit } from './solids/solidShape.ts';

/** What is this near in front of a wall goes with it, in metres. */
const GAP = 0.1;
/** Ends of the body beside and above the point that the camera looks at, in metres. */
const BESIDE = 0.35, ABOVE = 0.65;
/** What covers the player for a shorter time than this, such as a pillar, stays. */
const PASSING_MS = 120;
/** What has covered him comes back only after he was free for this time. So nothing
 * flickers while he runs past the doors and corners of a base. */
const HOLD_MS = 500;
/** A player who is farther away than this many metres at once is another one. */
const JUMP = 3;

const UP = new THREE.Vector3(0, 1, 0);
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _side = new THREE.Vector3();
const _start = new THREE.Vector3();
const _hit: Hit = { distance: 0, x: 0, y: 0, z: 0 };
const _from = new THREE.Vector3();
const _back = new THREE.Vector3();

/** Shortens `hit` to the first wall on the way from a point along a unit vector. */
export type CastWalls = (from: Readonly<THREE.Vector3>, way: Readonly<THREE.Vector3>, hit: Hit) => void;

/** Finds the walls between the follow camera and its player. */
export class CameraWalls {
  private readonly cast: CastWalls;
  private readonly now: () => number;
  private readonly last = new THREE.Vector3(Infinity, 0, 0);
  /** What the rays found lately, and what of it lasted. */
  private found: { time: number; free: number; lasting: number }[] = [];

  constructor(cast: CastWalls, now: () => number = () => performance.now()) {
    this.cast = cast;
    this.now = now;
  }

  /** Metres of `distance` from the player along the unit vector `direction` that no wall
   * crosses. Short changes do not count. */
  free(focus: Readonly<THREE.Vector3>, direction: Readonly<THREE.Vector3>, distance: number): number {
    const time = this.now();
    if (focus.distanceTo(this.last) > JUMP) this.found = [];
    this.last.copy(focus);
    // A way without a wall stays free when the camera goes farther away.
    const room = this.room(focus, direction, distance), free = room < distance ? room : Infinity;
    this.found = this.found.filter(result => time - result.time < HOLD_MS);
    const lasting = this.found.reduce((most, result) => time - result.time < PASSING_MS ? Math.max(most, result.free) : most, free);
    this.found.push({ time, free, lasting });
    return this.found.reduce((least, result) => Math.min(least, result.lasting), distance);
  }

  /** The same for this moment alone. Less than `enough` metres need not be exact. */
  room(focus: Readonly<THREE.Vector3>, direction: Readonly<THREE.Vector3>, distance: number, enough = 0): number {
    let free = this.way(focus, direction, distance);
    if (free < enough) return free;
    _right.crossVectors(direction, UP);
    if (_right.lengthSq() < 1e-6) _right.set(1, 0, 0);
    _up.crossVectors(_right.normalize(), direction);
    for (const [axis, far] of [[_right, BESIDE], [_right, -BESIDE], [_up, ABOVE], [_up, -ABOVE]] as const) {
      _side.copy(axis).multiplyScalar(Math.sign(far));
      // Next to a wall this side of the body is nearer.
      const side = Math.min(Math.abs(far), this.way(focus, _side, Math.abs(far) + GAP));
      free = Math.min(free, this.way(_start.copy(focus).addScaledVector(_side, side), direction, free));
    }
    return free;
  }

  /** Free metres of the way back to `focus` from the place that is `distance` away from it in
   * a direction. The place itself can be inside a wall, and what stands around `focus` ends
   * the way. */
  outside(focus: Readonly<THREE.Vector3>, direction: Readonly<THREE.Vector3>, distance: number): number {
    return this.way(_from.copy(focus).addScaledVector(direction, distance), _back.copy(direction).negate(), distance);
  }

  private way(from: Readonly<THREE.Vector3>, direction: Readonly<THREE.Vector3>, distance: number): number {
    _hit.distance = distance;
    this.cast(from, direction, _hit);
    return _hit.distance < distance ? Math.max(0, _hit.distance - GAP) : distance;
  }
}
