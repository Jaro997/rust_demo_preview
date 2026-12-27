import * as THREE from 'three';
import { BLACK, FLAT, paintOf, WHITE } from '../localMaterial.ts';
import type { Placement, Shape, Tile } from './pieces.ts';
import { RIM } from './pieces.ts';

// The materials of a player as tiles of one picture, so that one draw shows all of them.

/** Alpha that is solid. Cutouts get thinner with distance, so this is low. */
export const CUTOFF = 0.35;

/** All four zero: a new vector would have a one at the end. */
const NONE = new THREE.Vector4(0, 0, 0, 0);
const STILL = new THREE.Matrix4();

const VERTEX = /* glsl */`
uniform vec4 mapUv, crop;
uniform float rim;
attribute vec4 capUv;
varying vec2 vAt, vPlain;
varying vec4 vCap;
void main() {
  #ifdef SHAPE
    vec2 at = ( uv - crop.xy ) / crop.z;
    vCap = capUv;
    vPlain = uv;
    gl_Position = vec4( ( rim + at * ( 1.0 - 2.0 * rim ) ) * 2.0 - 1.0, 0.0, 1.0 );
  #else
    vCap = vec4( 0.0 );
    // The rim shows what lies next to the crop.
    vPlain = ( uv - rim ) / ( 1.0 - 2.0 * rim ) * crop.z + crop.xy;
    gl_Position = vec4( position.xy, 0.0, 1.0 );
  #endif
  vAt = vPlain * mapUv.xy + mapUv.zw;
}
`;
const FRAGMENT = /* glsl */`
uniform sampler2D map, capMap0, capMap1;
uniform mat4 mapMatrix;
uniform vec4 mapConstant, tint, skinTint, capColor0, capColor1;
uniform float cutoff, skinRough;
uniform sampler2D occlusionMap, surfaceMap, reliefMap;
uniform vec4 occlusionChannel, surfaceConstant;
uniform mat4 surfaceMatrix;
uniform vec3 surfaceBlend;
uniform vec2 relief;
layout( location = 0 ) out vec4 outColor;
layout( location = 1 ) out vec4 outSurface;
layout( location = 2 ) out vec4 outOcclusion;
varying vec2 vAt, vPlain;
varying vec4 vCap;
float brightness( const in vec3 color ) { return sqrt( dot( color * color, vec3( 0.299, 0.587, 0.114 ) ) ); }
/** Some materials give the colour of their shine, which takes light from their own colour.
 * The metal and the colour that look the same. */
vec4 asMetal( const in vec3 color, const in vec3 shine ) {
  float left = 1.0 - max( shine.r, max( shine.g, shine.b ) ), bright = brightness( shine ), metal = 0.0;
  if ( bright > 0.04 ) {
    float b = brightness( color ) * left / 0.96 + bright - 0.08;
    metal = clamp( ( sqrt( max( b * b - 0.16 * ( 0.04 - bright ), 0.0 ) ) - b ) / 0.08, 0.0, 1.0 );
  }
  vec3 own = color * left / 0.96 / max( 1.0 - metal, 1e-3 ), shown = ( shine - 0.04 * ( 1.0 - metal ) ) / max( metal, 1e-3 );
  return vec4( clamp( mix( own, shown, metal * metal ), 0.0, 1.0 ), metal );
}
void main() {
  // Slope of the normal map, roughness, and metal. Skin has no metal, but the number that
  // stands for it.
  vec2 slope = clamp( ( texture2D( reliefMap, vAt ).rg * 2.0 - 1.0 ) * relief, -1.0, 1.0 ) * 0.5 + 0.5;
  if ( skinTint.a > 0.0 ) {
    vec4 base = texture2D( map, vPlain );
    vec3 color = clamp( mix( vec3( 1.0 ), skinTint.rgb, base.a ) * base.rgb * skinTint.a, 0.0, 1.0 );
    #ifdef SHAPE
      color = mix( color, capColor0.rgb, clamp( texture2D( capMap0, vCap.xy ).r * capColor0.a, 0.0, 1.0 ) );
      color = mix( color, capColor1.rgb, clamp( texture2D( capMap1, vCap.zw ).r * capColor1.a, 0.0, 1.0 ) );
    #endif
    outColor = vec4( color, 1.0 );
    outSurface = vec4( slope, clamp( ( 1.0 - texture2D( surfaceMap, vPlain ).a ) * skinRough, 0.045, 1.0 ), 0.0 );
    outOcclusion = vec4( 1.0 );
    return;
  }
  vec4 color = tint * ( mapMatrix * texture2D( map, vAt ) + mapConstant );
  color.a = cutoff > 0.0 ? clamp( color.a * 0.5 / cutoff, 0.0, 1.0 ) : 1.0;
  vec4 surface = surfaceMatrix * texture2D( surfaceMap, vAt ) + surfaceConstant;
  vec4 body = surfaceBlend.z > 0.5 ? asMetal( color.rgb, clamp( surface.rgb, 0.0, 1.0 ) ) : vec4( color.rgb, surface.r );
  outColor = vec4( min( body.rgb, 1.0 ), color.a );
  outSurface = vec4( slope, 1.0 - surface.a * surfaceBlend.y, body.a );
  outOcclusion = vec4( mix( 1.0, dot( texture2D( occlusionMap, vAt ), occlusionChannel ), surfaceBlend.x ) );
}
`;

/** Textures that a picture shows. Those that only refine it may come after it was painted. */
const WATCHED = ['skinMap', 'skinSurface', 'capMap0', 'capMap1', 'occlusionMap', 'surfaceMap', 'reliefMap'];

/** Tells whether other textures have come to these shapes since this call. */
export function watchTextures(shapes: readonly Shape[]): () => boolean {
  const seen = shapes.flatMap(({ material }) => {
    const own = paintOf(material);
    return own ? WATCHED.flatMap(name => name in own ? [{ uniform: own[name], texture: own[name].value as unknown }] : []) : [];
  });
  return () => seen.some(({ uniform, texture }) => uniform.value !== texture);
}

export const isSkin = (material: THREE.Material): boolean => paintOf(material)?.skinMap !== undefined;

/** Paints the pictures. All players share one. */
export class Painter {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera();
  private readonly uniforms: Record<string, THREE.IUniform> = {
    map: { value: WHITE }, capMap0: { value: BLACK }, capMap1: { value: BLACK },
    mapMatrix: { value: STILL }, mapConstant: { value: NONE },
    mapUv: { value: new THREE.Vector4(1, 1, 0, 0) }, crop: { value: new THREE.Vector4(0, 0, 1, 0) }, rim: { value: RIM },
    tint: { value: new THREE.Vector4(1, 1, 1, 1) }, skinTint: { value: NONE }, skinRough: { value: 1 },
    capColor0: { value: NONE }, capColor1: { value: NONE }, cutoff: { value: 0 },
    occlusionMap: { value: WHITE }, occlusionChannel: { value: NONE }, surfaceMap: { value: BLACK }, surfaceMatrix: { value: STILL }, surfaceConstant: { value: NONE },
    reliefMap: { value: FLAT }, relief: { value: new THREE.Vector2(1, 1) },
    /** Strength of the occlusion, smoothness, and one when the colour of the shine replaces the metal. */
    surfaceBlend: { value: new THREE.Vector3() },
  };
  private readonly plain = this.brush({});
  private readonly shaped = this.brush({ SHAPE: '' });
  private readonly quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.plain);

  /** The shaders are there. */
  ready = false;

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer;
    this.quad.frustumCulled = false;
    this.warm();
  }

  /** Have the shaders made in the background. */
  warm(): void {
    const { renderer } = this, before = renderer.getRenderTarget(), target = this.picture(1), scene = new THREE.Scene();
    this.ready = false;
    scene.add(this.quad, new THREE.Mesh(this.quad.geometry, this.shaped));
    renderer.setRenderTarget(target);
    const work = renderer.compileAsync(scene, this.camera);
    renderer.setRenderTarget(before);
    const end = (): void => { this.ready = true; target.dispose(); };
    void work.then(end, end);
  }

  /** An empty picture: colours in the first texture; slope, roughness, and metal in the
   * second; and occlusion in the third, as some clothes have their whole pattern in it. */
  picture(side: number): THREE.WebGLRenderTarget {
    const target = new THREE.WebGLRenderTarget(side, side, { count: 3, depthBuffer: false, generateMipmaps: false, minFilter: THREE.LinearMipmapLinearFilter, anisotropy: 4 });
    target.textures[0].colorSpace = THREE.SRGBColorSpace;
    target.textures[2].format = THREE.RedFormat;
    return target;
  }

  private brush(defines: Record<string, string>): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({ name: 'player picture', glslVersion: THREE.GLSL3, vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms: this.uniforms, defines, depthTest: false, depthWrite: false, blending: THREE.NoBlending, side: THREE.DoubleSide, toneMapped: false });
  }

  /** Paint one tile of a player whose own picture lies at `place` in this one. The last
   * tile brings the smaller copies up to date. */
  paint(target: THREE.WebGLRenderTarget, place: Tile, { shape: { geometry, material }, piece: { crop }, tile }: Placement, last: boolean): void {
    const { renderer, uniforms } = this, { width } = target;
    target.viewport.set((place.x + tile.x * place.size) * width, (place.y + tile.y * place.size) * width, tile.size * place.size * width, tile.size * place.size * width);
    const own = paintOf(material) ?? {}, skin = isSkin(material);
    const { map, color, opacity, alphaTest, transparent, normalScale } = material as THREE.MeshStandardMaterial;
    uniforms.crop.value.set(crop.left, crop.top, crop.span, 0);
    uniforms.map.value = skin ? own.skinMap.value : map ?? WHITE;
    uniforms.skinTint.value = skin ? own.skinTint.value : NONE;
    if (map && !skin) uniforms.mapUv.value.set(map.repeat.x, map.repeat.y, map.offset.x, map.offset.y); else uniforms.mapUv.value.set(1, 1, 0, 0);
    uniforms.mapMatrix.value = own.mapMatrix?.value ?? STILL;
    uniforms.mapConstant.value = own.mapConstant?.value ?? NONE;
    uniforms.reliefMap.value = own.reliefMap?.value ?? FLAT;
    uniforms.relief.value.copy(normalScale);
    if (skin) {
      uniforms.surfaceMap.value = own.skinSurface.value;
      uniforms.skinRough.value = own.skinSpecular.value.z;
    } else if (own.surfaceMap) {
      for (const name of ['occlusionMap', 'occlusionChannel', 'surfaceMap', 'surfaceMatrix', 'surfaceConstant']) uniforms[name].value = own[name].value;
      uniforms.surfaceBlend.value.set(own.occlusionStrength.value, own.surfaceSmoothness.value, own.specularWorkflow.value);
    } else {
      uniforms.occlusionMap.value = WHITE;
      uniforms.surfaceMap.value = BLACK;
      uniforms.surfaceConstant.value = NONE;
      uniforms.surfaceBlend.value.set(0, 0, 0);
    }
    uniforms.tint.value.set(color.r, color.g, color.b, opacity);
    uniforms.cutoff.value = transparent ? 0 : alphaTest;
    const before = renderer.getRenderTarget(), { autoClear } = renderer;
    renderer.autoClear = false;
    const capped = skin && (own.capColor0.value.w > 0 || own.capColor1.value.w > 0);
    this.pass(target, this.quad, last && !capped);
    if (capped) {
      for (const name of ['capMap0', 'capMap1', 'capColor0', 'capColor1']) uniforms[name].value = own[name].value;
      const mesh = new THREE.Mesh(geometry, this.shaped);
      mesh.frustumCulled = false;
      this.pass(target, mesh, last);
    }
    this.scene.children = [];
    renderer.setRenderTarget(before);
    renderer.autoClear = autoClear;
  }

  private pass(target: THREE.WebGLRenderTarget, mesh: THREE.Mesh, last: boolean): void {
    for (const texture of target.textures) texture.generateMipmaps = last;
    this.scene.children = [mesh];
    this.plain.uniformsNeedUpdate = this.shaped.uniformsNeedUpdate = true;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.plain.dispose();
    this.shaped.dispose();
    this.quad.geometry.dispose();
  }
}
