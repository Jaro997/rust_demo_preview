import * as THREE from 'three';
import type { Hit } from './solidShape.ts';

/** A line ends at the latest after this many metres. */
export const FARTHEST = 300;
/** Milliseconds of one picture for new rays, and for those of players who have just come. */
const BUDGET_MS = 0.1, FIRST_BUDGET_MS = 1;
/** Doors open and walls break, so the ray of a player who stands still is as old as this
 * at most, in milliseconds. */
const REST_MS = 700;
/** Smaller movements than these need no new ray: metres, and the cosine of an angle. */
const STILL = 0.004, STRAIGHT = 1 - 1e-7;
/** Whoever is farther away than this many metres at once has jumped. */
const JUMP = 3;
/** Until its next ray a line follows the plane that it has met, up to this many times
 * nearer or farther. */
const STRETCH = 2;

/** Finds the first thing on a way. `hit.distance` holds the longest way before. */
export type Cast = (from: Readonly<THREE.Vector3>, way: Readonly<THREE.Vector3>, hit: Hit) => void;

/** Where one player looks. */
export class SightRay {
  readonly eye = new THREE.Vector3();
  readonly way = new THREE.Vector3();
  /** Number of the last picture with this player. */
  picture = 0;
  /** Eyes and direction of the last test, its time, and what it found. */
  private readonly testedEye = new THREE.Vector3();
  private readonly testedWay = new THREE.Vector3();
  private testedMs = -Infinity;
  private readonly hit: Hit = { distance: FARTHEST, x: 0, y: 0, z: 0 };
  /** Where the plane is that it has met. */
  private plane = 0;

  /** Nobody knows yet what ends it. */
  get fresh(): boolean { return this.testedMs === -Infinity; }

  aim(eye: Readonly<THREE.Vector3>, way: Readonly<THREE.Vector3>): void {
    this.eye.copy(eye);
    this.way.copy(way);
    if (eye.distanceToSquared(this.testedEye) > JUMP ** 2) this.testedMs = -Infinity;
  }

  /** Nothing has changed since the last test. */
  rests(time: number): boolean {
    return time - this.testedMs < REST_MS && this.eye.distanceToSquared(this.testedEye) < STILL ** 2 && this.way.dot(this.testedWay) > STRAIGHT;
  }

  test(cast: Cast, time: number): void {
    const { hit, eye, way } = this;
    hit.distance = FARTHEST;
    cast(eye, way, hit);
    this.plane = hit.x * eye.x + hit.y * eye.y + hit.z * eye.z + hit.distance * slope(hit, way);
    this.testedEye.copy(eye);
    this.testedWay.copy(way);
    this.testedMs = time;
  }

  /** Something ends the line. */
  get ends(): boolean { return this.hit.distance < FARTHEST; }

  /** Metres that the player sees. Zero while nobody knows. */
  get length(): number {
    const { hit, eye, way } = this;
    if (this.fresh) return 0;
    if (!this.ends) return FARTHEST;
    const distance = (this.plane - hit.x * eye.x - hit.y * eye.y - hit.z * eye.z) / slope(hit, way);
    return distance > hit.distance / STRETCH && distance < hit.distance * STRETCH ? Math.min(distance, FARTHEST) : hit.distance;
  }
}

const slope = (hit: Hit, way: Readonly<THREE.Vector3>): number => hit.x * way.x + hit.y * way.y + hit.z * way.z;

/** How far players see. Where a line starts and goes is exact in every picture; a new test
 * of what ends it comes when it is its turn, so that no picture waits for all of them. */
export class SightRays {
  private readonly cast: Cast;
  private readonly now: () => number;
  private readonly rays = new Map<string, SightRay>();
  /** Those that were tested longest ago come first. */
  private queue: string[] = [];
  private picture = 0;

  constructor(cast: Cast, now: () => number = () => performance.now()) {
    this.cast = cast;
    this.now = now;
  }

  /** Forget everybody. */
  clear(): void {
    this.rays.clear();
    this.queue = [];
  }

  /** Say where a player looks in this picture. */
  aim(key: string, eye: Readonly<THREE.Vector3>, way: Readonly<THREE.Vector3>): SightRay {
    let ray = this.rays.get(key);
    if (!ray) {
      this.rays.set(key, ray = new SightRay());
      this.queue.unshift(key);
    }
    ray.aim(eye, way);
    ray.picture = this.picture;
    return ray;
  }

  /** Test those whose turn it is, after `aim` for all players of the picture. */
  test(): void {
    const start = this.now(), waiting: string[] = [], tested: string[] = [];
    let spent = 0;
    for (const key of this.queue) {
      const ray = this.rays.get(key)!;
      if (ray.picture !== this.picture) { this.rays.delete(key); continue; }
      if (spent >= (ray.fresh ? FIRST_BUDGET_MS : BUDGET_MS) || ray.rests(start)) { waiting.push(key); continue; }
      ray.test(this.cast, start);
      tested.push(key);
      spent = this.now() - start;
    }
    this.queue = [...waiting, ...tested];
    this.picture++;
  }
}
