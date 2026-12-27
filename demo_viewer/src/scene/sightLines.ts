import * as THREE from 'three';
import { clanColorHex } from '../utils.ts';
import { EFFECT_ORDER } from './effects/solidDraw.ts';
import { SightRays, type Cast, type SightRay } from './solids/sightRays.ts';

/** Width of a line and of the mark at its end, in pixels of a picture with 1440 rows. */
const WIDTH = 2, MARK = 9, ROWS = 1440;
/** Thinner lines than this many pixels break up. */
const LEAST_WIDTH = 1.4;
/** How strong a line shows behind a wall. */
const BEHIND = 0.32;
/** Colour of the watched and of the selected player. */
const CREAM = 0xefece3;
/** Numbers of one line: start, end, and colour with the size of the mark. */
const STRIDE = 10;
const FIRST_ROOM = 64;
/** The head of somebody who runs is before the place of his eyes in the recording, by this
 * many metres at most. */
const MOST_BEFORE = 0.6;

const VERTEX = /* glsl */`
attribute vec3 start;
attribute vec3 end;
attribute vec4 look;
uniform vec2 picture;
uniform float width;
uniform float mark;
varying vec3 vColor;
varying vec2 vPlace;
varying float vHalf;
// Points behind the camera have no place in the picture.
const float NEAREST = 0.05;
void main() {
  vColor = look.rgb;
  vec4 from = viewMatrix * vec4( start, 1.0 ), to = viewMatrix * vec4( end, 1.0 );
  gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
  if ( position.z > 0.5 ) {
    if ( look.a == 0.0 || to.z > - NEAREST ) return;
    // It lies on a wall, which must not cover half of it.
    to.xyz *= 1.0 - min( 0.08 / length( to.xyz ), 0.5 );
    vHalf = mark * 0.5;
    vPlace = position.xy * ( vHalf + 1.5 );
    gl_Position = projectionMatrix * to;
    gl_Position.xy += vPlace * 2.0 / picture * gl_Position.w;
    return;
  }
  if ( from.z > - NEAREST && to.z > - NEAREST ) return;
  if ( from.z > - NEAREST ) from = mix( from, to, ( from.z + NEAREST ) / ( from.z - to.z ) );
  if ( to.z > - NEAREST ) to = mix( to, from, ( to.z + NEAREST ) / ( to.z - from.z ) );
  vec4 a = projectionMatrix * from, b = projectionMatrix * to;
  vec2 way = ( b.xy / b.w - a.xy / a.w ) * picture;
  way = dot( way, way ) > 1e-6 ? normalize( way ) : vec2( 1.0, 0.0 );
  vHalf = width * 0.5;
  vPlace = vec2( 0.0, position.y * ( vHalf + 1.5 ) );
  gl_Position = position.x < 0.0 ? a : b;
  gl_Position.xy += vec2( - way.y, way.x ) * vPlace.y * 2.0 / picture * gl_Position.w;
}
`;

// A dark rim keeps bright colours visible in front of snow and clouds.
const FRAGMENT = /* glsl */`
uniform float opacity;
varying vec3 vColor;
varying vec2 vPlace;
varying float vHalf;
void main() {
  float away = length( vPlace );
  float inside = clamp( vHalf + 0.5 - away, 0.0, 1.0 ), all = max( inside, clamp( vHalf + 1.5 - away, 0.0, 1.0 ) * 0.35 );
  gl_FragColor = vec4( vColor * inside / max( all, 1e-3 ), all * opacity );
  #include <colorspace_fragment>
}
`;

/** Who looks where. */
export interface Lookers {
  readonly playerKeys: Iterable<string>;
  /** False for one who does not look or does not show. */
  lookOf(key: string, eye: THREE.Vector3, way: THREE.Vector3): boolean;
  getVisual(key: string): { readonly clanId: string | null; readonly selected: boolean } | undefined;
}

/** Writes the place of a player's head. False when nobody knows it. */
export type HeadOf = (key: string, out: THREE.Vector3) => boolean;

const _eye = new THREE.Vector3();
const _way = new THREE.Vector3();
const _head = new THREE.Vector3();
const _color = new THREE.Color();

/** A straight line from the eyes of each player to the point that he looks at. */
export class SightLines {
  readonly root = new THREE.Group();
  private readonly rays: SightRays;
  private readonly uniforms = { picture: { value: new THREE.Vector2(1, 1) }, width: { value: WIDTH }, mark: { value: MARK } };
  private readonly front = this.meshOf(1, THREE.LessEqualDepth);
  private readonly behind = this.meshOf(BEHIND, THREE.GreaterDepth);
  private geometry = geometryFor(FIRST_ROOM);
  /** `before` is where the line comes out of the head, in metres from the eyes. */
  private readonly looks: { ray: SightRay; color: number; before: number }[] = [];
  private readonly headOf: HeadOf;
  private count = 0;

  constructor(cast: Cast, headOf: HeadOf = () => false) {
    this.rays = new SightRays(cast);
    this.headOf = headOf;
    this.root.add(this.behind, this.front);
    this.root.visible = false;
    this.front.geometry = this.behind.geometry = this.geometry;
  }

  /** Behind walls a line shows less, or not at all. */
  set throughWalls(on: boolean) { this.behind.visible = on; }

  /** The time or the replay is another one. */
  clear(): void { this.rays.clear(); }

  /** Pixels of the picture. */
  setSize(width: number, height: number): void {
    const share = height / ROWS;
    this.uniforms.picture.value.set(width, height);
    this.uniforms.width.value = Math.max(LEAST_WIDTH, WIDTH * share);
    this.uniforms.mark.value = MARK * share;
  }

  /** Bring the lines up to date. Null shows none. True when the picture changes. */
  update(world: Lookers | null, watched: string | null): boolean {
    const { looks } = this, before = this.root.visible;
    this.root.visible = world !== null;
    if (!world) return before;
    looks.length = 0;
    for (const key of world.playerKeys) {
      if (!world.lookOf(key, _eye, _way)) continue;
      const view = world.getVisual(key)!, ray = this.rays.aim(key, _eye, _way);
      const before = this.headOf(key, _head) ? THREE.MathUtils.clamp(_head.sub(_eye).dot(_way), 0, MOST_BEFORE) : 0;
      looks.push({ ray, before, color: view.selected || key === watched ? CREAM : clanColorHex(view.clanId) });
    }
    this.rays.test();
    return this.write() || !before;
  }

  private write(): boolean {
    const { looks } = this;
    let numbers = numbersOf(this.geometry);
    if (looks.length * STRIDE > numbers.array.length) {
      this.geometry.dispose();
      this.geometry = this.front.geometry = this.behind.geometry = geometryFor(looks.length * 2);
      numbers = numbersOf(this.geometry);
      this.count = 0;
    }
    const array = numbers.array as Float32Array;
    let at = 0, changed = false;
    const put = (value: number): void => {
      const next = Math.fround(value);
      if (array[at] !== next) { array[at] = next; changed = true; }
      at++;
    };
    for (const { ray, color, before } of looks) {
      const { eye, way, length } = ray, start = Math.min(before, length);
      if (length === 0) continue;
      put(eye.x + way.x * start); put(eye.y + way.y * start); put(eye.z + way.z * start);
      put(eye.x + way.x * length); put(eye.y + way.y * length); put(eye.z + way.z * length);
      _color.setHex(color);
      put(_color.r); put(_color.g); put(_color.b);
      put(ray.ends ? 1 : 0);
    }
    const count = at / STRIDE;
    if (!changed && count === this.count) return false;
    this.count = this.geometry.instanceCount = count;
    numbers.needsUpdate = true;
    return true;
  }

  private meshOf(opacity: number, depthFunc: THREE.DepthModes): THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial> {
    const mesh = new THREE.Mesh(new THREE.InstancedBufferGeometry(), new THREE.ShaderMaterial({
      name: 'sight line', vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms: { ...this.uniforms, opacity: { value: opacity } },
      transparent: true, depthWrite: false, depthFunc, toneMapped: false,
    }));
    mesh.frustumCulled = false;
    // In front of smoke, and below the names.
    mesh.renderOrder = EFFECT_ORDER + 1.5;
    return mesh;
  }

  dispose(): void {
    this.root.removeFromParent();
    this.geometry.dispose();
    this.front.material.dispose();
    this.behind.material.dispose();
  }
}

/** Room for `most` lines: a strip for the line, and a square for the mark at its end. */
function geometryFor(most: number): THREE.InstancedBufferGeometry {
  const geometry = new THREE.InstancedBufferGeometry();
  const square = (z: number): number[] => [-1, -1, z, 1, -1, z, 1, 1, z, -1, 1, z];
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([...square(0), ...square(1)], 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
  const numbers = new THREE.InstancedInterleavedBuffer(new Float32Array(most * STRIDE), STRIDE).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('start', new THREE.InterleavedBufferAttribute(numbers, 3, 0));
  geometry.setAttribute('end', new THREE.InterleavedBufferAttribute(numbers, 3, 3));
  geometry.setAttribute('look', new THREE.InterleavedBufferAttribute(numbers, 4, 6));
  geometry.instanceCount = 0;
  return geometry;
}

const numbersOf = (geometry: THREE.InstancedBufferGeometry): THREE.InterleavedBuffer => (geometry.getAttribute('start') as THREE.InterleavedBufferAttribute).data;
