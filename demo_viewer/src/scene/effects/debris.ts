import * as THREE from 'three';
import { localTexture } from '../localMaterial.ts';
import { parseLocalTexture } from '../localFiles.ts';
import { LOAD_PRIORITY } from '../loadQueue.ts';
import { mirror } from '../poses.ts';
import { chance } from './curves.ts';
import { inView } from './effectPlayer.ts';
import { parseEffectFile, type EffectFile, type ParticleLook } from './effectFile.ts';
import { SOLID_FRAGMENT } from './solidDraw.ts';
import type { EffectSource } from './effectFiles.ts';
import type { CullView } from '../cullView.ts';
import type { Vec3 } from '../../replay/types.ts';

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_TEXTURE_BYTES = 8 * 1024 * 1024;
/** Longer side of the pictures in pixels. All parts of buildings share one. */
const TEXTURE_LIMIT = 1024;
/** How long pieces lie there, and the last part of it in which they shrink, in seconds.
 * The game moves them with its physics, so these and the flight are a guess. */
const LIFE = 10;
const SHRINKS = 1.5;
/** Most broken things of one kind at once. */
const MAX_COPIES = 128;
/** Pieces fly at most this far from their entity, in metres. */
const REACH = 7;
/** An entity with a size of about three metres shows from this many pixels on. */
const MIN_PIXELS = 6;
const SIZE = 3;
/** Numbers of a copy: turn, place with the time, and floor with the seed. */
const NUMBERS = 12;

// A piece falls, tumbles, jumps once, and lies flat. The place at any time comes from the
// time alone, so nothing has to be kept from picture to picture.
const VERTEX = /* glsl */`
attribute vec4 middle;
attribute vec4 thin;
attribute vec4 turn;
attribute vec4 start;
attribute vec4 ends;
uniform float now;
varying vec2 vUv;
varying vec4 vColor;
varying vec3 vNormalWay;
#include <common>
#include <fog_pars_vertex>
const float PULL = 9.81;
float dice( float salt ) {
  vec3 p = fract( vec3( middle.w, ends.y, salt ) * vec3( 0.1031, 0.1030, 0.0973 ) );
  p += dot( p, p.yzx + 33.33 );
  return fract( ( p.x + p.y ) * p.z );
}
vec3 turnedBy( vec4 q, vec3 v ) { return v + 2.0 * cross( q.xyz, cross( q.xyz, v ) + q.w * v ); }
vec3 around( vec3 axis, float angle, vec3 v ) {
  float c = cos( angle );
  return v * c + cross( axis, v ) * sin( angle ) + axis * dot( axis, v ) * ( 1.0 - c );
}
void main() {
  vUv = uv;
  vColor = vec4( 1.0 );
  float age = max( now - start.w, 0.0 );
  vec3 from = turnedBy( turn, middle.xyz ) + start.xyz, flat_ = turnedBy( turn, thin.xyz );
  vec3 speed = vec3( dice( 1.0 ) - 0.5, dice( 2.0 ) * 0.6 - 0.1, dice( 3.0 ) - 0.5 ) * 3.0;
  float rest = min( ends.x + thin.w, from.y ), high = from.y - rest;
  float hits = sqrt( speed.y * speed.y + 2.0 * PULL * high ), lands = max( ( speed.y + hits ) / PULL, 0.05 );
  float jump = hits * 0.22, jumps = 2.0 * jump / PULL, second = clamp( age - lands, 0.0, jumps );
  float first = min( age, lands );
  vec3 at = from;
  at.xz += speed.xz * ( first + 0.4 * second );
  at.y = age < lands ? from.y + speed.y * age - 0.5 * PULL * age * age : rest + jump * second - 0.5 * PULL * second * second;
  // It turns until its thin side is up, some with half turns more.
  if ( flat_.y < 0.0 ) flat_ = -flat_;
  vec3 axis = cross( flat_, vec3( 0.0, 1.0, 0.0 ) );
  float lean = length( axis );
  axis = lean > 0.01 ? axis / lean : vec3( 1.0, 0.0, 0.0 );
  float whole = atan( lean, flat_.y ) + PI * floor( dice( 4.0 ) * 1.0 + min( high * 0.3, 1.0 ) );
  float done = min( age / ( lands + jumps ), 1.0 ), yaw = ( dice( 5.0 ) - 0.5 ) * 4.0 * done;
  float size = 1.0 - smoothstep( ${(LIFE - SHRINKS).toFixed(1)}, ${LIFE.toFixed(1)}, age );
  vec3 up = vec3( 0.0, 1.0, 0.0 );
  vec3 own = around( up, yaw, around( axis, whole * done, turnedBy( turn, position ) ) );
  vNormalWay = around( up, yaw, around( axis, whole * done, turnedBy( turn, normal ) ) );
  vec4 mvPosition = viewMatrix * vec4( at + own * size, 1.0 );
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const white = new THREE.DataTexture(new Uint8Array(4).fill(255), 1, 1);
white.needsUpdate = true;

function debrisMaterial(look: ParticleLook, now: { value: number }): THREE.ShaderMaterial {
  const material = new THREE.ShaderMaterial({
    name: 'debris', vertexShader: VERTEX, fragmentShader: SOLID_FRAGMENT, fog: true, side: THREE.DoubleSide, defines: { WHOLE: '' },
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      map: { value: white }, tint: { value: new THREE.Vector4().fromArray(look.color) }, glow: { value: new THREE.Vector3() }, cutoff: { value: look.whole ? 0 : look.cutoff }, adds: { value: false },
    },
  });
  material.uniforms.now = now;
  return material;
}

/** All pieces with one look as one mesh in renderer space, each around its own middle. */
export function pieceGeometry({ bodies, solids }: EffectFile, look: number): THREE.BufferGeometry {
  const own = bodies.filter(body => body.look === look);
  let vertices = 0, corners = 0;
  for (const { mesh } of own) {
    vertices += solids[mesh].positions.length / 3;
    corners += solids[mesh].corners.length;
  }
  const position = new Float32Array(vertices * 3), normal = new Float32Array(vertices * 3), uv = new Float32Array(vertices * 2);
  const middle = new Float32Array(vertices * 4), thin = new Float32Array(vertices * 4), index = new Uint32Array(corners);
  let vertex = 0, corner = 0;
  own.forEach(({ mesh, position: place, axes, scale }, piece) => {
    const { positions, normals, uvs, corners: triangles } = solids[mesh], count = positions.length / 3;
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i++) {
      low[i % 3] = Math.min(low[i % 3], positions[i]);
      high[i % 3] = Math.max(high[i % 3], positions[i]);
    }
    const half = scale.map((value, axis) => Math.abs(value) * (high[axis] - low[axis]) / 2), least = half.indexOf(Math.min(...half));
    // Turn a direction of the mesh into the axes of the entity, mirrored.
    const turned = (x: number, y: number, z: number, to: Float32Array, at: number): void => {
      to[at] = -(axes[0] * x + axes[3] * y + axes[6] * z);
      to[at + 1] = axes[1] * x + axes[4] * y + axes[7] * z;
      to[at + 2] = axes[2] * x + axes[5] * y + axes[8] * z;
    };
    const center = low.map((value, axis) => (value + high[axis]) / 2), about = new Float32Array(4), side = new Float32Array(4);
    turned(center[0] * scale[0], center[1] * scale[1], center[2] * scale[2], about, 0);
    about[0] -= place[0];
    about[1] += place[1];
    about[2] += place[2];
    about[3] = piece + 1;
    turned(least === 0 ? 1 : 0, least === 1 ? 1 : 0, least === 2 ? 1 : 0, side, 0);
    side[3] = half[least];
    for (let i = 0; i < count; i++) {
      const at = i * 3, to = vertex + i;
      turned((positions[at] - center[0]) * scale[0], (positions[at + 1] - center[1]) * scale[1], (positions[at + 2] - center[2]) * scale[2], position, to * 3);
      turned(normals[at] / (scale[0] || 1), normals[at + 1] / (scale[1] || 1), normals[at + 2] / (scale[2] || 1), normal, to * 3);
      uv[to * 2] = uvs[i * 2];
      uv[to * 2 + 1] = uvs[i * 2 + 1];
      middle.set(about, to * 4);
      thin.set(side, to * 4);
    }
    // The mirror turns the triangles around, and so does a mirrored piece.
    const flips = scale[0] * scale[1] * scale[2] > 0;
    for (let i = 0; i < triangles.length; i += 3) {
      index[corner++] = triangles[i] + vertex;
      index[corner++] = triangles[flips ? i + 2 : i + 1] + vertex;
      index[corner++] = triangles[flips ? i + 1 : i + 2] + vertex;
    }
    vertex += count;
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geometry.setAttribute('middle', new THREE.BufferAttribute(middle, 4));
  geometry.setAttribute('thin', new THREE.BufferAttribute(thin, 4));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  return geometry;
}

/** What breaks one way: a mesh for each look, which share the copies. */
interface Kind { readonly meshes: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>[]; readonly buffer: THREE.InstancedInterleavedBuffer; used: number }

/** A mesh that is drawn once for each broken thing. */
function copiesOf({ index, attributes }: THREE.BufferGeometry, material: THREE.ShaderMaterial, buffer: THREE.InstancedInterleavedBuffer): Kind['meshes'][number] {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setIndex(index);
  for (const name of Object.keys(attributes)) geometry.setAttribute(name, attributes[name]);
  ['turn', 'start', 'ends'].forEach((name, i) => { geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(buffer, 4, i * 4)); });
  geometry.instanceCount = 0;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.visible = false;
  return mesh;
}

function newBuffer(copies: number): THREE.InstancedInterleavedBuffer {
  return new THREE.InstancedInterleavedBuffer(new Float32Array(copies * NUMBERS), NUMBERS).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedInterleavedBuffer;
}

interface Broken { readonly name: string; readonly tMs: number; readonly x: number; readonly y: number; readonly z: number; readonly numbers: Float32Array }

/** A broken thing in the axes of the game. */
export interface Breaking {
  /** Name of the file with the pieces. */
  readonly name: string;
  readonly tMs: number;
  readonly seed: number;
  readonly position: Vec3;
  readonly up: Vec3;
  readonly ahead: Vec3;
  /** Height at which the pieces lie. */
  readonly floor: number;
}

const _across = new THREE.Vector3();
const _up = new THREE.Vector3();
const _ahead = new THREE.Vector3();
const _matrix = new THREE.Matrix4();
const _turn = new THREE.Quaternion();

/** Draws the pieces of broken things. The graphics card moves them, so a thing costs only
 * a few numbers in each picture. */
export class Debris {
  readonly root = new THREE.Group();
  private readonly source: EffectSource;
  private readonly upload: (texture: THREE.Texture) => Promise<void> | undefined | void;
  private readonly changed: () => void;
  private readonly kinds = new Map<string, Kind | null>();
  private readonly pictures = new Map<string, Promise<THREE.Texture>>();
  private readonly now = { value: 0 };
  private broken: Broken[] = [];
  /** Time that the numbers of the shader count from, which keeps them small. */
  private base = 0;
  private lastMs = -Infinity;
  private dirty = false;
  private shown = false;
  private disposed = false;

  constructor(source: EffectSource, upload: (texture: THREE.Texture) => Promise<void> | undefined | void, changed: () => void) {
    this.source = source;
    this.upload = upload;
    this.changed = changed;
  }

  get active(): number { return this.broken.length; }

  add({ name, tMs, seed, position: [x, y, z], up, ahead, floor }: Breaking): void {
    if (!this.broken.length) this.base = tMs;
    if (!this.kinds.has(name)) {
      this.kinds.set(name, null);
      void this.load(name).catch(() => {});
    }
    _up.fromArray(up).normalize();
    _across.crossVectors(_up, _ahead.fromArray(ahead)).normalize();
    _ahead.crossVectors(_across, _up);
    mirror(_matrix.makeBasis(_across, _up, _ahead));
    _turn.setFromRotationMatrix(_matrix);
    const numbers = Float32Array.of(_turn.x, _turn.y, _turn.z, _turn.w, -x, y, z, (tMs - this.base) / 1000, floor, Math.floor(chance(seed, 7) * 4096), 0, 0);
    this.broken.push({ name, tMs, x: -x, y, z, numbers });
    this.dirty = true;
  }

  clear(): void {
    this.broken = [];
    this.dirty = true;
  }

  private async load(name: string): Promise<void> {
    const file = parseEffectFile(new TextDecoder().decode(await this.source.file(`effect/${name}`, MAX_FILE_BYTES, LOAD_PRIORITY.shown)));
    const buffer = newBuffer(MAX_COPIES), meshes: Kind['meshes'] = [];
    for (const [at, look] of file.looks.entries()) {
      // One look at a time, so no picture waits for all of them.
      await new Promise(resolve => { setTimeout(resolve); });
      const picture = look.map ? await this.picture(look.map.id) : null;
      if (this.disposed) return;
      const material = debrisMaterial(look, this.now), pieces = pieceGeometry(file, at);
      if (picture) material.uniforms.map.value = picture;
      meshes.push(copiesOf(pieces, material, buffer));
    }
    if (!meshes.length || this.disposed) return;
    this.kinds.set(name, { meshes, buffer, used: 0 });
    this.root.add(...meshes);
    this.dirty = true;
    this.changed();
  }

  private picture(id: string): Promise<THREE.Texture> {
    let picture = this.pictures.get(id);
    if (!picture) this.pictures.set(id, picture = (async () => {
      const texture = localTexture(parseLocalTexture(await this.source.file(`texture/${id}?limit=${TEXTURE_LIMIT}`, MAX_TEXTURE_BYTES, LOAD_PRIORITY.shown)));
      await this.upload(texture);
      return texture;
    })());
    return picture;
  }

  /** Bring the pieces to a time of the replay. Returns true when the picture changes. */
  update(nowMs: number, view: CullView, moved: boolean): boolean {
    if (!this.dirty && ((!moved && nowMs === this.lastMs) || (!this.broken.length && !this.shown))) return false;
    this.dirty = false;
    this.lastMs = nowMs;
    this.now.value = (nowMs - this.base) / 1000;
    this.broken = this.broken.filter(({ tMs }) => nowMs - tMs < LIFE * 1000);
    for (const kind of this.kinds.values()) if (kind) kind.used = 0;
    const before = this.shown;
    this.shown = false;
    for (const { name, tMs, x, y, z, numbers } of this.broken) {
      const kind = this.kinds.get(name);
      if (!kind || tMs > nowMs || kind.used >= MAX_COPIES) continue;
      if (SIZE * view.pixels < MIN_PIXELS * Math.hypot(x - view.x, y - view.y, z - view.z) || !inView(view, x, y, z, REACH)) continue;
      (kind.buffer.array as Float32Array).set(numbers, kind.used++ * NUMBERS);
      this.shown = true;
    }
    for (const kind of this.kinds.values()) if (kind) {
      for (const mesh of kind.meshes) {
        mesh.geometry.instanceCount = kind.used;
        mesh.visible = kind.used > 0;
      }
      if (!kind.used) continue;
      kind.buffer.clearUpdateRanges();
      kind.buffer.addUpdateRange(0, kind.used * NUMBERS);
      kind.buffer.needsUpdate = true;
    }
    return before || this.shown;
  }

  /** A mesh to make the shader with. Every material here shares it. */
  sample(): THREE.Mesh {
    const look: ParticleLook = { name: '', shader: '', color: [1, 1, 1, 1], tint: [1, 1, 1, 1], glow: [0, 0, 0], strength: 1, glowScale: 1, highlight: 1, soft: 0, cutoff: 0 };
    const mesh = copiesOf(new THREE.PlaneGeometry(), debrisMaterial(look, this.now), newBuffer(1));
    mesh.visible = true;
    return mesh;
  }

  dispose(): void {
    this.disposed = true;
    for (const kind of this.kinds.values()) for (const { geometry, material } of kind?.meshes ?? []) {
      geometry.dispose();
      material.dispose();
    }
    for (const picture of this.pictures.values()) void picture.then(texture => texture.dispose(), () => {});
    this.root.clear();
  }
}
