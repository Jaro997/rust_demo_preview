import * as THREE from 'three';
import { CLOUD_GLSL, type AirTextures } from './airTextures.ts';
import { ATMOSPHERE_GLSL, type BiomeGrade } from './atmosphere.ts';

/** `skyColor( direction )` is the sky with its clouds, which lie on a flat layer. */
export const SKY_GLSL = /* glsl */`
${ATMOSPHERE_GLSL}
${CLOUD_GLSL}
vec3 skyColor( vec3 direction, float level ) {
  vec3 color = skyHaze( direction );
  float up = max( direction.y, 0.0 );
  if ( up < 0.015 ) return color;
  vec2 place = direction.xz * ( 1100.0 / ( up + 0.06 ) );
  // Far clouds are seen from the side and need smaller pictures.
  float detail = level + 0.8 + max( 0.0, log2( 0.22 / ( up + 0.02 ) ) );
  float cover = cloudCover( place, detail );
  float behind = cloudCover( place + SUN_DIRECTION.xz * 260.0, detail + 1.0 );
  float sun = max( dot( direction, SUN_DIRECTION ), 0.0 );
  vec3 lit = vec3( 1.45, 1.43, 1.4 ) + vec3( 0.9, 0.8, 0.6 ) * pow( sun, 12.0 );
  vec3 cloud = mix( lit, vec3( 0.62, 0.7, 0.82 ), 0.75 * behind * smoothstep( 0.3, 1.0, cover ) );
  return mix( color, cloud, cover * 0.94 * smoothstep( 0.015, 0.16, up ) );
}
`;

const VERTEX = /* glsl */`
varying vec3 vDirection;
void main() {
  vec3 ray = vec3( ( position.x + projectionMatrix[ 2 ][ 0 ] ) / projectionMatrix[ 0 ][ 0 ], ( position.y + projectionMatrix[ 2 ][ 1 ] ) / projectionMatrix[ 1 ][ 1 ], -1.0 );
  vDirection = ray * mat3( viewMatrix );
  // Behind everything, in both kinds of depth buffer.
  #ifdef USE_REVERSED_DEPTH_BUFFER
    gl_Position = vec4( position.xy, 0.0, 1.0 );
  #else
    gl_Position = vec4( position.xy, 1.0, 1.0 );
  #endif
}
`;
const FRAGMENT = /* glsl */`
varying vec3 vDirection;
${SKY_GLSL}
void main() {
  vec3 direction = normalize( vDirection );
  vec3 color = skyColor( direction, 0.0 );
  // As wide as the sun of the game, 1.25 degrees (Sky Dome.prefab, Sun.MeshSize).
  float sun = max( dot( direction, SUN_DIRECTION ), 0.0 );
  color += vec3( 30.0, 27.0, 22.0 ) * smoothstep( 0.99993, 0.99995, sun ) * ( 1.0 - 0.9 * smoothstep( 0.2, 0.7, color.r ) );
  gl_FragColor = vec4( color, 1.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  // Hides the steps of the soft gradient.
  gl_FragColor.rgb += ( fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) - 0.5 ) / 255.0;
}
`;

/** The sky behind the world. It is drawn after all solid things, where none covers it. */
export class Sky {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;

  constructor(parent: THREE.Object3D, air: AirTextures, grade: BiomeGrade) {
    const triangle = new THREE.BufferGeometry();
    triangle.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const material = new THREE.ShaderMaterial({ name: 'sky', vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms: { airNoise: air.noise, fogColor: grade.uniform }, depthWrite: false });
    this.mesh = new THREE.Mesh(triangle, material);
    this.mesh.name = 'sky';
    this.mesh.renderOrder = 1000;
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = this.mesh.matrixWorldAutoUpdate = false;
    this.mesh.raycast = () => {};
    parent.add(this.mesh);
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
