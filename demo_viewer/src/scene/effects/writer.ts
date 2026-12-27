import * as THREE from 'three';
import { chance, tintBy, valueAt, valueFor } from './curves.ts';
import { MAX_DRAWN, type ParticleDraw } from './particleDraw.ts';
import { PAINT } from './particleLook.ts';
import { F, FIELDS, PICK, type SystemRun } from './systemRun.ts';
import type { ParticleSystem } from './effectFile.ts';
import type { Paint, SolidAsset } from './effectFiles.ts';
import type { SolidDraw } from './solidDraw.ts';

// Turns the particles of a system into what the graphics card draws. The simulation
// has the axes of the game; here X changes its sign.

/** The camera in renderer space. */
export interface Eye {
  readonly place: THREE.Vector3;
  readonly right: THREE.Vector3;
  readonly up: THREE.Vector3;
  readonly ahead: THREE.Vector3;
  /** Pixels of one metre at a distance of one metre. */
  pixels: number;
  /** Height of the picture in metres at a distance of one metre. */
  height: number;
  /** Its width against its height. */
  wide: number;
}

/** What all systems of an effect share while they are drawn. */
export interface Look {
  /** Share of the particles that is drawn. The rest gets larger instead. */
  keep: number;
  /** Surface that they fade at, in renderer space. A zero normal means none. */
  readonly surface: THREE.Vector4;
}

const STRETCHED = 1, LEVEL = 2, UPRIGHT = 3;
const VIEW = 0, WORLD = 1, LOCAL = 2, FACING = 3, FLIGHT = 4;
/** Smaller particles get this size and less colour, so that they do not flicker. */
const MIN_PIXELS = 1.1;
/** A particle this many times smaller is left out. */
const MAX_FAINT = 5;
/** Brightness of the light in pictures of burning smoke. The game shows it through a
 * camera that adapts itself, and this one does not. */
const SMOKE_GLOW = 0.32;

/** A picture whose texels are at least this many pixels wide is large smoke: with half of
 * the pixels it looks the same. */
const SOFT_TEXEL = 1.5;
/** From this width on, a quarter of the pixels along each side is enough as well. */
const BLURRED_TEXEL = 3;
/** Texels along a picture without a size. */
const TEXELS = 512;

/** Pictures on a surface are drawn a little nearer: a share of their size, up to so many metres. */
const WALL_SHARE = 0.2, WALL_GAP = 0.8;

const _color = new Float32Array(4);
const _middle = new THREE.Vector3();
const _flight = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _ahead = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _matrix = new THREE.Matrix4();
const _size = new THREE.Vector3();
const _turn = new THREE.Quaternion();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _mirror = new THREE.Matrix4();
const _frame = [0, 0, 1, 1];
const _order: { at: number; far: number }[] = [];

/** Place of a particle in renderer space at `clock`, and its flight. */
function placeOf(run: SystemRun, at: number, clock: number): void {
  const { data, system } = run, time = clock - Math.max(run.clock, data[at + F.born]);
  _flight.set(data[at + F.flight], data[at + F.flight + 1], data[at + F.flight + 2]);
  _middle.set(data[at], data[at + 1], data[at + 2]).addScaledVector(_flight, time);
  if (!system.world) {
    const e = run.frame.elements, { x, y, z } = _flight;
    _middle.applyMatrix4(run.frame);
    _flight.set(e[0] * x + e[4] * y + e[8] * z, e[1] * x + e[5] * y + e[9] * z, e[2] * x + e[6] * y + e[10] * z);
  }
  _middle.x = -_middle.x;
  _flight.x = -_flight.x;
}

/** The part of the texture that a particle shows. */
function frameOf({ sheet, draw }: ParticleSystem, age: number, seconds: number, seed: number): void {
  _frame[0] = _frame[1] = 0;
  _frame[2] = _frame[3] = 1;
  if (sheet) {
    const { columns, rows, byRow, row } = sheet, count = byRow ? columns : columns * rows;
    const passed = sheet.fps === undefined ? valueFor(sheet.frame, age, seed, PICK.frame) * sheet.cycles : seconds * sheet.fps / count;
    const share = passed + valueFor(sheet.start, 0, seed, PICK.start);
    // The end of the last round shows the last picture and not the first one again.
    const step = Math.min(count - 1, Math.floor((share >= 1 && sheet.fps === undefined && share <= sheet.cycles ? share % 1 || 0.9999 : share % 1) * count + 1e-6));
    const line = byRow ? row ?? Math.floor(chance(seed, PICK.row) * rows) : Math.floor(step / columns);
    _frame[0] = step % columns / columns;
    _frame[1] = 1 - (line + 1) / rows;
    _frame[2] = 1 / columns;
    _frame[3] = 1 / rows;
  }
  const stretched = draw.mode === STRETCHED, [across, upward] = draw.flip, turned = stretched ? across : upward;
  // A stretched picture keeps its head in front.
  if (!stretched && across > 0 && chance(seed, PICK.flipX) < across) {
    _frame[0] += _frame[2];
    _frame[2] = -_frame[2];
  }
  if (turned > 0 && chance(seed, PICK.flipY) < turned) {
    _frame[1] += _frame[3];
    _frame[3] = -_frame[3];
  }
}

/** Size, turn, and colour of a particle at its age. */
function stateOf(run: SystemRun, at: number, age: number, clock: number, grow: number): void {
  const { system, data } = run, seed = data[at + F.seed], { sizeLife, spin, colorLife } = system;
  let x = data[at + F.size] * grow, y = data[at + F.size + 1] * grow, z = data[at + F.size + 2] * grow;
  if (sizeLife) {
    const [first, second = first, third = first] = sizeLife, share = valueFor(first, age, seed, PICK.sizeLife);
    x *= share;
    y *= second === first ? share : valueFor(second, age, seed, PICK.sizeLife);
    z *= third === first ? share : valueFor(third, age, seed, PICK.sizeLife);
  }
  _size.set(x, y, z);
  let turnX = data[at + F.turn], turnY = data[at + F.turn + 1], turnZ = data[at + F.turn + 2];
  if (spin) {
    const time = clock - Math.max(run.clock, data[at + F.born]);
    if (spin.length > 1) {
      turnX += valueFor(spin[0], age, seed, PICK.spin) * time;
      turnY += valueFor(spin[1], age, seed, PICK.spin) * time;
    }
    turnZ += valueFor(spin.length > 1 ? spin[2] : spin[0], age, seed, PICK.spin) * time;
  }
  _euler.set(turnX, turnY, turnZ);
  for (let i = 0; i < 4; i++) _color[i] = data[at + F.color + i];
  if (colorLife) tintBy(_color, 0, colorLife, age, chance(seed, PICK.colorLife));
}

/** Particles of a run that live at `clock`, the farthest one first when it matters. */
function living(run: SystemRun, clock: number, keep: number, sorted: boolean, eye: Eye): number {
  const { data, count } = run;
  let used = 0;
  // A system with few particles keeps one, or nothing of it would be left.
  const share = count > 1 ? Math.max(keep, 1 / count) : 1;
  for (let i = 0; i < count; i++) {
    const at = i * FIELDS, age = clock - data[at + F.born];
    if (age < 0 || age >= data[at + F.life] || (share < 1 && chance(data[at + F.seed], PICK.keep) >= share)) continue;
    const entry = _order[used] ??= { at: 0, far: 0 };
    used++;
    entry.at = at;
    if (sorted) {
      placeOf(run, at, clock);
      entry.far = _middle.distanceToSquared(eye.place);
    }
  }
  // Most systems have a few, so each finds its place among those before it.
  if (sorted) for (let i = 1; i < used; i++) {
    const entry = _order[i];
    let to = i;
    for (; to > 0 && _order[to - 1].far < entry.far; to--) _order[to] = _order[to - 1];
    _order[to] = entry;
  }
  return used;
}

/** Turn both sides of a picture clockwise. */
function spinBy(angle: number): void {
  if (!angle) return;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  _axis.copy(_right);
  _right.multiplyScalar(cos).addScaledVector(_up, -sin);
  _up.multiplyScalar(cos).addScaledVector(_axis, sin);
}

/** Write the particles of a system. Returns how many there are. */
export function writeParticles(run: SystemRun, time: number, paint: Paint, look: Look, eye: Eye, draw: ParticleDraw): number {
  const { system } = run, { mode, align, length, speedLength, pivot, maxSize } = system.draw, clock = time * system.speed;
  const adds = paint.paint === PAINT.add, count = living(run, clock, look.keep, !adds, eye);
  if (!count) return 0;
  draw.use(paint.index);
  const grow = Math.min(2.5, 1 / Math.sqrt(Math.max(look.keep, 1 / run.count))), e = run.frame.elements, before = draw.count;
  const soft = paint.look?.soft ?? 0, smoke = paint.paint === PAINT.smoke, scale = paint.look?.glowScale ?? 1;
  // A picture is as sharp as its texels, and a sheet shows a part of them.
  const { sheet } = system, image = paint.values.map.image as { width?: number } | null, wide = (image?.width ?? TEXELS) / (sheet?.columns ?? 1);
  const whole = (eye.pixels * eye.height) ** 2 * eye.wide, onWall = soft > 0 && mode !== STRETCHED && look.surface.lengthSq() > 0, smoky = mode !== STRETCHED && paint.paint !== PAINT.lamp && paint.values.cutoff === 0;
  let area = 0, large = 0, blurred = 0;
  for (let i = 0; i < count && draw.count < MAX_DRAWN; i++) {
    const { at } = _order[i], seed = run.data[at + F.seed], seconds = clock - run.data[at + F.born], age = Math.min(seconds / run.data[at + F.life], 1);
    placeOf(run, at, clock);
    stateOf(run, at, age, clock, grow);
    let width = _size.x, height = _size.y, faint = 1;
    _ahead.subVectors(_middle, eye.place);
    const far = Math.max(_ahead.length(), 0.05), limit = maxSize * eye.height * far;
    if (width > limit || height > limit) {
      const less = limit / Math.max(width, height);
      width *= less;
      height *= less;
    }
    const pixels = Math.abs(width) * eye.pixels / far;
    if (pixels < MIN_PIXELS) {
      if (pixels * MAX_FAINT < MIN_PIXELS || (mode !== STRETCHED && pixels < 0.5)) continue;
      faint = pixels / MIN_PIXELS;
      width /= faint;
      if (mode !== STRETCHED) height /= faint;
    }
    if (mode === STRETCHED) {
      const speed = _flight.length();
      if (speed < 1e-5) _flight.copy(eye.up);
      else _flight.divideScalar(speed);
      const long = height * length + speed * speedLength;
      _up.crossVectors(_flight, _ahead);
      if (_up.lengthSq() < 1e-8) _up.copy(eye.right);
      _up.normalize().multiplyScalar(width / 2);
      _right.copy(_flight).multiplyScalar(-long / 2);
      _middle.add(_right);
      if (Math.abs(long) < 1e-5) continue;
    } else {
      if (mode === LEVEL) {
        _right.set(-1, 0, 0);
        _up.set(0, 0, 1);
      } else if (mode === UPRIGHT) {
        _up.set(0, 1, 0);
        _right.crossVectors(_ahead, _up).normalize();
      } else if (align === VIEW || align === FACING) {
        _right.copy(eye.right);
        _up.copy(eye.up);
        if (align === FACING) {
          _right.crossVectors(_ahead, _up).normalize();
          _up.crossVectors(_right, _ahead).normalize();
        }
      } else if (align === FLIGHT && _flight.lengthSq() > 1e-10) {
        _right.crossVectors(_flight, eye.up).normalize();
        _up.crossVectors(_right, _flight).normalize();
      } else if (align === WORLD) {
        _right.set(-1, 0, 0);
        _up.set(0, 1, 0);
      } else {
        _turn.setFromEuler(_euler);
        _right.set(1, 0, 0).applyQuaternion(_turn);
        _up.set(0, 1, 0).applyQuaternion(_turn);
        for (const way of [_right, _up]) {
          const { x, y, z } = way;
          way.set(-(e[0] * x + e[4] * y + e[8] * z), e[1] * x + e[5] * y + e[9] * z, e[2] * x + e[6] * y + e[10] * z);
        }
        _euler.z = 0;
      }
      spinBy(_euler.z);
      _middle.addScaledVector(_right, pivot[0] * width).addScaledVector(_up, pivot[1] * height);
      if (pivot[2]) _middle.addScaledVector(_ahead, pivot[2] * width / far);
      _right.multiplyScalar(width / 2);
      _up.multiplyScalar(height / 2);
    }
    // On a wall, half of the picture would be inside it.
    if (onWall) {
      const nearer = Math.min(Math.abs(height) * WALL_SHARE, WALL_GAP, far / 3), less = 1 - nearer / far;
      _middle.addScaledVector(_ahead, -nearer / far);
      _right.multiplyScalar(less);
      _up.multiplyScalar(less);
    }
    // A picture that the camera flies through must not fill the screen.
    const near = Math.max(Math.abs(width), Math.abs(height)) * 0.7;
    if (far < near && near > 0.3) faint *= Math.max(0, (far - 0.15) / near);
    if (faint <= 0 || _color[3] <= 0.002) continue;
    frameOf(system, age, seconds, seed);
    const glow = smoke ? (system.glow === undefined ? 1 : valueAt(system.glow, age, chance(seed, PICK.glow))) * scale * SMOKE_GLOW : 0;
    _color[3] *= faint;
    const covered = Math.min(whole, Math.abs(width * height) * (eye.pixels / far) ** 2);
    area += covered;
    const texel = Math.abs(width) * eye.pixels / far / wide;
    if (texel > SOFT_TEXEL) large += covered;
    if (texel > BLURRED_TEXEL) blurred += covered;
    draw.add(_middle, _right, _up, _color, _frame, glow, soft, look.surface);
  }
  if (smoky && large > area / 2) draw.large(before, area, blurred);
  else draw.large(before, 0, 0);
  return draw.count - before;
}

/** Write the particles of a system whose particles are meshes. */
export function writeSolids(run: SystemRun, time: number, assets: readonly SolidAsset[], look: Look, eye: Eye, draw: SolidDraw): number {
  const { system } = run, { align, pivot } = system.draw, clock = time * system.speed;
  const count = living(run, clock, look.keep, false, eye);
  let shown = 0;
  for (let i = 0; i < count; i++) {
    const { at } = _order[i], seed = run.data[at + F.seed], seconds = clock - run.data[at + F.born], age = Math.min(seconds / run.data[at + F.life], 1);
    const asset = assets[Math.floor(chance(seed, PICK.mesh) * assets.length)];
    if (!asset.ready) continue;
    placeOf(run, at, clock);
    stateOf(run, at, age, clock, 1);
    const far = _middle.distanceTo(eye.place);
    if (!asset.geometry.boundingSphere) asset.geometry.computeBoundingSphere();
    if (!asset.geometry.boundingBox) asset.geometry.computeBoundingBox();
    if (_size.x * (asset.geometry.boundingSphere?.radius ?? 1) * eye.pixels / far < 0.4) continue;
    // Axes of the game: first the frame that the particle stands in, then its own turn.
    if (align === LOCAL) _matrix.extractRotation(run.frame);
    else if (align === FLIGHT && _flight.lengthSq() > 1e-10) {
      _ahead.set(-_flight.x, _flight.y, _flight.z);
      _matrix.lookAt(_ahead, _axis.set(0, 0, 0), _up.set(0, 1, 0));
    } else _matrix.identity();
    _matrix.multiply(_mirror.makeRotationFromEuler(_euler)).scale(_size);
    const m = _matrix.elements;
    for (const k of [1, 2, 4, 8]) m[k] = -m[k];
    if (pivot[0] || pivot[1] || pivot[2]) {
      // A pivot counts in lengths of the mesh.
      asset.geometry.boundingBox!.getSize(_axis).multiply(_up.fromArray(pivot));
      const { x, y, z } = _axis;
      _middle.x += m[0] * -x + m[4] * y + m[8] * z;
      _middle.y += m[1] * -x + m[5] * y + m[9] * z;
      _middle.z += m[2] * -x + m[6] * y + m[10] * z;
    }
    m[12] = _middle.x;
    m[13] = _middle.y;
    m[14] = _middle.z;
    frameOf(system, age, seconds, seed);
    draw.add(asset, _matrix, _color, _frame);
    shown++;
  }
  return shown;
}

