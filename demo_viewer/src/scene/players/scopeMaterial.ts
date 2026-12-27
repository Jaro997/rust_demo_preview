import * as THREE from 'three';
import type { TextureUse } from '../localFiles.ts';
import type { LocalMaterial } from '../localMaterial.ts';

const VERTEX = /* glsl */`
uniform float aspect;
varying vec2 vPlace;
void main() {
  vPlace = 0.5 + 0.5 * position.xy * vec2( aspect, 1.0 );
  gl_Position = vec4( position.xy, 0.0, 1.0 );
}`;
// The picture is a square as high as the screen. Beside it the tube is black.
const FRAGMENT = /* glsl */`
uniform sampler2D picture;
varying vec2 vPlace;
void main() {
  vec2 inside = step( 0.0, vPlace ) * step( vPlace, vec2( 1.0 ) );
  gl_FragColor = mix( vec4( 0.0, 0.0, 0.0, 1.0 ), texture2D( picture, vPlace ), inside.x * inside.y );
  #include <colorspace_fragment>
}`;

/** The picture of a sight in front of everything, for a triangle that covers the screen. */
export function scopeMaterial(use: TextureUse): LocalMaterial {
  const uniforms = { picture: { value: null as THREE.Texture | null }, aspect: { value: 1 } };
  const material = new THREE.ShaderMaterial({
    name: 'scope', vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms,
    depthTest: false, depthWrite: false, toneMapped: false, transparent: true,
  });
  return { material, base: [use], details: [], set(_, texture) { uniforms.picture.value = texture; } };
}
