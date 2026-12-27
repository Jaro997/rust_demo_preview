import * as THREE from 'three';
import type { BiomeBlend } from './biomes.ts';
import { GRADE_GLSL } from './grade.ts';

// Sun, sky, haze, and tone of the world. The time of day never changes, so everything
// is a constant in the shaders. Haze and tone replace the renderer's own shader
// chunks: every material gets them without a hook of its own.

/** Direction towards the sun, in renderer space. */
export const SUN_DIRECTION: Readonly<THREE.Vector3> = new THREE.Vector3(0.55, 0.67, 0.5).normalize();
/** Linear colours and strengths of the light. The sun has the colour that the light
 * gradient of the game's sky gives it by day (Sky Dome.prefab, Day.LightColor). */
export const SUN_COLOR = new THREE.Color(1, 0.923, 0.862);
export const SUN_INTENSITY = 5.6;
/** `skyHaze` with a third of it behind clouds, seen from the ground. */
export const SKY_LIGHT = new THREE.Color(0.69, 0.79, 1);
export const GROUND_LIGHT = new THREE.Color(0.36, 0.33, 0.27);
export const SKY_LIGHT_INTENSITY = 2.5;
/** Haze of a clear day per metre. Zero switches the haze off. */
export const HAZE_DENSITY = 0.00016;
/** What the eye of the game adds before its grade. The game adapts between limits, the
 * viewer does not: one value, set by eye, that suits the light above. */
export const EXPOSURE = 1;

const glslVec3 = ({ x, y, z }: { x: number; y: number; z: number }): string => `vec3( ${x.toFixed(5)}, ${y.toFixed(5)}, ${z.toFixed(5)} )`;
const glslColor = ({ r, g, b }: THREE.Color): string => glslVec3({ x: r, y: g, z: b });

/** `skyHaze( direction )` is the sky without clouds. The haze has the same colour in
 * the same direction, so far land melts into the sky behind it.
 *
 * It is a fit to the sky of the game for this height of the sun: the scattering of air,
 * ozone, and dust in its sky shaders with the settings of Weather/Clear.asset, where
 * the dust shines around the sun as `glow` says. Its strength is set by eye. */
export const ATMOSPHERE_GLSL = /* glsl */`
#ifndef ATMOSPHERE
#define ATMOSPHERE
const vec3 SUN_DIRECTION = ${glslVec3(SUN_DIRECTION)};
const vec3 SUN_LIGHT = ${glslColor(SUN_COLOR.clone().multiplyScalar(SUN_INTENSITY))};
const vec3 SKY_LIGHT = ${glslColor(SKY_LIGHT.clone().multiplyScalar(SKY_LIGHT_INTENSITY))};
vec3 skyHaze( vec3 direction ) {
  float up = max( direction.y, 0.0 );
  float glow = inversesqrt( 1.6561 - 1.62 * dot( direction, SUN_DIRECTION ) );
  return vec3( 0.0602, 0.1346, 0.3787 ) + vec3( 0.4056, 0.6195, 0.7114 ) * exp( - 2.5 * up )
    + glow * glow * glow * ( 0.0073 + vec3( 0.3284, 0.2991, 0.221 ) * exp( - 7.0 * up ) );
}
/** Share of the haze on a way through the air, which gets thinner with the height. */
float hazeShare( vec3 from, vec3 way, float density ) {
  float thick = length( way ) * density * exp( - max( from.y + way.y * 0.5, 0.0 ) / 750.0 );
  return 1.0 - exp( - thick * thick - 0.06 * thick );
}
#endif
`;

const FOG_PARS_VERTEX = /* glsl */`
#ifdef USE_FOG
  varying vec3 vHazePosition;
#endif
`;
const FOG_VERTEX = /* glsl */`
#ifdef USE_FOG
  vHazePosition = mvPosition.xyz;
#endif
`;
const FOG_PARS_FRAGMENT = /* glsl */`
#ifdef USE_FOG
  uniform float fogDensity;
  varying vec3 vHazePosition;
  ${ATMOSPHERE_GLSL}
#endif
`;
/** Metres without haze, and what the haze would be there. It is a thousandth, and most
 * of a usual picture is nearer. */
const CLEAR_WAY = 100;
const CLEAR_SHARE = 1 - Math.exp(-((CLEAR_WAY * HAZE_DENSITY) ** 2) - 0.06 * CLEAR_WAY * HAZE_DENSITY);

/** The haze is light, so it comes before the tone. */
const TONEMAPPING_FRAGMENT = /* glsl */`
#ifdef USE_FOG
  if ( fogDensity > 0.0 && dot( vHazePosition, vHazePosition ) > ${(CLEAR_WAY ** 2).toFixed(1)} ) {
    vec3 hazeWay = vHazePosition * mat3( viewMatrix );
    #ifndef HAZE_LIMIT
      #define HAZE_LIMIT 1.0
    #endif
    gl_FragColor.rgb = mix( gl_FragColor.rgb, skyHaze( normalize( hazeWay ) ), HAZE_LIMIT * max( hazeShare( cameraPosition, hazeWay, fogDensity ) - ${CLEAR_SHARE.toFixed(6)}, 0.0 ) );
  }
#endif
#if defined( TONE_MAPPING )
  gl_FragColor.rgb = toneMapping( gl_FragColor.rgb );
#endif
`;
/** The haze has no colour of its own, so its uniform carries the blend of the biomes: it
 * reaches every material without a hook. */
const TONE = /* glsl */`
uniform vec3 fogColor;
${GRADE_GLSL}
vec3 CustomToneMapping( vec3 color ) {
  return biomeGrade( color * toneMappingExposure, fogColor );
}
`;

const chunks = THREE.ShaderChunk as unknown as Record<string, string>;
chunks.fog_pars_vertex = FOG_PARS_VERTEX;
chunks.fog_vertex = FOG_VERTEX;
chunks.fog_pars_fragment = FOG_PARS_FRAGMENT;
chunks.fog_fragment = '';
chunks.tonemapping_fragment = TONEMAPPING_FRAGMENT;
chunks.tonemapping_pars_fragment = chunks.tonemapping_pars_fragment!.replace(/vec3 CustomToneMapping\([^}]*\}/, TONE);

/** The biomes whose colour grade the picture has. */
export class BiomeGrade {
  /** `fogColor` for shaders without haze. */
  readonly uniform: THREE.IUniform<THREE.Color> = { value: new THREE.Color(0, 0, 0) };
  private readonly fog: THREE.FogExp2;

  constructor(fog: THREE.FogExp2) { this.fog = fog; }

  show([first, second, share]: BiomeBlend): void {
    this.uniform.value.setRGB(first, second, share, THREE.LinearSRGBColorSpace);
    // The renderer turns the colour of the haze to sRGB for the picture.
    this.fog.color.setRGB(first, second, share, THREE.SRGBColorSpace);
  }
}

/** Give a renderer and a scene the light, the haze, and the tone. */
export function installAtmosphere(renderer: THREE.WebGLRenderer, scene: THREE.Scene): { sun: THREE.DirectionalLight; fog: THREE.FogExp2; grade: BiomeGrade } {
  renderer.toneMapping = THREE.CustomToneMapping;
  renderer.toneMappingExposure = EXPOSURE;
  const sun = new THREE.DirectionalLight(SUN_COLOR, SUN_INTENSITY);
  sun.position.copy(SUN_DIRECTION).multiplyScalar(2000);
  const fog = new THREE.FogExp2(0x000000, HAZE_DENSITY);
  scene.fog = fog;
  scene.add(new THREE.HemisphereLight(SKY_LIGHT, GROUND_LIGHT, SKY_LIGHT_INTENSITY), sun);
  return { sun, fog, grade: new BiomeGrade(fog) };
}
