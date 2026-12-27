import * as THREE from 'three';
import { LOAD_PRIORITY } from '../loadQueue.ts';
import { tintBy, valueAt } from './curves.ts';
import type { EffectFiles } from './effectFiles.ts';
import type { ParticleDraw } from './particleDraw.ts';
import type { SolidDraw } from './solidDraw.ts';
import type { Eye } from './writer.ts';
import type { EffectEvent, Vec3 } from '../../replay/types.ts';

// Bullets, arrows, and thrown rocks in flight. The demo has the place and the speed
// at which each one starts, and the game computes the rest in the same way.

const GRAVITY = 9.81;
/** Longest flight in seconds. */
const MAX_SECONDS = 4;
/** An impact belongs to a bullet when it is this near to its way: a fixed part and a
 * share of the distance. */
const NEAR = 0.3, NEAR_SHARE = 0.02;
/** An impact can come this long before its bullet: both come over the network. */
const EARLY_MS = 100;
/** Impacts are kept this long, for bullets that are still to come. */
const KEEP_MS = 1500;
/** Pieces of the streak behind a bullet. */
const PIECES = 4;
/** A streak is at least this wide in pixels. */
const MIN_PIXELS = 1.2;
const LOWER_LOD = /LOD[1-9]/;

interface Bullet { readonly tMs: number; readonly name: string; readonly start: THREE.Vector3; readonly velocity: THREE.Vector3; readonly shooter: string | null; /** Distance at which it hits something. */ end: number }
interface Hit { readonly tMs: number; readonly place: THREE.Vector3; readonly shooter: string | null }

const _place = new THREE.Vector3();
const _last = new THREE.Vector3();
const _way = new THREE.Vector3();
const _side = new THREE.Vector3();
const _eye = new THREE.Vector3();
const _half = new THREE.Vector3();
const _turn = new THREE.Matrix4();
const _axes = new THREE.Matrix4();
const _color = new Float32Array(4);
const FULL = [0, 0, 1, 1];
const _zero = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

/** Place after some seconds of flight, in the axes of the game. */
export function flightAt(start: THREE.Vector3, velocity: THREE.Vector3, drag: number, gravity: number, time: number, out: THREE.Vector3): THREE.Vector3 {
  const fall = GRAVITY * gravity;
  if (drag < 1e-3) return out.copy(start).addScaledVector(velocity, time).setY(start.y + velocity.y * time - fall * time * time / 2);
  const share = (1 - Math.exp(-drag * time)) / drag;
  return out.copy(start).addScaledVector(velocity, share).setY(start.y + (velocity.y + fall / drag) * share - fall / drag * time);
}

export class Tracers {
  private readonly bullets = new Set<Bullet>();
  private hits: Hit[] = [];
  private readonly files: EffectFiles;
  private readonly ground: (x: number, z: number) => number | null;

  constructor(files: EffectFiles, ground: (x: number, z: number) => number | null) {
    this.files = files;
    this.ground = ground;
  }

  get active(): number { return this.bullets.size; }

  clear(): void {
    this.bullets.clear();
    this.hits = [];
  }

  /** A projectile that starts to fly. */
  add({ tMs, prefab, prefabId, position, normal, sourceSteamId }: EffectEvent): void {
    if (!position || !normal) return;
    const bullet: Bullet = { tMs, name: prefab ?? String(prefabId), start: new THREE.Vector3().fromArray(position), velocity: new THREE.Vector3().fromArray(normal), shooter: sourceSteamId, end: Infinity };
    this.bullets.add(bullet);
    for (const hit of this.hits) this.meet(bullet, hit);
  }

  /** Something that a projectile may have hit. */
  hit(tMs: number, position: Vec3, shooter: string | null): void {
    const hit: Hit = { tMs, place: new THREE.Vector3().fromArray(position), shooter };
    this.hits.push(hit);
    for (const bullet of this.bullets) this.meet(bullet, hit);
  }

  private meet(bullet: Bullet, hit: Hit): void {
    if (hit.tMs < bullet.tMs - EARLY_MS || (hit.shooter !== null && bullet.shooter !== null && hit.shooter !== bullet.shooter)) return;
    _place.subVectors(hit.place, bullet.start);
    const along = _place.dot(_way.copy(bullet.velocity).normalize()), far = _place.length();
    // Gravity pulls a slow bullet a little below the line.
    if (along > 0 && Math.sqrt(Math.max(0, far * far - along * along)) < NEAR + far * NEAR_SHARE) bullet.end = Math.min(bullet.end, far);
  }

  /** Forget what has landed. */
  step(nowMs: number): void {
    this.hits = this.hits.filter(hit => nowMs - hit.tMs < KEEP_MS);
    for (const bullet of this.bullets) if (nowMs - bullet.tMs > MAX_SECONDS * 1000) this.bullets.delete(bullet);
  }

  draw(nowMs: number, draw: ParticleDraw, solids: SolidDraw, eye: Eye): void {
    for (const bullet of this.bullets) {
      const time = (nowMs - bullet.tMs) / 1000;
      if (time < 0) continue;
      const effect = this.files.get(bullet.name, LOAD_PRIORITY.shown);
      if (effect === undefined) continue;
      const flight = effect?.file.flight;
      if (!effect || !flight) {
        this.bullets.delete(bullet);
        continue;
      }
      const at = (moment: number, out: THREE.Vector3): THREE.Vector3 => {
        flightAt(bullet.start, bullet.velocity, flight.drag, flight.gravity, Math.max(moment, 0), out);
        const far = out.distanceTo(bullet.start);
        if (far > bullet.end) out.sub(bullet.start).multiplyScalar(bullet.end / far).add(bullet.start);
        return out;
      };
      const streak = effect.file.streaks[0], tail = streak?.time ?? 0;
      const gone = at(time - tail, _last).distanceTo(bullet.start);
      const high = this.ground(-_last.x, _last.z);
      if (gone >= bullet.end || (high !== null && _last.y < high - 0.5 && bullet.start.y > (this.ground(-bullet.start.x, bullet.start.z) ?? -Infinity))) {
        this.bullets.delete(bullet);
        continue;
      }
      at(time, _place);
      const far = _place.distanceTo(bullet.start);
      if (far < flight.start) continue;
      this.body(effect, bullet, time, far, at, solids);
      const paint = streak && streak.look !== null ? effect.paints[streak.look] : null;
      if (!streak || !paint?.ready || tail <= 0) continue;
      draw.use(paint.index);
      for (let piece = 0; piece < PIECES; piece++) {
        const from = piece / PIECES, to = (piece + 1) / PIECES, middle = (from + to) / 2;
        at(time - tail * to, _last);
        if (_last.distanceTo(bullet.start) < flight.start) {
          // The game shows nothing in front of the shooter.
          if (_place.distanceTo(bullet.start) < flight.start) break;
        }
        this.segment(draw, _place, _last, streak.width * valueAt(streak.taper, middle, 0), from, to, eye, () => {
          _color.fill(1);
          tintBy(_color, 0, streak.colors, middle, 0);
        });
        _place.copy(_last);
      }
    }
  }

  private segment(draw: ParticleDraw, head: THREE.Vector3, tail: THREE.Vector3, width: number, from: number, to: number, eye: Eye, paint: () => void): void {
    _way.subVectors(tail, head);
    _way.x = -_way.x;
    if (_way.lengthSq() < 1e-6) return;
    _half.addVectors(head, tail).multiplyScalar(0.5);
    _half.x = -_half.x;
    _eye.subVectors(_half, eye.place);
    const far = Math.max(_eye.length(), 0.1), pixels = width * eye.pixels / far, faint = Math.min(1, pixels / MIN_PIXELS);
    if (faint < 0.1) return;
    paint();
    _color[3] *= faint;
    _side.crossVectors(_way, _eye);
    if (_side.lengthSq() < 1e-8) return;
    _side.normalize().multiplyScalar(width / faint / 2);
    draw.add(_half, _way.multiplyScalar(0.5), _side, _color, [from, 0, to - from, 1]);
  }

  /** The mesh of the projectile. */
  private body(effect: NonNullable<ReturnType<EffectFiles['get']>>, bullet: Bullet, time: number, far: number, at: (moment: number, out: THREE.Vector3) => THREE.Vector3, solids: SolidDraw): void {
    if (far >= bullet.end) return;
    effect.file.bodies.forEach((body, index) => {
      const asset = effect.bodies[index];
      if (!asset?.ready || LOWER_LOD.test(body.path)) return;
      at(time - 0.01, _last);
      _turn.lookAt(_way.subVectors(_place, _last), _zero, _up);
      const a = body.axes, s = body.scale, [x, y, z] = body.position;
      _axes.set(a[0] * s[0], a[3] * s[1], a[6] * s[2], x, a[1] * s[0], a[4] * s[1], a[7] * s[2], y, a[2] * s[0], a[5] * s[1], a[8] * s[2], z, 0, 0, 0, 1);
      _turn.multiply(_axes);
      const m = _turn.elements;
      for (const k of [1, 2, 4, 8]) m[k] = -m[k];
      m[12] = -(m[12] + _place.x);
      m[13] += _place.y;
      m[14] += _place.z;
      solids.add(asset, _turn, _color.fill(1), FULL);
    });
  }
}
