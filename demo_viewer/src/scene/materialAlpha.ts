import * as THREE from 'three';
import { MATERIAL_ALPHA, MODEL_ALPHA } from './materialAlphaData.ts';

/** How a material treats the alpha channel of its texture. */
export interface AlphaRule {
  /** `mask` cuts holes, `blend` mixes with the background, and `hidden` marks a
   * layer that has no surface colour of its own. Absent means opaque. */
  readonly mode?: 'mask' | 'blend' | 'hidden';
  /** Mask: lowest alpha that is solid. */
  readonly cutoff?: number;
  /** Mask: solid area per unit of mean alpha, for textures with soft alpha. */
  readonly coverage?: number;
  /** Mask: the same for the mips with 256, 128, 64, and 32 texels, for textures that
   * get more solid with every mip. */
  readonly solid?: readonly number[];
  /** Mask: hair. Its thin strands must neither turn into dots nor vanish. */
  readonly strands?: boolean;
  /** Blend: opacity on top of the texture alpha. */
  readonly opacity?: number;
  /** A thin layer that lies on another surface. */
  readonly decal?: boolean;
  readonly doubleSided?: boolean;
}

/** Exporters append this to the game's material name. */
const EXPORT_SUFFIX = '_export';
/** Decals draw before other blended surfaces, such as the glass in front of them. */
const DECAL_ORDER = -1;
/** Leaves behind each other cover the same samples of a pixel, so together they hide
 * less than they should. Measured on bushes and pines from 25 to 800 pixels: with this
 * they cover the same share at every size, up to 6 %. One for each step of `solid`. */
const DEEPER = [1.12, 1.19, 1.26, 1.33] as const;

/** The alpha rule for a material of one model, or undefined for a plain opaque one. */
export function alphaRule(material: string, modelUrl: string): AlphaRule | undefined {
  const name = material.endsWith(EXPORT_SUFFIX) ? material.slice(0, -EXPORT_SUFFIX.length) : material;
  for (const [model, rules] of Object.entries(MODEL_ALPHA)) {
    if (modelUrl.endsWith(model) && Object.hasOwn(rules, name)) return rules[name];
  }
  return Object.hasOwn(MATERIAL_ALPHA, name) ? MATERIAL_ALPHA[name] : undefined;
}

/** One while each pixel has several samples, which can show a part of a surface. */
export const sampled: THREE.IUniform<number> = { value: 1 };

/** GLSL: without samples, leave out whole pixels in the same share. Expects the uniform
 * `sampled`. Most of the pixels at an edge are still decided by their own share. */
export const thinOut = (share: string): string => /* glsl */`
  if ( sampled < 0.5 ) {
    float grain = fract( 52.9829189 * fract( dot( floor( gl_FragCoord.xy ), vec2( 0.06711056, 0.00583715 ) ) ) );
    if ( ${share} < 0.2 + 0.6 * grain ) discard;
    ${share} = 1.0;
  }
`;

// A cutout drawn with alpha to coverage. Near the camera the edge at the cutoff is
// one pixel wide. Far away a texel covers less than a pixel and the filtered alpha
// is the solid share of that pixel, so a fence thins out instead of vanishing.
const MASK_FRAGMENT = /* glsl */`
#if defined( USE_ALPHATEST ) && defined( ALPHA_TO_COVERAGE )
  float maskEdge = clamp( ( diffuseColor.a - alphaTest ) / max( fwidth( diffuseColor.a ), 1e-4 ) + 0.5, 0.0, 1.0 );
  #ifdef USE_MAP
    vec2 maskSize = vec2( textureSize( map, 0 ) );
    vec2 maskDx = dFdx( vMapUv ) * maskSize;
    vec2 maskDy = dFdy( vMapUv ) * maskSize;
    float maskLod = 0.5 * log2( max( max( dot( maskDx, maskDx ), dot( maskDy, maskDy ) ), 1e-8 ) );
    // Steps from the mip with 256 texels to the one that shows here.
    float maskStep = clamp( maskLod + 8.0 - log2( max( maskSize.x, maskSize.y ) ), 0.0, 3.0 );
    float solid = mix( mix( mix( alphaCoverage.x, alphaCoverage.y, min( maskStep, 1.0 ) ), alphaCoverage.z, clamp( maskStep - 1.0, 0.0, 1.0 ) ), alphaCoverage.w, max( maskStep - 2.0, 0.0 ) );
    // A negative coverage marks strands, which keep a hard edge at a lower cutoff.
    if ( alphaCoverage.x < 0.0 ) maskEdge = clamp( ( diffuseColor.a - alphaTest * mix( 1.0, 0.55, smoothstep( 0.0, 2.5, maskLod ) ) ) / max( fwidth( diffuseColor.a ), 1e-4 ) + 0.5, 0.0, 1.0 );
    else maskEdge = mix( maskEdge, min( diffuseColor.a * solid, 1.0 ), smoothstep( 0.5, 2.0, maskLod ) );
  #endif
  diffuseColor.a = maskEdge;
  if ( diffuseColor.a < 0.004 ) discard;
${thinOut('diffuseColor.a')}#else
  #include <alphatest_fragment>
#endif
`;

/** Apply a rule to a freshly loaded material that the exporter wrote as opaque. */
export function applyAlphaRule(material: THREE.Material, rule: AlphaRule): void {
  // A model that already declares its alpha mode keeps it.
  if (material.transparent || material.alphaTest > 0) return;
  material.userData.alpha = rule;
  if (rule.doubleSided) material.side = THREE.DoubleSide;
  if (rule.mode === 'hidden') {
    material.visible = false;
  } else if (rule.mode === 'mask') {
    // A cutoff of 1 still has to pass fully solid texels.
    material.alphaTest = Math.min(rule.cutoff ?? 0.5, 0.98);
    material.alphaToCoverage = true;
    const alphaCoverage = { value: new THREE.Vector4() };
    if (rule.solid && !rule.strands) alphaCoverage.value.fromArray(rule.solid.map((share, step) => share * DEEPER[step]));
    else alphaCoverage.value.setScalar(rule.strands ? -1 : rule.coverage ?? 1);
    material.onBeforeCompile = shader => {
      shader.uniforms.alphaCoverage = alphaCoverage;
      shader.uniforms.sampled = sampled;
      shader.fragmentShader = `uniform vec4 alphaCoverage;\nuniform float sampled;\n${shader.fragmentShader.replace('#include <alphatest_fragment>', MASK_FRAGMENT)}`;
    };
    material.customProgramCacheKey = () => 'mask-coverage';
  } else if (rule.mode === 'blend') {
    material.transparent = true;
    material.depthWrite = false;
    // Two-sided glass in two passes would recompile its material every frame.
    material.forceSinglePass = true;
    if (rule.opacity !== undefined) material.opacity = rule.opacity;
    if (rule.decal) {
      material.polygonOffset = true;
      material.polygonOffsetFactor = -1;
      material.polygonOffsetUnits = -1;
      material.userData.renderOrder = DECAL_ORDER;
    }
  }
}

/** Give every material of a loaded model its transparency settings. */
export function applyModelAlpha(root: THREE.Object3D, modelUrl: string): void {
  const seen = new Set<THREE.Material>();
  root.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    const materials: THREE.Material[] = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (seen.has(material)) continue;
      seen.add(material);
      const rule = alphaRule(material.name, modelUrl);
      if (rule) applyAlphaRule(material, rule);
    }
  });
}
