import * as THREE from 'three';
import { ATMOSPHERE_GLSL } from '../world/atmosphere.ts';
import type { ParticleLook, Solid } from './effectFile.ts';
import type { SolidAsset } from './effectFiles.ts';
import { blendOf, PAINT } from './particleLook.ts';

const VERTEX = /* glsl */`
attribute vec4 across;
attribute vec4 upward;
attribute vec4 along;
attribute vec4 place;
attribute vec4 tone;
attribute vec4 frame;
varying vec2 vUv;
varying vec4 vColor;
varying vec3 vNormalWay;
#include <common>
#include <fog_pars_vertex>
void main() {
  vUv = frame.xy + frame.zw * uv;
  vColor = tone;
  mat4 stands = mat4( across, upward, along, place );
  mat3 turned = mat3( stands );
  vNormalWay = turned * ( normal / vec3( dot( turned[ 0 ], turned[ 0 ] ), dot( turned[ 1 ], turned[ 1 ] ), dot( turned[ 2 ], turned[ 2 ] ) ) );
  vec4 mvPosition = viewMatrix * stands * vec4( position, 1.0 );
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

/** Paints a mesh in the light of the sun and the sky. With `WHOLE` nothing shines through. */
export const SOLID_FRAGMENT = /* glsl */`
uniform sampler2D map;
uniform vec4 tint;
uniform vec3 glow;
uniform float cutoff;
uniform bool adds;
varying vec2 vUv;
varying vec4 vColor;
varying vec3 vNormalWay;
#include <common>
#include <fog_pars_fragment>
${ATMOSPHERE_GLSL}
void main() {
  vec4 color = texture2D( map, vUv ) * tint * vColor;
  if ( cutoff > 0.0 ) {
    if ( color.a < cutoff ) discard;
    color.a = 1.0;
  }
  #ifdef WHOLE
    color.a = 1.0;
  #endif
  if ( adds ) color.rgb *= color.a;
  else {
    vec3 up = normalize( vNormalWay ) * ( gl_FrontFacing ? 1.0 : -1.0 );
    color.rgb *= ( SUN_LIGHT * max( dot( up, SUN_DIRECTION ), 0.0 ) + mix( vec3( 0.9, 0.82, 0.68 ), SKY_LIGHT, up.y * 0.5 + 0.5 ) ) * RECIPROCAL_PI;
    color.rgb += glow;
  }
  #ifdef USE_FOG
    if ( fogDensity > 0.0 ) {
      vec3 way = vHazePosition * mat3( viewMatrix );
      float haze = hazeShare( cameraPosition, way, fogDensity );
      color.rgb = adds ? color.rgb * ( 1.0 - haze ) : mix( color.rgb, skyHaze( normalize( way ) ), haze );
    }
  #endif
  #ifdef TONE_MAPPING
    color.rgb = toneMapping( color.rgb );
  #endif
  color = linearToOutputTexel( color );
  gl_FragColor = adds ? vec4( color.rgb, 0.0 ) : vec4( color.rgb * color.a, color.a );
}
`;

const white = new THREE.DataTexture(new Uint8Array(4).fill(255), 1, 1);
white.needsUpdate = true;

/** Geometry in renderer space, which mirrors the X axis of the game. */
export function solidGeometry({ positions, normals, uvs, corners }: Solid): THREE.BufferGeometry {
  const mirror = (values: readonly number[]): Float32Array => Float32Array.from(values, (value, i) => i % 3 ? value : -value);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(mirror(positions), 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(mirror(normals), 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(Float32Array.from(uvs), 2));
  geometry.setIndex(corners.map((_, i) => corners[i % 3 ? i + (i % 3 === 1 ? 1 : -1) : i]));
  return geometry;
}

export function solidMaterial(paint: number, look: ParticleLook): THREE.ShaderMaterial {
  const adds = paint === PAINT.add, whole = look.whole === true && !adds, cutout = whole || (look.cutoff > 0 && !adds);
  const tint = adds ? look.tint.map((value, i) => value * look.color[i] * (i < 3 ? look.strength : 1)) : look.color;
  return new THREE.ShaderMaterial({
    name: 'effect solid', vertexShader: VERTEX, fragmentShader: SOLID_FRAGMENT, ...whole && { defines: { WHOLE: '' } }, fog: true, side: THREE.DoubleSide,
    transparent: !cutout, depthWrite: cutout, blending: cutout ? THREE.NoBlending : THREE.CustomBlending, ...blendOf(paint),
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      map: { value: white }, tint: { value: new THREE.Vector4().fromArray(tint) }, glow: { value: new THREE.Vector3().fromArray(adds ? [0, 0, 0] : look.glow) }, cutoff: { value: cutout && !whole ? look.cutoff : 0 }, adds: { value: adds },
    },
  });
}

/** Most copies of one mesh. */
const MAX_COPIES = 256;

/** Numbers of a copy: its matrix, its colour, and the part of the picture. */
const NUMBERS = 24;
const PARTS = ['across', 'upward', 'along', 'place', 'tone', 'frame'];

interface Copies { readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>; readonly buffer: THREE.InstancedInterleavedBuffer; used: number }

/** A mesh that is drawn many times, with all numbers of a copy in one buffer. */
function copiesOf({ index, attributes }: THREE.BufferGeometry, material: THREE.ShaderMaterial, most: number): Copies {
  const geometry = new THREE.InstancedBufferGeometry(), buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(most * NUMBERS), NUMBERS);
  buffer.setUsage(THREE.DynamicDrawUsage);
  geometry.setIndex(index);
  for (const name of ['position', 'normal', 'uv']) geometry.setAttribute(name, attributes[name]);
  PARTS.forEach((name, i) => { geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(buffer, 4, i * 4)); });
  geometry.instanceCount = 0;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = EFFECT_ORDER;
  return { mesh, buffer, used: 0 };
}

/** Draws the particles that are meshes: one draw for each mesh and material. */
export class SolidDraw {
  readonly root = new THREE.Group();
  private readonly copies = new Map<SolidAsset, Copies>();

  /** Forget the copies of the last picture. */
  begin(): void { for (const copies of this.copies.values()) copies.used = 0; }

  /** Add a copy with a colour and the part of the picture that it shows. */
  add(asset: SolidAsset, matrix: THREE.Matrix4, color: Float32Array, frame: ArrayLike<number>): void {
    let copies = this.copies.get(asset);
    if (!copies) {
      this.copies.set(asset, copies = copiesOf(asset.geometry, asset.material, MAX_COPIES));
      this.root.add(copies.mesh);
    }
    if (copies.used >= MAX_COPIES) return;
    const array = copies.buffer.array as Float32Array, to = copies.used++ * NUMBERS;
    array.set(matrix.elements, to);
    for (let i = 0; i < 4; i++) {
      array[to + 16 + i] = color[i];
      array[to + 20 + i] = frame[i];
    }
  }

  /** Hand the copies to the graphics card. */
  end(): void {
    for (const { mesh, buffer, used } of this.copies.values()) {
      mesh.geometry.instanceCount = used;
      mesh.visible = used > 0;
      if (!used) continue;
      buffer.clearUpdateRanges();
      buffer.addUpdateRange(0, used * NUMBERS);
      buffer.needsUpdate = true;
    }
  }

  /** A copy to make the shader with. Every material here shares it. */
  sample(): THREE.Mesh {
    const look: ParticleLook = { name: '', shader: '', color: [1, 1, 1, 1], tint: [1, 1, 1, 1], glow: [0, 0, 0], strength: 1, glowScale: 1, highlight: 1, soft: 0, cutoff: 0.5 };
    return copiesOf(new THREE.PlaneGeometry(), solidMaterial(PAINT.lit, look), 1).mesh;
  }

  dispose(): void {
    for (const { mesh } of this.copies.values()) mesh.geometry.dispose();
    this.root.clear();
  }
}

/** Effects are drawn after the water and the glass, and before the labels. */
export const EFFECT_ORDER = 8;
