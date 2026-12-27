import * as THREE from 'three';
import { chance, highest, valueAt } from './curves.ts';
import { MAX_DRAWN, ParticleDraw, type Block } from './particleDraw.ts';
import { SolidDraw } from './solidDraw.ts';
import { EffectFiles, type EffectSource, type LoadedEffect } from './effectFiles.ts';
import { STEP, SystemRun, type Surroundings, type Wall } from './systemRun.ts';
import { writeParticles, writeSolids, type Eye, type Look } from './writer.ts';
import { LOAD_PRIORITY, type LoadPriority } from '../loadQueue.ts';
import { mirror } from '../poses.ts';
import type { CullView } from '../cullView.ts';
import type { Selection } from './switches.ts';
import type { EffectFile, Lamp, ParticleSystem } from './effectFile.ts';
import type { Vec3 } from '../../replay/types.ts';

/** Where an effect plays. Give `at` for one that stays, or `place` for one that
 * follows something. */
export interface PlayOptions {
  /** Time of the replay at which it starts. */
  readonly tMs: number;
  /** Decides the random parts, so the same event always looks the same. */
  readonly seed: number;
  /** A place that does not move, in the axes of the game. The effect stands on `normal`. */
  readonly at?: { readonly position: Vec3; readonly normal: Vec3 | null };
  /** Write the place at a time, in renderer space. False means that nothing starts
   * there now. Particles that hang on the effect and its light follow it, and those of
   * the world, such as smoke, stay where they started. */
  place?(out: THREE.Matrix4, tMs: number): boolean;
  /** `place` gives where it is now and not where it was at a time. */
  readonly now?: boolean;
  /** True while `place` is only a guess. The effect starts anew at the first sure one. */
  guess?(): boolean;
  readonly scale?: number;
  /** It leaves a long trail behind it. */
  readonly trail?: boolean;
  /** Surface at which the particles end, as normal and distance in the axes of the game. */
  readonly surface?: Wall | null;
  /** What an entity shows now, in place of `only`. */
  readonly parts?: Selection;
  /** Which systems play, by their path. All that start by themselves without it. */
  readonly only?: RegExp;
  /** It began at an unknown time before `tMs`, so what happens only at the start is over. */
  readonly underway?: boolean;
}

/** A prefab that another one names in a field of its script. */
export interface PrefabLink { readonly prefab: string; readonly link: string }

/** An effect that plays. */
export interface EffectHandle {
  /** Start nothing new after this time. Smoke stays until it has gone. */
  stop(tMs: number): void;
  /** Take everything away at once. */
  remove(): void;
}

/** An effect with fewer pixels than this is not drawn at all. */
const MIN_PIXELS = 2;
/** For each level: the size in pixels from which on an effect has all its particles, how
 * many particles a picture has before the smallest effects lose some, and for how many
 * milliseconds even a large effect may show the same particles. */
export const PARTICLE_LEVELS = {
  low: { full: 320, most: 1200, hold: 30 }, medium: { full: 210, most: 2500, hold: 15 }, high: { full: 140, most: 5000, hold: 0 }, ultra: { full: 90, most: MAX_DRAWN, hold: 0 },
} as const;
export type ParticleLevel = keyof typeof PARTICLE_LEVELS;
/** Smallest share of the particles of a far effect. */
const LEAST_KEPT = 0.12;
/** More particles than this for each pixel of its size do not make an effect better. */
const PER_PIXEL = 1.5;
/** The smoke of something that flies reaches this far behind it. */
const TRAIL = 120;
const CATCH_UP_MS = 2;
/** An effect that is this far behind has to catch up. */
const LATE_SECONDS = 0.5;
/** Something outside the picture by this many metres is looked for again after this time. */
const AWAY = 12, AWAY_MS = 200;
/** A small effect stays as it is for this time of the replay: with a half of its
 * particles, with fewer, and as a tiny one. Of the many machines of a base each goes on in
 * another picture. */
const STILL_HALF_MS = 16, STILL_FEW_MS = 32, STILL_TINY_MS = 100;
/** An effect is tiny up to this many pixels. Its particles move less than one between two steps. */
const TINY_PIXELS = 14;
/** The camera must not have turned further since then (cosine), or gone further than this
 * share of the distance. */
const SAME_TURN = Math.cos(0.07), SAME_PLACE = 0.03;
/** Something small that has not moved for this time is looked for less often. */
const RESTS_MS = 1000;
/** Something too far away to show rests for about this time, or until the camera has gone
 * far enough. What can move by itself is looked for more often. */
const SLEEP_MS = 1000;
/** Longer than any way to an effect, in metres. */
const FAR_WAY = 1e5;
/** Effects of nearly the same distance are drawn system by system. */
const DISTANCE_STEP = Math.log(1.25);
/** A mark on a wall stays this long, and shows up to this distance. */
const MARK_SECONDS = 60, MARK_DISTANCE = 30;
/** Marks lie this far in front of the wall. */
const MARK_GAP = 0.012;
/** Brightest light that a surface shows, and its largest circle in metres. */
const MAX_LIGHT = 5, MAX_LIGHT_REACH = 6;
/** Light of a lamp against that of the day. */
const AGAINST_DAY = 0.2;
/** An effect that has not been stopped in any other way ends after this time. */
const MAX_SECONDS = 60;

const _matrix = new THREE.Matrix4();
const _up = new THREE.Vector3(0, 1, 0);
const _normal = new THREE.Vector3();
const _turn = new THREE.Quaternion();
const _one = new THREE.Vector3(1, 1, 1);
const _spot = new THREE.Vector3();
const _right = new THREE.Vector3();
const _away = new THREE.Vector3();
const FULL = [0, 0, 1, 1], WHITE = [1, 1, 1, 1];
/** Two directions along a surface. */
function along(normal: THREE.Vector3, angle: number, right: THREE.Vector3, up: THREE.Vector3): void {
  right.set(Math.cos(angle), 0, Math.sin(angle));
  if (Math.abs(normal.y) < 0.7) right.set(Math.cos(angle) * normal.z, Math.sin(angle), -Math.cos(angle) * normal.x);
  up.crossVectors(normal, right).normalize();
  right.crossVectors(up, normal);
}

/** How far the particles of a system get, and how long they last. */
function extentOf(system: ParticleSystem): { reach: number; seconds: number } {
  const { life, startSpeed, size, sizeLife, shape, scale, delay, duration, speed, limit, position } = system;
  const lasts = highest(life), larger = sizeLife ? highest(sizeLife[0]) : 1;
  const flight = Math.abs(highest(startSpeed)) * Math.min(lasts, limit ? 0.3 : 1);
  return {
    reach: Math.hypot(...position) + (shape ? shape.radius : 0) + highest(size[0]) * larger * scale[0] / 2 + flight * scale[0],
    seconds: (highest(delay) + (system.loop ? Infinity : duration) + lasts) / Math.max(speed, 0.01),
  };
}

/** The distance from which on the game hides every part that this effect plays. */
function hiddenFrom({ systems, lamps, mark, distance }: EffectFile, { parts, only }: PlayOptions): number {
  const plays = (system: ParticleSystem, index: number): boolean => parts ? parts.systems.has(index) || (system.active && !system.auto) : (system.active && (!only || only.test(system.path)));
  if (mark) return MARK_DISTANCE;
  const all = distance ?? Infinity;
  if (lamps.some((lamp, index) => lamp.range >= 2 && (parts ? parts.lamps.has(index) : lamp.active && !lamp.spot))) return all;
  return Math.min(all, systems.reduce((most, system, index) => system.look !== null && plays(system, index) ? Math.max(most, system.distance ?? Infinity) : most, 0));
}

interface Extent { readonly reach: number; readonly seconds: number; readonly longest: number }
const extents = new WeakMap<EffectFile, Extent>();
/** Radius and length of an effect. */
function measure(file: EffectFile): Extent {
  let extent = extents.get(file);
  if (!extent) {
    const parts = file.systems.filter(system => (system.active || file.off) && system.look !== null).map(extentOf);
    const longest = file.systems.reduce((most, system) => Math.max(most, highest(system.life) / Math.max(system.speed, 0.01)), 0);
    extents.set(file, extent = {
      reach: Math.min(15, Math.max(0.3, ...parts.map(part => part.reach))),
      seconds: Math.max(file.mark ? MARK_SECONDS : 0, file.lamps.some(lamp => lamp.active) ? 0.3 : 0, ...parts.map(part => part.seconds)) + (file.systems.some(system => system.children) ? longest : 0),
      longest,
    });
  }
  return extent;
}

/** The systems of an effect at one level of detail. */
class Take {
  readonly runs: readonly (SystemRun | null)[];
  /** Share of the particles that is worked out. */
  readonly level: number;
  /** Time that the runs have reached, in seconds since the start. */
  reached = 0;
  private readonly around: { -readonly [key in keyof Surroundings]: Surroundings[key] };
  private readonly longest: number;
  /** Endless systems that the game hides from a distance on, and those of them that rest. */
  private readonly hides: readonly SystemRun[];
  private readonly resting = new Set<SystemRun>();

  constructor(playing: Playing, { file, paints, solids }: LoadedEffect, level: number, scale: number) {
    const { options } = playing, { only, parts, underway } = options;
    const starts = (system: ParticleSystem, index: number): boolean => parts ? parts.systems.has(index) : system.active && (only ? only.test(system.path) : system.auto);
    const isChild = (index: number): boolean => file.systems.some(other => other.children?.some(child => child.system === index));
    this.level = level;
    this.longest = measure(file).longest;
    const around: typeof this.around = this.around = {
      moving: options.place !== undefined && !options.now, scale: scale * (options.scale ?? 1), walls: playing.walls ?? [], keep: level,
      coarse: level > 0.5 ? 1 : level > 0.25 ? 2 : 3, silent: false, version: playing.version,
      place: (time, out) => { around.silent = !playing.placeAt(options.tMs + time * 1000, out); },
    };
    this.runs = file.systems.map((system, index) => {
      const drawn = (system.look !== null && (paints[system.look] ?? solids[index])) || system.children;
      return drawn && (system.loop || !underway) && (starts(system, index) || (system.active && isChild(index))) ? new SystemRun(system, options.seed + index * 7919, around) : null;
    });
    this.hides = this.runs.filter((run, index) => run?.system.loop && run.system.distance !== undefined && !run.system.children && !isChild(index)) as SystemRun[];
    SystemRun.start(this.runs);
    this.stop(playing.stopMs, options.tMs);
  }

  get live(): number {
    let live = 0;
    for (const run of this.runs) if (run) live += run.count;
    return live;
  }

  stop(stopMs: number, tMs: number): void { if (Number.isFinite(stopMs)) for (const run of this.runs) run?.stop((stopMs - tMs) / 1000); }

  /** Bring the particles to a time. False when `deadline`, a moment of the page clock,
   * came first. The next call goes on from there. */
  advance(seconds: number, { version, there, far }: Playing, deadline: number): boolean {
    const { runs, around, resting } = this;
    if (version !== undefined) {
      around.version = version;
      around.silent = !there;
    }
    // What started long ago has gone, so a late start skips it.
    const from = seconds - this.longest - 1;
    if (from > this.reached + 1) {
      for (const run of runs) if (run?.system.loop) run.skipTo(from);
      this.reached = from;
    }
    for (const run of this.hides) {
      if (far > run.system.distance!) {
        run.count = 0;
        resting.add(run);
      } else if (resting.delete(run)) run.skipTo(seconds - run.longest);
    }
    const move = (time: number): void => { for (const run of runs) if (run && !resting.has(run)) run.advance(time); };
    // The systems move together, because one can start particles of another.
    for (let time = this.reached + STEP; time < seconds; time += STEP) {
      move(time);
      this.reached = time;
      if (deadline !== Infinity && performance.now() > deadline) return false;
    }
    move(seconds);
    this.reached = seconds;
    return true;
  }
}

class Playing implements EffectHandle {
  /** The prefab, or null until the file that names it is there. */
  name: string | null;
  /** The field of `host` that names the prefab. */
  readonly link: PrefabLink | null;
  readonly options: PlayOptions;
  effect?: LoadedEffect;
  extent!: Extent;
  /** Distance from which on nothing of it shows. */
  hidden?: number;
  /** What shows, and what will take its place when it has reached the same time. */
  take: Take | null = null;
  next: Take | null = null;
  /** What was written last for each system, and when and from where. */
  readonly blocks: Block[] = [];
  private writtenMs = NaN;
  private writtenVersion: number | undefined;
  private readonly writtenAt = new THREE.Vector3();
  private readonly writtenAhead = new THREE.Vector3();
  /** This picture shows it as the last one did. */
  still = false;
  /** What is written for this picture stays for the next ones, whatever its size. */
  keeps = false;
  private changedMs = NaN;
  removed = false;
  /** It cannot show between these times, unless the camera goes this far on its way. */
  private asleepMs = Infinity;
  private wakeMs = -Infinity;
  private wakeWay = 0;
  stopMs = Infinity;
  /** Middle in renderer space. */
  readonly middle = new THREE.Vector3();
  far = 0;
  pixels = 0;
  live = 0;
  readonly look: Look = { keep: 1, surface: new THREE.Vector4() };
  /** Share of its particles that it needs at its size. */
  sharpness = 1;
  /** Surfaces around it, once it has started. */
  walls: readonly Wall[] | null = null;
  /** Grows when a place without a time changes. */
  version: number | undefined;
  /** The last place is still true. */
  there = true;
  /** The place is only a guess so far. */
  unsure = false;
  /** Time at which it was looked for. */
  private foundMs = NaN;
  /** The last place, in the axes of the game. */
  private readonly last = new THREE.Matrix4();
  /** The last places that were asked for: the systems of an effect ask for the same ones. */
  private readonly known = [0, 1].map(() => ({ tMs: NaN, there: false, matrix: new THREE.Matrix4() }));
  private turn = 0;

  constructor(prefab: string | PrefabLink, options: PlayOptions) {
    this.name = typeof prefab === 'string' ? prefab : null;
    this.link = typeof prefab === 'string' ? null : prefab;
    this.options = options;
    const { at, surface } = options;
    if (options.place && options.now) this.version = 0;
    if (at) {
      _normal.fromArray(at.normal ?? [0, 1, 0]);
      if (_normal.lengthSq() < 1e-6) _normal.copy(_up);
      this.last.compose(_spot.fromArray(at.position), _turn.setFromUnitVectors(_up, _normal.normalize()), _one);
      this.middle.set(-at.position[0], at.position[1], at.position[2]);
    }
    if (surface) this.look.surface.set(-surface.x, surface.y, surface.z, surface.at);
  }

  stop(tMs: number): void {
    this.stopMs = Math.min(this.stopMs, tMs);
    this.take?.stop(this.stopMs, this.options.tMs);
    this.next?.stop(this.stopMs, this.options.tMs);
  }

  remove(): void { this.removed = true; }

  /** Place in the axes of the game at a time. */
  placeAt(tMs: number, out: THREE.Matrix4): boolean {
    if (!this.options.place || this.options.now) {
      out.copy(this.last);
      return this.there;
    }
    const time = Math.min(tMs, this.stopMs);
    let known = this.known[0].tMs === time ? this.known[0] : this.known[1].tMs === time ? this.known[1] : null;
    if (!known) {
      known = this.known[this.turn];
      this.turn = 1 - this.turn;
      known.tMs = time;
      known.there = this.options.place(_matrix, time);
      if (known.there) this.last.copy(mirror(_matrix));
      known.matrix.copy(this.last);
    }
    out.copy(known.matrix);
    return known.there;
  }

  /** Find its middle for this picture. */
  find(nowMs: number, view: CullView): void {
    const { options, middle } = this;
    if (!options.place) return;
    // What is far outside the picture does not get into it at once.
    if (!this.unsure && Math.abs(nowMs - this.foundMs) < AWAY_MS && ((options.now && (this.take === null || this.small) && nowMs - this.changedMs > RESTS_MS) || !inView(view, middle.x, middle.y, middle.z, this.reach + AWAY))) return;
    this.foundMs = nowMs;
    if (options.now) {
      this.there = options.place(_matrix, Math.min(nowMs, this.stopMs));
      if (this.there && !mirror(_matrix).equals(this.last)) {
        this.last.copy(_matrix);
        this.version!++;
        this.changedMs = nowMs;
      }
      const unsure = options.guess?.() ?? false;
      // Smoke that began at the guess would stay there.
      if (this.unsure && !unsure) this.take = this.next = null;
      this.unsure = unsure;
    } else {
      this.known[0].tMs = this.known[1].tMs = NaN;
      this.placeAt(nowMs, _matrix);
    }
    const e = this.last.elements;
    middle.set(-e[12], e[13], e[14]);
  }

  /** Do not look at it again until the camera has gone `gap` metres from here. */
  sleep(nowMs: number, way: number, gap: number): void {
    this.asleepMs = nowMs;
    // Each has its own pace, so that they do not all wake in the same picture.
    this.wakeMs = nowMs + (this.options.place ? AWAY_MS : SLEEP_MS) * (0.7 + 0.6 * chance(this.options.seed, 43));
    this.wakeWay = way + gap;
  }

  sleeps(nowMs: number, way: number): boolean { return nowMs < this.wakeMs && nowMs >= this.asleepMs && way < this.wakeWay && !this.removed; }

  private get small(): boolean { return this.take !== null && this.take.level <= 0.5; }

  /** Decide whether the last picture of it is good enough for this one. A large effect
   * keeps it for `hold` milliseconds. */
  settle(nowMs: number, eye: Eye, hold: number): void {
    const { take, effect } = this;
    this.still = take !== null && this.next === null && (this.small || this.keeps) && this.version === this.writtenVersion && this.live > 0 && !effect?.file.growth &&
      Math.abs(nowMs - this.writtenMs) < this.stillMs(take.level, hold) &&
      this.writtenAhead.dot(eye.ahead) > SAME_TURN && this.writtenAt.distanceTo(eye.place) < this.far * SAME_PLACE && this.level(this.sharpness) === take.level;
    if (this.still) return;
    this.keeps = hold > 0;
    this.writtenMs = nowMs;
    this.writtenVersion = this.version;
    this.writtenAt.copy(eye.place);
    this.writtenAhead.copy(eye.ahead);
    // Not every system has one.
    this.blocks.forEach(block => { block.count = 0; });
  }

  private stillMs(level: number, hold: number): number {
    if (level > 0.5) return hold;
    if (level > 0.25) return Math.max(STILL_HALF_MS, hold);
    // Each has its own pace, so that they do not all go on in the same picture.
    return (this.pixels < TINY_PIXELS ? STILL_TINY_MS : STILL_FEW_MS) * (0.7 + 0.6 * chance(this.options.seed, 41));
  }

  /** How far from its middle it can show. The smoke of a rocket reaches far behind it. */
  get reach(): number { return this.extent.reach * (this.options.scale ?? 1) * 1.6 + (this.options.trail ? TRAIL : 1); }

  /** Share of the particles to work out: 1, a half, a quarter, or an eighth. */
  private level(keep: number): number {
    // The smoke of a rocket depends on its way, which is not kept for long.
    if (this.options.trail) return 1;
    const now = this.take?.level;
    return now !== undefined && keep <= now && keep > now / 3 ? now : 2 ** Math.ceil(Math.log2(keep) - 1e-6);
  }

  /** Bring the particles to a time. Another level starts anew beside the one that shows,
   * so that nothing vanishes meanwhile. False when nothing can show yet. */
  advance(seconds: number, scale: number, deadline: number): boolean {
    const { effect } = this;
    if (!effect) return false;
    if (this.take && seconds < this.take.reached) this.take = this.next = null;
    const level = this.level(this.sharpness);
    if (this.take?.level === level) this.next = null;
    else if (performance.now() <= deadline) {
      if (this.next?.level !== level || seconds < this.next.reached) this.next = new Take(this, effect, level, scale);
      if (this.next.advance(seconds, this, deadline)) {
        this.take = this.next;
        this.next = null;
      }
    }
    const { take } = this;
    if (!take) return false;
    const late = seconds - take.reached > LATE_SECONDS;
    if ((late && performance.now() > deadline) || !take.advance(seconds, this, late ? deadline : Infinity)) return false;
    this.live = take.live;
    return true;
  }
}

/** A system to draw, with everything that decides its place among the others. */
interface Entry { playing: Playing; run: SystemRun; index: number; band: number; far: number; order: number; depth: number; paint: number }

/** The nearer effect comes later. Of about the same distance, the order of the game counts. */
const compareEntries = (a: Entry, b: Entry): number => b.band - a.band || a.order - b.order || b.depth - a.depth || a.paint - b.paint || b.far - a.far;

/** Plays the particle effects of the game at the time of the replay. */
export class EffectPlayer {
  /** Time that one frame spends on effects that it has to catch up with. */
  catchUpMs = CATCH_UP_MS;
  readonly root = new THREE.Group();
  readonly files: EffectFiles;
  readonly draw = new ParticleDraw();
  readonly solids = new SolidDraw();
  private readonly playing = new Set<Playing>();
  private readonly ground: (x: number, z: number) => number | null;
  private readonly eye: Eye = { place: new THREE.Vector3(), right: new THREE.Vector3(), up: new THREE.Vector3(), ahead: new THREE.Vector3(), pixels: 1, height: 1, wide: 1 };
  private level: typeof PARTICLE_LEVELS[ParticleLevel] = PARTICLE_LEVELS.high;
  private nowMs = -Infinity;
  /** Metres that the camera has gone. */
  private way = 0;
  private readonly visible: Playing[] = [];
  private readonly entries: Entry[] = [];
  private dirty = false;
  private shown = false;
  /** Particles in the last picture. */
  drawn = 0;
  /** Draws more pictures on top, such as bullets. */
  extra?: (draw: ParticleDraw, solids: SolidDraw, eye: Eye) => void;

  /** `ground` gives the height of the land in renderer space. */
  constructor(source: EffectSource, upload: (texture: THREE.Texture) => Promise<void> | undefined | void, changed: () => void, ground: (x: number, z: number) => number | null = () => null) {
    this.files = new EffectFiles(source, upload, () => { this.dirty = true; changed(); });
    this.ground = ground;
    this.root.add(this.solids.root, this.draw.mesh);
  }

  get active(): number { return this.playing.size; }

  /** Load an effect and its pictures before it is needed. */
  prepare(name: string, priority: LoadPriority = LOAD_PRIORITY.common): void { this.files.get(name, priority); }

  /** Choose how many particles show. Those that stay get larger instead. */
  setParticles(level: ParticleLevel): void {
    this.level = PARTICLE_LEVELS[level];
    this.dirty = true;
  }

  /** Play a prefab, given by its number, its path, or the prefab that names it. */
  play(prefab: string | number | PrefabLink, options: PlayOptions): EffectHandle {
    const playing = new Playing(typeof prefab === 'number' ? String(prefab) : prefab, options);
    this.playing.add(playing);
    this.dirty = true;
    return playing;
  }

  /** Take every effect away, for example after a jump in time. */
  clear(): void {
    this.playing.clear();
    this.dirty = true;
  }

  /** Draw the effects at a time of the replay. Returns true when the picture changes. */
  update(nowMs: number, camera: THREE.PerspectiveCamera, view: CullView, moved: boolean, more = false): boolean {
    if (!this.dirty && !moved && nowMs === this.nowMs && !this.learned(nowMs, view)) return false;
    const dirty = this.dirty;
    this.dirty = false;
    this.nowMs = nowMs;
    if (!this.playing.size && !this.shown && !more) return dirty;
    const e = camera.matrixWorld.elements, { eye } = this;
    // Another lens shows other things, as if the camera had gone far.
    this.way += eye.pixels === view.pixels ? Math.hypot(e[12] - eye.place.x, e[13] - eye.place.y, e[14] - eye.place.z) : FAR_WAY;
    eye.place.set(e[12], e[13], e[14]);
    eye.right.set(e[0], e[1], e[2]);
    eye.up.set(e[4], e[5], e[6]);
    eye.ahead.set(-e[8], -e[9], -e[10]);
    eye.pixels = view.pixels;
    eye.height = 2 / camera.projectionMatrix.elements[5];
    eye.wide = camera.aspect;
    const visible = this.select(nowMs, view);
    this.fit(visible);
    this.draw.begin();
    this.solids.begin();
    this.surfaces(visible, nowMs);
    this.write(this.sort(visible), nowMs, eye);
    this.extra?.(this.draw, this.solids, eye);
    this.draw.end(this.files.values);
    this.solids.end();
    this.drawn = this.draw.count;
    const before = this.shown;
    this.shown = visible.length > 0 || this.draw.count > 0;
    return before || this.shown || dirty;
  }

  /** True when an effect that stood at a guess has its real place now. */
  private learned(nowMs: number, view: CullView): boolean {
    let learned = false;
    for (const playing of this.playing) if (playing.unsure) {
      playing.find(nowMs, view);
      if (!playing.unsure) learned = true;
    }
    return learned;
  }

  /** The effects in view, brought to their time, the largest first. */
  private select(nowMs: number, view: CullView): Playing[] {
    const { visible, way } = this;
    visible.length = 0;
    for (const playing of this.playing) {
      if (playing.sleeps(nowMs, way)) continue;
      const seconds = (nowMs - playing.options.tMs) / 1000;
      if (seconds < 0 && !playing.removed) continue;
      const found = playing.effect ?? this.find(playing), effect = playing.effect = found ?? undefined;
      if (!effect) {
        // The game has nothing to show for it, or it has not arrived yet.
        if (playing.removed || found === null || seconds > MAX_SECONDS) this.playing.delete(playing);
        continue;
      }
      const { file } = effect, { options } = playing, extent = playing.extent ??= measure(file);
      const ends = Math.min(extent.seconds, file.life !== undefined && !options.place ? file.life : Infinity, (playing.stopMs - options.tMs) / 1000 + extent.longest);
      if (playing.removed || seconds > ends) {
        this.playing.delete(playing);
        continue;
      }
      playing.find(nowMs, view);
      const { x, y, z } = playing.middle;
      playing.far = Math.max(0.1, Math.hypot(x - view.x, y - view.y, z - view.z));
      const size = extent.reach * (options.scale ?? 1) * view.pixels, limit = Math.min(playing.hidden ??= hiddenFrom(file, options), size / MIN_PIXELS);
      if (playing.far > limit) {
        playing.sleep(nowMs, way, playing.far - limit);
        continue;
      }
      playing.pixels = size / playing.far;
      playing.sharpness = sharpness(playing, this.level.full);
      if (!inView(view, x, y, z, playing.reach)) continue;
      // It goes with what it stands on. Players stay, and only what they hold has a guess.
      if (!options.guess && view.cutsAway(x, y, z)) continue;
      visible.push(playing);
    }
    visible.sort((a, b) => b.pixels - a.pixels);
    const deadline = performance.now() + this.catchUpMs;
    let kept = 0;
    for (const playing of visible) if (this.bring(playing, nowMs, deadline)) visible[kept++] = playing;
    visible.length = kept;
    return visible;
  }

  /** Bring an effect to its time. False when nothing of it shows. */
  private bring(playing: Playing, nowMs: number, deadline: number): boolean {
    playing.walls ??= this.wallsOf(playing);
    playing.settle(nowMs, this.eye, this.level.hold);
    if (playing.still) return true;
    const there = playing.advance((nowMs - playing.options.tMs) / 1000, this.growth(playing), deadline);
    // The next picture goes on.
    if (!there || playing.next) this.dirty = true;
    return there && (playing.live > 0 || playing.effect?.file.mark !== undefined || !!playing.effect?.file.lamps.length);
  }

  private find(playing: Playing): LoadedEffect | null | undefined {
    if (playing.name === null && playing.link) {
      const host = this.files.get(playing.link.prefab, LOAD_PRIORITY.shown);
      if (!host) return host;
      const named = host.file.links?.[playing.link.link];
      if (named === undefined) return null;
      playing.name = named;
    }
    return playing.name === null ? null : this.files.get(playing.name, LOAD_PRIORITY.shown);
  }

  /** Small effects of the game get larger with the distance. */
  private growth({ effect, far }: Playing): number {
    const growth = effect?.file.growth;
    if (!growth) return 1;
    const share = Math.max(0, Math.min(1, (far - growth.near) / Math.max(1, growth.far - growth.near)));
    return growth.min + (growth.max - growth.min) * share;
  }

  private wallsOf({ options, middle }: Playing): readonly Wall[] {
    const walls: Wall[] = options.surface ? [options.surface] : [], height = this.ground(middle.x, middle.z);
    if (height !== null && height < middle.y + 1) walls.push({ x: 0, y: 1, z: 0, at: height });
    return walls;
  }

  /** Decide how many of its particles each effect shows. */
  private fit(visible: readonly Playing[]): void {
    let room: number = this.level.most;
    for (const playing of visible) {
      const { live, look } = playing;
      const all = live / (playing.take?.level ?? 1);
      look.keep = Math.min(1, Math.max(LEAST_KEPT, Math.min(playing.sharpness, playing.options.trail ? 1 : playing.pixels * PER_PIXEL / Math.max(1, all))));
      const wanted = all * look.keep;
      if (wanted > room) look.keep *= Math.max(0, room) / wanted;
      room -= Math.min(wanted, Math.max(0, room));
    }
  }

  /** Marks on walls, and the light that an effect throws on its surface. They lie
   * behind everything else, so they come first. */
  private surfaces(visible: readonly Playing[], nowMs: number): void {
    for (const { effect, options } of visible) {
      const mark = effect?.file.mark, paint = mark && effect.paints[mark.look];
      if (!mark || !paint?.ready || !options.at) continue;
      _normal.set(-(options.at.normal?.[0] ?? 0), options.at.normal?.[1] ?? 1, options.at.normal?.[2] ?? 0).normalize();
      along(_normal, chance(options.seed, 1) * Math.PI * 2, _right, _away);
      _spot.set(-options.at.position[0], options.at.position[1], options.at.position[2]).addScaledVector(_normal, MARK_GAP);
      this.draw.use(paint.index);
      this.draw.add(_spot, _right.multiplyScalar(mark.size[0] / 2), _away.multiplyScalar(mark.size[2] / 2), WHITE, FULL);
    }
    this.draw.use(this.files.lamp.index);
    for (const playing of visible) playing.effect?.file.lamps.forEach((lamp, index) => {
      if ((playing.options.parts?.lamps.has(index) ?? (lamp.active && !lamp.spot)) && lamp.range >= 2) this.shine(playing, lamp, (nowMs - playing.options.tMs) / 1000);
    });
  }

  /** A lamp as a bright circle on the nearest surface. */
  private shine(playing: Playing, lamp: Lamp, time: number): void {
    let power = lamp.intensity;
    if (lamp.course) {
      const [course, seconds, again] = lamp.course, share = time / Math.max(seconds, 0.01);
      power = share > 1 && !again ? 0 : valueAt(course, again ? share % 1 : share, 0);
    }
    // Some lamps have their brightness in the colour.
    power = Math.min(power, MAX_LIGHT / Math.max(...lamp.color, 0.01));
    if (power <= 0.001 || playing.stopMs < Infinity) return;
    playing.placeAt(playing.options.tMs + time * 1000, _matrix);
    _spot.fromArray(lamp.position).applyMatrix4(_matrix);
    for (const { x, y, z, at } of playing.walls ?? []) {
      const high = _spot.x * x + _spot.y * y + _spot.z * z - at, reach = lamp.range ** 2 - high ** 2;
      if (high < -0.5 || reach <= 0) continue;
      const wide = Math.min(Math.sqrt(reach), MAX_LIGHT_REACH), light = power * AGAINST_DAY / (1 + 25 * (high / lamp.range) ** 2);
      _normal.set(-x, y, z);
      along(_normal, 0, _right, _away);
      _spot.set(-(_spot.x - x * high), _spot.y - y * high, _spot.z - z * high).addScaledVector(_normal, 0.05);
      this.draw.add(_spot, _right.multiplyScalar(wide), _away.multiplyScalar(wide), [lamp.color[0] * light, lamp.color[1] * light, lamp.color[2] * light, 1], FULL);
      return;
    }
  }

  /** The systems to draw: far effects before near ones, and in the order of the game
   * among those of about the same distance. */
  private sort(visible: readonly Playing[]): Entry[] {
    const { entries } = this;
    entries.length = 0;
    for (const playing of visible) {
      const { take, effect, far, still, blocks } = playing;
      if (playing.look.keep <= 0 || !take || !effect) continue;
      const band = Math.floor(Math.log(far) / DISTANCE_STEP);
      for (let index = 0; index < take.runs.length; index++) {
        const run = take.runs[index];
        if (!run?.count) continue;
        const { distance, look, draw: { order, depth } } = run.system;
        if ((still && !(blocks[index] as Block | undefined)?.count && !effect.solids[index]) || (distance !== undefined && far > distance)) continue;
        entries.push({ playing, run, index, band, far, order, depth, paint: look === null ? -1 : effect.paints[look]?.index ?? -1 });
      }
    }
    return entries.sort(compareEntries);
  }

  private write(entries: readonly Entry[], nowMs: number, eye: Eye): void {
    for (const { playing, run, index } of entries) {
      const effect = playing.effect!, time = (nowMs - playing.options.tMs) / 1000, solids = effect.solids[index];
      if (solids) writeSolids(run, time, solids, playing.look, eye, this.solids);
      else if (run.system.look !== null) {
        const paint = effect.paints[run.system.look];
        if (!paint?.ready) continue;
        const block = playing.blocks[index] as Block | undefined;
        if (playing.still && block) {
          this.draw.use(paint.index);
          this.draw.again(block);
          continue;
        }
        const first = this.draw.count;
        writeParticles(run, time, paint, playing.look, eye, this.draw);
        if (playing.keeps || (playing.take && playing.take.level <= 0.5)) this.draw.keep(first, playing.blocks[index] ??= { data: new Float32Array(0), count: 0 });
      }
    }
  }

  /** Something of every kind that it draws, so its shaders can be made early. */
  samples(): THREE.Group {
    const group = new THREE.Group();
    const { geometry, material } = this.draw.mesh;
    group.add(new THREE.Mesh(geometry, material), this.solids.sample());
    return group;
  }

  dispose(): void {
    this.playing.clear();
    this.files.dispose();
    this.draw.dispose();
    this.solids.dispose();
  }
}

/** Share of its particles that an effect needs at its size. */
function sharpness({ options, pixels }: Playing, full: number): number {
  // What flies leaves smoke over a much longer way than its own size.
  return Math.min(1, Math.max(LEAST_KEPT, (options.trail ? pixels * 4 : pixels) / full));
}

/** True when a sphere touches the picture. */
export function inView({ planes }: CullView, x: number, y: number, z: number, radius: number): boolean {
  for (let i = 0; i < 24; i += 4) if (planes[i] * x + planes[i + 1] * y + planes[i + 2] * z + planes[i + 3] < -radius) return false;
  return true;
}
