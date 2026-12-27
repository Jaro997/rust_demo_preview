import * as THREE from 'three';
import { Dice, chance, highest, isZero, tintBy, valueAt, valueFor } from './curves.ts';
import { startOn, type Start } from './shapes.ts';
import type { Curve, ParticleSystem } from './effectFile.ts';

/** Seconds of the system between two states. Every run counts the same steps from
 * its start, so its picture does not depend on the frame rate. */
export const STEP = 1 / 30;
const GRAVITY = 9.81;
/** Most particles of one system. */
const MAX_PARTICLES = 1000;
/** So many particles a system has at any distance. */
const ALWAYS = 8;
/** Numbers of a particle in `SystemRun.data`. */
export const FIELDS = 24;
/** Places of these numbers. Speed is the own speed, and FLIGHT what it adds up to
 * with the speeds that the system gives. */
export const F = { place: 0, speed: 3, born: 6, life: 7, size: 8, turn: 11, color: 14, seed: 18, flight: 19, carry: 22, hit: 23 } as const;
/** Choices that a particle keeps for its life. */
export const PICK = { sizeLife: 1, colorLife: 2, spin: 3, frame: 4, start: 5, row: 6, flipX: 7, flipY: 8, mesh: 9, glow: 10, velocity: 11, force: 14, limit: 17, drag: 18, gravity: 19, bounce: 20, lamp: 21, noise: 22, radial: 23, turnBack: 24, child: 25, keep: 40 } as const;
const GRAIN = 1 << 24;

/** A surface that particles bounce off: its normal, and its distance along it. */
export interface Wall { readonly x: number; readonly y: number; readonly z: number; readonly at: number }

/** What the systems of one effect share. */
export interface Surroundings {
  /** Place of the effect at a time in seconds since its start, in the axes of the game. */
  place(time: number, out: THREE.Matrix4): void;
  /** The place depends on the time. */
  readonly moving: boolean;
  /** Changes with the place, when that does not depend on the time. */
  readonly version?: number;
  /** Steps that are worked out as one, for something small. */
  readonly coarse?: number;
  /** Nothing starts now, because the place is not known. */
  readonly silent?: boolean;
  readonly scale: number;
  /** Share of the particles that is worked out. The others would not be drawn. */
  readonly keep?: number;
  readonly walls: readonly Wall[];
}

/** Where a burst starts that another particle asked for. */
interface Origin { x: number; y: number; z: number; vx: number; vy: number; vz: number; size: number; color: Float32Array | null }

const _start: Start = { x: 0, y: 0, z: 0, dx: 0, dy: 0, dz: 0 };
const _matrix = new THREE.Matrix4();
const _next = new THREE.Matrix4();
const _inverse = new THREE.Matrix4();
const _vector = new THREE.Vector3();
const _one = new Float32Array(4);

const average = (values: readonly number[]): number => (values[0] + values[1] + values[2]) / 3;

/** One particle system that plays. */
export class SystemRun {
  readonly system: ParticleSystem;
  /** The particles, FIELDS numbers each. */
  data = new Float32Array(FIELDS * 8);
  count = 0;
  /** Time of the state in seconds of the system. */
  clock = 0;
  /** Frame of the system at the time of the state, without its scale. */
  readonly frame = new THREE.Matrix4();
  private readonly around: Surroundings;
  private readonly dice: Dice;
  private readonly local = new THREE.Matrix4();
  private readonly delay: number;
  private readonly sizeScale: readonly number[];
  private readonly speedScale: number;
  private readonly keep: number;
  private readonly coarse: number;
  /** `version` of the place in `frame`. */
  private placed = NaN;
  private readonly children: { readonly run: SystemRun; readonly when: number; readonly chance: number; readonly inherit: number }[] = [];
  /** Another system starts this one. */
  private follows = false;
  private carry = 0;
  private way = 0;
  private stopped = Infinity;
  private readonly emitter = new THREE.Vector3();

  constructor(system: ParticleSystem, seed: number, around: Surroundings) {
    this.system = system;
    this.around = around;
    this.dice = new Dice(seed);
    // What starts other particles must be complete.
    this.keep = system.children ? 1 : around.keep ?? 1;
    this.coarse = around.coarse ?? 1;
    this.delay = Math.max(0, valueAt(system.delay, 0, this.dice.next()));
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = system.axes, [x, y, z] = system.position, scale = around.scale;
    this.local.set(ax, bx, cx, x * scale, ay, by, cy, y * scale, az, bz, cz, z * scale, 0, 0, 0, 1);
    this.sizeScale = system.scale.map(value => value * scale);
    this.speedScale = average(system.scale) * scale;
  }

  /** Connect the systems of an effect and make their first particles. */
  static start(runs: readonly (SystemRun | null)[]): void {
    for (const run of runs) {
      for (const { system, when, chance: share, inherit } of run?.system.children ?? []) {
        const child = runs[system];
        if (!run || !child || child === run) continue;
        child.follows = true;
        run.children.push({ run: child, when, chance: share, inherit });
      }
    }
    for (const run of runs) {
      run?.place(0);
      run?.emitSteps();
    }
  }

  /** Longest time that a particle lives, in seconds of the world. */
  get longest(): number { return highest(this.system.life) / Math.max(this.system.speed, 0.01); }

  /** True when nothing lives and nothing will start any more. */
  get done(): boolean {
    return this.count === 0 && (this.follows || this.clock >= this.stopped || (!this.system.loop && this.clock > this.delay + this.system.duration));
  }

  /** No particle starts after this time of the effect. */
  stop(time: number): void { this.stopped = Math.min(this.stopped, time * this.system.speed); }

  /** Let a run that has played for long start late, with what is still to be seen. */
  skipTo(time: number): void {
    const steps = Math.floor(time * this.system.speed / STEP);
    if (steps * STEP <= this.clock) return;
    this.clock = steps * STEP;
    this.count = 0;
    this.place(this.clock);
  }

  /** Bring the state to the last step before `time`, in seconds since the start of the effect. */
  advance(time: number): void {
    const end = time * this.system.speed;
    while (this.clock + STEP * this.coarse <= end) this.step();
  }

  private place(clock: number): void {
    this.around.place(clock / this.system.speed, this.frame);
    this.frame.multiply(this.local);
    this.emitter.setFromMatrixPosition(this.frame);
    this.placed = this.around.version ?? NaN;
  }

  private step(): void {
    const before = this.clock;
    this.clock += STEP * this.coarse;
    if (this.around.moving || (this.around.version !== undefined && this.around.version !== this.placed)) this.place(this.clock);
    if (this.count) this.move(before);
    this.emitSteps();
  }

  /** The particles that start before the next state. Several short steps ask the dice as
   * often as at any other distance. */
  private emitSteps(): void {
    for (let i = 0; i < this.coarse; i++) this.emit(this.clock + i * STEP, this.clock + (i + 1) * STEP);
  }

  /** Turn a vector of the frame of the system into the world of the particles. */
  private aim(out: THREE.Vector3, world: boolean): void {
    if (world === this.system.world) return;
    const e = this.frame.elements, { x, y, z } = out;
    if (this.system.world) out.set(e[0] * x + e[4] * y + e[8] * z, e[1] * x + e[5] * y + e[9] * z, e[2] * x + e[6] * y + e[10] * z);
    else out.set(e[0] * x + e[1] * y + e[2] * z, e[4] * x + e[5] * y + e[6] * z, e[8] * x + e[9] * y + e[10] * z);
  }

  /** The speed that a particle gets on top of its own. */
  private drift(at: number, age: number, out: THREE.Vector3): void {
    const { velocity, noise } = this.system, { data } = this;
    out.set(0, 0, 0);
    if (!velocity && !noise) return;
    const seed = data[at + F.seed];
    if (velocity) {
      const { axes, radial, orbit } = velocity, scale = this.speedScale;
      out.set(valueFor(axes[0], age, seed, PICK.velocity), valueFor(axes[1] ?? 0, age, seed, PICK.velocity + 1), valueFor(axes[2] ?? 0, age, seed, PICK.velocity + 2)).multiplyScalar(scale);
      this.aim(out, velocity.world ?? false);
      if (radial !== undefined || orbit) {
        const e = this.frame.elements, world = this.system.world;
        const x = data[at] - (world ? e[12] : 0), y = data[at + 1] - (world ? e[13] : 0), z = data[at + 2] - (world ? e[14] : 0);
        const far = Math.sqrt(x * x + y * y + z * z);
        if (radial !== undefined && far > 1e-4) {
          const push = valueFor(radial, age, seed, PICK.radial) * scale / far;
          out.x += x * push;
          out.y += y * push;
          out.z += z * push;
        }
        if (orbit) {
          _vector.set(valueFor(orbit[0], age, seed, PICK.velocity), valueFor(orbit[1] ?? 0, age, seed, PICK.velocity + 1), valueFor(orbit[2] ?? 0, age, seed, PICK.velocity + 2));
          this.aim(_vector, false);
          out.x += _vector.y * z - _vector.z * y;
          out.y += _vector.z * x - _vector.x * z;
          out.z += _vector.x * y - _vector.y * x;
        }
      }
    }
    if (noise) {
      const { frequency, strength } = noise, scroll = valueAt(noise.scroll, 0, 0) * this.clock;
      const wave = (a: number, b: number, salt: number): number => Math.sin((a + scroll) * frequency * 5.1 + salt * 1.7) * Math.cos((b - scroll) * frequency * 4.3 + salt * 2.9);
      const x = data[at], y = data[at + 1], z = data[at + 2], random = chance(seed, PICK.noise);
      const [sx, sy = sx, sz = sx] = strength;
      out.x += wave(y, z, 1) * valueAt(sx, age, random);
      out.y += wave(z, x, 2) * valueAt(sy, age, random);
      out.z += wave(x, y, 3) * valueAt(sz, age, random);
    }
  }

  private move(before: number): void {
    const { system, data, clock } = this, { force, limit, spin, collision, velocity } = system;
    const walls = collision ? this.around.walls : [];
    const down = _vector.set(0, -1, 0);
    this.aim(down, true);
    const downX = down.x, downY = down.y, downZ = down.z;
    for (let i = 0; i < this.count; i++) {
      const at = i * FIELDS, born = data[at + F.born], life = data[at + F.life];
      if (before - born >= life) {
        this.end(at, F.life);
        const last = --this.count * FIELDS;
        if (last !== at) data.copyWithin(at, last, last + FIELDS);
        i--;
        continue;
      }
      const from = Math.max(before, born), time = clock - from;
      if (time <= 0) continue;
      const age = Math.min((clock - born) / life, 1), seed = data[at + F.seed];
      const x0 = data[at], y0 = data[at + 1], z0 = data[at + 2];
      data[at] += data[at + F.flight] * time;
      data[at + 1] += data[at + F.flight + 1] * time;
      data[at + 2] += data[at + F.flight + 2] * time;
      const fall = valueFor(system.gravity, 0, seed, PICK.gravity) * GRAVITY * time;
      let vx = data[at + F.speed] + downX * fall, vy = data[at + F.speed + 1] + downY * fall, vz = data[at + F.speed + 2] + downZ * fall;
      if (force) {
        const push = _vector.set(valueFor(force.axes[0], age, seed, PICK.force), valueFor(force.axes[1] ?? 0, age, seed, PICK.force + 1), valueFor(force.axes[2] ?? 0, age, seed, PICK.force + 2)).multiplyScalar(time * this.speedScale);
        this.aim(push, force.world ?? false);
        vx += push.x;
        vy += push.y;
        vz += push.z;
      }
      const drift = _drift;
      this.drift(at, age, drift);
      if (limit) {
        let speed = Math.sqrt((vx + drift.x) ** 2 + (vy + drift.y) ** 2 + (vz + drift.z) ** 2);
        const drag = valueFor(limit.drag, age, seed, PICK.drag);
        let keep = 1;
        if (drag > 0) keep = Math.max(0, 1 - drag * time / this.coarse * (limit.bySpeed ? speed : 1) * (limit.bySize ? (data[at + F.size] / 2) ** 2 * Math.PI : 1)) ** this.coarse;
        speed *= keep;
        const most = valueFor(limit.speed[0], age, seed, PICK.limit) * this.speedScale;
        if (speed > most && limit.dampen > 0) {
          const share = 1 - (1 - limit.dampen) ** (time / STEP);
          keep *= (speed + (most - speed) * share) / speed;
        }
        if (keep < 1) {
          vx = (vx + drift.x) * keep - drift.x;
          vy = (vy + drift.y) * keep - drift.y;
          vz = (vz + drift.z) * keep - drift.z;
        }
      }
      for (const wall of walls) if (this.bounce(at, wall, x0, y0, z0, vx + drift.x, vy + drift.y, vz + drift.z, seed)) {
        [vx, vy, vz] = _bounced;
        drift.set(0, 0, 0);
      }
      data[at + F.speed] = vx;
      data[at + F.speed + 1] = vy;
      data[at + F.speed + 2] = vz;
      const factor = velocity?.factor === undefined ? 1 : valueFor(velocity.factor, age, seed, PICK.velocity);
      data[at + F.flight] = (vx + drift.x) * factor;
      data[at + F.flight + 1] = (vy + drift.y) * factor;
      data[at + F.flight + 2] = (vz + drift.z) * factor;
      if (spin) {
        const random = chance(seed, PICK.spin);
        if (spin.length === 1) data[at + F.turn + 2] += valueAt(spin[0], age, random) * time;
        else for (let axis = 0; axis < 3; axis++) data[at + F.turn + axis] += valueAt(spin[axis], age, random) * time;
      }
      if (this.children.length) this.lead(at, from, clock);
    }
  }

  /** Throw a particle back that went through a wall. */
  private bounce(at: number, wall: Wall, x0: number, y0: number, z0: number, vx: number, vy: number, vz: number, seed: number): boolean {
    const { data, system } = this, { collision } = system;
    let { x, y, z } = wall, far = wall.at;
    if (!system.world) {
      const e = this.frame.elements;
      far -= x * e[12] + y * e[13] + z * e[14];
      [x, y, z] = [e[0] * x + e[1] * y + e[2] * z, e[4] * x + e[5] * y + e[6] * z, e[8] * x + e[9] * y + e[10] * z];
    }
    const deep = data[at] * x + data[at + 1] * y + data[at + 2] * z - far, speed = vx * x + vy * y + vz * z;
    if (deep >= 0 || speed >= 0 || !collision) return false;
    // A particle that started behind the wall does not belong to this side.
    if (x0 * x + y0 * y + z0 * z - far < -0.3) return false;
    const random = chance(seed, PICK.bounce), back = valueAt(collision.bounce, 0, random), keep = 1 - valueAt(collision.dampen, 0, random);
    data[at] -= x * deep;
    data[at + 1] -= y * deep;
    data[at + 2] -= z * deep;
    // What goes along the wall stays, and what goes into it turns around.
    _bounced[0] = (vx - x * speed) * keep - x * speed * back;
    _bounced[1] = (vy - y * speed) * keep - y * speed * back;
    _bounced[2] = (vz - z * speed) * keep - z * speed * back;
    if (Math.hypot(..._bounced) < 0.3) _bounced[0] = _bounced[1] = _bounced[2] = 0;
    const loss = valueAt(collision.loss, 0, random);
    if (data[at + F.hit] === 0) this.end(at, F.hit);
    data[at + F.hit] = 1;
    if (loss > 0) data[at + F.life] = Math.max(0.0001, loss >= 1 ? this.clock - data[at + F.born] : data[at + F.life] * (1 - loss));
    return true;
  }

  /** Particles that this one starts where it hits something or ends. */
  private end(at: number, why: number): void {
    const when = why === F.hit ? 1 : 2;
    for (const child of this.children) {
      if (child.when !== when || chance(this.data[at + F.seed], PICK.child) >= child.chance) continue;
      child.run.burst(this.origin(at, child.inherit));
    }
  }

  /** Particles that this one leaves behind on its way. */
  private lead(at: number, from: number, to: number): void {
    const born = this.data[at + F.born];
    for (const child of this.children) {
      if (child.when !== 0 || chance(this.data[at + F.seed], PICK.child) >= child.chance) continue;
      this.data[at + F.carry] = child.run.follow(this.origin(at, child.inherit), from - born, to - born, this.data[at + F.carry], this.data[at + F.seed]);
    }
  }

  private origin(at: number, inherit: number): Origin {
    const { data } = this, place = _vector.set(data[at], data[at + 1], data[at + 2]);
    if (!this.system.world) place.applyMatrix4(this.frame);
    const { x, y, z } = place;
    place.set(data[at + F.flight], data[at + F.flight + 1], data[at + F.flight + 2]);
    if (!this.system.world) {
      const e = this.frame.elements, { x: a, y: b, z: c } = place;
      place.set(e[0] * a + e[4] * b + e[8] * c, e[1] * a + e[5] * b + e[9] * c, e[2] * a + e[6] * b + e[10] * c);
    }
    return { x, y, z, vx: place.x, vy: place.y, vz: place.z, size: inherit & 2 ? data[at + F.size] : 1, color: inherit & 1 ? data.slice(at + F.color, at + F.color + 4) : null };
  }

  private burst(origin: Origin): void {
    for (const { count, chance: share } of this.system.bursts) {
      if (this.dice.next() >= share) continue;
      const number = Math.round(valueAt(count, 0, this.dice.next()));
      for (let i = 0; i < number; i++) this.add(this.clock + this.delay, i / number, 0, this.frame, origin);
    }
  }

  /** Start what a particle of another system drags along between two of its ages. */
  private follow(origin: Origin, from: number, to: number, carry: number, seed: number): number {
    const { system } = this, now = this.clock;
    const { duration } = system, random = chance(seed, PICK.child);
    if (from >= this.delay + duration && !system.loop) return carry;
    const phase = Math.max(0, from - this.delay) % duration / duration;
    if (from <= this.delay && to > this.delay) for (const { count } of system.bursts) {
      const number = Math.round(valueAt(count, 0, this.dice.next()));
      for (let i = 0; i < number; i++) this.add(now, i / number, 0, this.frame, origin);
    }
    carry += (to - from) * (valueAt(system.rate, phase, random) + Math.hypot(origin.vx, origin.vy, origin.vz) * valueAt(system.rateDistance, phase, random));
    for (; carry >= 1; carry--) this.add(now, 0, phase, this.frame, origin);
    return carry;
  }

  /** Start the particles of the time from `from` to `to`. */
  private emit(from: number, to: number): void {
    const { system, delay } = this, { duration, bursts, loop } = system;
    if (this.follows || from >= this.stopped || this.around.silent) return;
    const start = from - delay, end = Math.min(to, this.stopped) - delay;
    if (end <= 0 || (!loop && start >= duration)) return;
    if (bursts.length) {
      const round = Math.floor(Math.max(0, start) / duration), lastRound = loop ? Math.floor(end / duration) : 0;
      for (let turn = Math.min(round, lastRound); turn <= lastRound; turn++) {
        for (const { time, count, cycles, interval, chance: share } of bursts) {
          const zero = turn * duration + time, gap = Math.max(interval, 0.001), most = cycles > 0 ? cycles : Infinity;
          for (let k = Math.max(0, Math.ceil((Math.max(0, start) - zero) / gap - 1e-9)); k < most; k++) {
            const at = zero + k * gap;
            if (at >= end || time + k * gap > duration) break;
            if (at < start || this.dice.next() >= share) continue;
            const phase = Math.min(1, (at - turn * duration) / duration);
            const number = Math.round(valueAt(count, phase, this.dice.next()));
            for (let i = 0; i < number; i++) this.add(at + delay, i / number, phase, this.frame);
          }
        }
      }
    }
    const zeroRate = isZero(system.rate), zeroWay = isZero(system.rateDistance);
    if (zeroRate && zeroWay) return;
    const begin = Math.max(0, start), stop = loop ? end : Math.min(end, duration), phase = begin % duration / duration;
    if (stop <= begin) return;
    let moved = 0;
    if (this.around.moving) {
      this.around.place(to / system.speed, _next);
      _next.multiply(this.local);
      _vector.setFromMatrixPosition(_next);
      moved = _vector.distanceTo(this.emitter);
    }
    this.carry += zeroRate ? 0 : valueAt(system.rate, phase, this.dice.next()) * (stop - begin);
    this.way += zeroWay ? 0 : valueAt(system.rateDistance, phase, this.dice.next()) * moved;
    this.spread(Math.floor(this.carry), begin, stop, phase);
    this.carry -= Math.floor(this.carry);
    const along = Math.min(Math.floor(this.way), MAX_PARTICLES);
    this.spread(along, begin, stop, phase);
    this.way -= Math.floor(this.way);
  }

  private spread(count: number, begin: number, stop: number, phase: number): void {
    const { moving } = this.around;
    for (let i = 0; i < count; i++) {
      const share = (i + 0.5) / count, matrix = moving ? _matrix.copy(this.frame) : this.frame;
      if (moving) for (let k = 12; k < 15; k++) matrix.elements[k] += (_next.elements[k] - matrix.elements[k]) * share;
      this.add(begin + (stop - begin) * share + this.delay, share, phase, matrix);
    }
  }

  private add(born: number, share: number, phase: number, frame: THREE.Matrix4, origin?: Origin): void {
    const { system, dice } = this;
    if (this.count >= Math.max(1, Math.min(system.max, MAX_PARTICLES) * this.keep)) return;
    const at = this.count * FIELDS;
    if (at + FIELDS > this.data.length) {
      const larger = new Float32Array(this.data.length * 2);
      larger.set(this.data);
      this.data = larger;
    }
    const { data } = this;
    this.count++;
    data.fill(0, at, at + FIELDS);
    const seed = Math.floor(dice.next() * GRAIN), pick = (curve: Curve): number => valueAt(curve, phase, dice.next());
    startOn(system.shape, share, born / system.duration, dice, _start);
    const speed = pick(system.startSpeed) * this.speedScale, { scale } = this.around, [wide, high, deep] = system.shapeScale;
    let x = _start.x * wide * scale, y = _start.y * high * scale, z = _start.z * deep * scale;
    let vx = _start.dx * speed, vy = _start.dy * speed, vz = _start.dz * speed;
    const e = frame.elements;
    if (system.world || origin) {
      [x, y, z] = [e[0] * x + e[4] * y + e[8] * z, e[1] * x + e[5] * y + e[9] * z, e[2] * x + e[6] * y + e[10] * z];
      [vx, vy, vz] = [e[0] * vx + e[4] * vy + e[8] * vz, e[1] * vx + e[5] * vy + e[9] * vz, e[2] * vx + e[6] * vy + e[10] * vz];
      x += origin ? origin.x : e[12];
      y += origin ? origin.y : e[13];
      z += origin ? origin.z : e[14];
      const kept = system.inherit === undefined ? 0 : pick(system.inherit);
      if (kept && origin) {
        vx += origin.vx * kept;
        vy += origin.vy * kept;
        vz += origin.vz * kept;
      } else if (kept && this.around.moving) {
        const n = _next.elements;
        this.around.place((this.clock + STEP) / system.speed, _next);
        _next.multiply(this.local);
        vx += (n[12] - this.emitter.x) / STEP * kept;
        vy += (n[13] - this.emitter.y) / STEP * kept;
        vz += (n[14] - this.emitter.z) / STEP * kept;
      }
      if (!system.world) {
        _inverse.copy(this.frame).invert();
        _vector.set(x, y, z).applyMatrix4(_inverse);
        ({ x, y, z } = _vector);
        _vector.set(vx, vy, vz).transformDirection(_inverse).multiplyScalar(Math.hypot(vx, vy, vz));
        ({ x: vx, y: vy, z: vz } = _vector);
      }
    }
    data[at] = x;
    data[at + 1] = y;
    data[at + 2] = z;
    data[at + F.speed] = vx;
    data[at + F.speed + 1] = vy;
    data[at + F.speed + 2] = vz;
    data[at + F.born] = born;
    data[at + F.life] = Math.max(0.0001, pick(system.life));
    const size = dice.next(), grown = origin?.size ?? 1;
    for (let axis = 0; axis < 3; axis++) data[at + F.size + axis] = valueAt(system.size[axis] ?? system.size[0], phase, size) * this.sizeScale[axis] * grown;
    const turned = system.rotation.length > 1, back = chance(seed, PICK.turnBack) < system.turnBack ? -1 : 1;
    for (let axis = 0; axis < 3; axis++) data[at + F.turn + axis] = turned || axis === 2 ? pick(system.rotation[turned ? axis : 0]) * back : 0;
    _one.fill(1);
    tintBy(_one, 0, system.color, phase, dice.next());
    for (let i = 0; i < 4; i++) data[at + F.color + i] = _one[i] * (origin?.color?.[i] ?? 1);
    data[at + F.seed] = seed;
    // It takes its turn with the dice first, so the others are the same at any distance.
    if (this.keep < 1 && this.count > ALWAYS && chance(seed, PICK.keep) >= this.keep) {
      this.count--;
      return;
    }
    this.drift(at, 0, _drift);
    data[at + F.flight] = vx + _drift.x;
    data[at + F.flight + 1] = vy + _drift.y;
    data[at + F.flight + 2] = vz + _drift.z;
  }
}

const _drift = new THREE.Vector3();
const _bounced: [number, number, number] = [0, 0, 0];
