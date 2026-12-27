import * as THREE from 'three';
import type { TextureUse } from '../localFiles.ts';
import { BLACK, FLAT, LIGHTS_MAPS, NORMAL_MAP, placed, setPaint, WHITE, type LocalMaterial } from '../localMaterial.ts';
import type { SkinLook } from './rig.ts';

// The game's skin shader. Light goes a little way through skin: it wraps around a body,
// and the edge of a shadow is soft and red.

const VERTEX_PARS = /* glsl */`
varying vec2 vSkinUv;
varying vec4 vCapUv;
attribute vec4 capUv;
void main() {
  vSkinUv = uv;
  vCapUv = capUv;
`;

const FRAGMENT_PARS = /* glsl */`
varying vec2 vSkinUv;
varying vec4 vCapUv;
uniform sampler2D skinMap, reliefMap, skinSurface, skinDetail, capMap0, capMap1;
uniform vec4 skinTint, capColor0, capColor1;
uniform vec3 skinSpecular;
uniform vec2 skinGrain;
uniform vec3 skinSoft;
void main() {
`;

const MAP = /* glsl */`
{
  vec4 base = texture2D( skinMap, vSkinUv );
  vec3 color = clamp( mix( vec3( 1.0 ), skinTint.rgb, base.a ) * base.rgb * skinTint.a, 0.0, 1.0 );
  color = mix( color, capColor0.rgb, clamp( texture2D( capMap0, vCapUv.xy ).r * capColor0.a, 0.0, 1.0 ) );
  color = mix( color, capColor1.rgb, clamp( texture2D( capMap1, vCapUv.zw ).r * capColor1.a, 0.0, 1.0 ) );
  diffuseColor.rgb = color;
}
vec4 skinGloss = texture2D( skinSurface, vSkinUv );
`;

const DETAIL = /* glsl */`
{
  vec2 slope = ( texture2D( skinDetail, vSkinUv * skinGrain.x ).rg * 2.0 - 1.0 ) * skinGrain.y;
  mat3 grainFrame = getTangentFrame( - vViewPosition, normal, vSkinUv );
  normal = normalize( normal + grainFrame[ 0 ] * slope.x + grainFrame[ 1 ] * slope.y );
}
`;

const PHYSICAL = /* glsl */`
#include <lights_physical_fragment>
{
  float strength = clamp( mix( skinSpecular.x, skinSpecular.y, max( skinGloss.r, max( skinGloss.g, skinGloss.b ) ) ), 0.0, 1.0 );
  material.specularColor = material.specularColorBlended = vec3( 0.08 * strength );
  material.diffuseContribution = diffuseColor.rgb;
}
`;

/** The light loop leaves the sun with its shadow in `directLight`. */
const SOFT = /* glsl */`
#include <lights_fragment_begin>
#if NUM_DIR_LIGHTS > 0
{
  float facing = dot( geometryNormal, directLight.direction );
  vec3 wrapped = saturate( ( facing + skinSoft ) / ( 1.0 + skinSoft ) );
  reflectedLight.directDiffuse += directLight.color * max( wrapped * wrapped - saturate( facing ), vec3( 0.0 ) ) * BRDF_Lambert( diffuseColor.rgb );
}
#endif
`;

/** How far each colour of the light goes around an edge. */
const SOFT_LIGHT = [0.55, 0.34, 0.26] as const;

/** Build the material of a face, a body, or eyes. The geometry has the coordinates of
 * painted hair in `capUv`. */
export function skinMaterial(look: SkinLook, soft = true): LocalMaterial {
  const material = new THREE.MeshStandardMaterial({ name: look.name });
  // The renderer picks its shader for normal maps by this one.
  material.normalMap = placed(FLAT, [1, 1, 0, 0]);
  const setters = new Map<TextureUse, (texture: THREE.Texture) => void>();
  const texture = (use: TextureUse | null, placeholder: THREE.Texture): THREE.IUniform => {
    const uniform: THREE.IUniform = { value: placeholder };
    if (use) setters.set(use, loaded => { uniform.value = loaded; });
    return uniform;
  };
  const [head, face] = look.caps;
  const uniforms: Record<string, THREE.IUniform> = {
    skinMap: texture(look.map, WHITE),
    reliefMap: texture(look.normalMap, FLAT),
    skinSurface: texture(look.surfaceMap, BLACK),
    skinDetail: texture(look.detailMap, FLAT),
    capMap0: texture(head?.map ?? null, BLACK),
    capMap1: texture(face?.map ?? null, BLACK),
    skinTint: { value: new THREE.Vector4(...look.tint, look.brightness) },
    capColor0: { value: new THREE.Vector4(...head?.color ?? [0, 0, 0, 0]) },
    capColor1: { value: new THREE.Vector4(...face?.color ?? [0, 0, 0, 0]) },
    skinSpecular: { value: new THREE.Vector3(...look.specular, look.roughness) },
    skinGrain: { value: new THREE.Vector2(look.detailScale, look.detailMap ? look.detailAmount : 0) },
    skinSoft: { value: new THREE.Vector3(...soft ? SOFT_LIGHT : [0, 0, 0]) },
  };
  setPaint(material, uniforms);
  material.defines = { ...material.defines, LOOK_SKIN: '' };
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader.replace('void main() {', VERTEX_PARS);
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', FRAGMENT_PARS)
      .replace('#include <map_fragment>', MAP)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp( ( 1.0 - skinGloss.a ) * skinSpecular.z, 0.045, 1.0 );')
      .replace('#include <normal_fragment_maps>', `${NORMAL_MAP}\n${DETAIL}`)
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = 0.0;')
      .replace('#include <lights_physical_fragment>', PHYSICAL)
      .replace('#include <lights_fragment_begin>', SOFT)
      .replace('#include <lights_fragment_maps>', LIGHTS_MAPS);
  };
  material.customProgramCacheKey = () => 'skin';
  const present = (uses: readonly (TextureUse | null | undefined)[]): TextureUse[] => uses.filter(use => use !== null && use !== undefined);
  return {
    material,
    base: present([look.map, head?.map, face?.map]),
    details: present([look.normalMap, look.surfaceMap, look.detailMap]),
    set: (use, loaded) => { setters.get(use)?.(loaded); },
  };
}
