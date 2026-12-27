import * as THREE from 'three';
import { sampled, thinOut } from '../materialAlpha.ts';
import type { CullView } from '../cullView.ts';
import { LevelRange } from '../detailLevels.ts';
import type { ShellModel } from '../localModels.ts';

/** Width of the band in which a shell fades into the real models, in metres. */
const FADE = 24;
/** How far a shell moves away from the camera where the real models begin, so that
 * they cover it. */
const RECESS = 1.2;

const VERTEX = /* glsl */`
#include <project_vertex>
{
  // Farther away on the same view ray: the picture stays, only the depth grows.
  float away = length( mvPosition.xyz );
  float recess = shellRecess * ( 1.0 - smoothstep( shellReach, shellReach + 160.0, away ) );
  gl_Position = projectionMatrix * vec4( mvPosition.xyz * ( 1.0 + recess / max( away, 1.0 ) ), 1.0 );
}
`;

const FRAGMENT = /* glsl */`
{
  float grain = fract( 52.9829189 * fract( dot( floor( gl_FragCoord.xy ), vec2( 0.06711056, 0.00583715 ) ) ) );
  if ( length( vViewPosition ) < shellReach + ( grain - 1.0 ) * ${FADE.toFixed(1)} ) discard;
}
#include <clipping_planes_fragment>
`;

/** The material of a shell. Its vertex colours hold the square root of linear light. */
function shellMaterial(reach: THREE.IUniform<number>): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ name: 'shell', vertexColors: true, roughness: 0.9 });
  // Grids and leaves are flat faces here, which cover only a share of the samples.
  material.alphaToCoverage = true;
  material.onBeforeCompile = shader => {
    shader.uniforms.shellReach = reach;
    shader.uniforms.sampled = sampled;
    shader.uniforms.shellRecess = { value: RECESS };
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'uniform float shellReach;\nuniform float shellRecess;\nvoid main() {')
      .replace('#include <project_vertex>', VERTEX);
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', 'uniform float shellReach;\nuniform float sampled;\nvoid main() {')
      .replace('#include <clipping_planes_fragment>', FRAGMENT)
      .replace('#include <color_fragment>', 'diffuseColor = vec4( diffuseColor.rgb * vColor.rgb * vColor.rgb, vColor.a );')
      .replace('#include <opaque_fragment>', `float cover = diffuseColor.a;\n${thinOut('cover')}#include <opaque_fragment>\ngl_FragColor.a = cover;`);
  };
  material.customProgramCacheKey = () => 'shell';
  return material;
}

/** A model to prepare the shader of the shells with. */
export function shellSample(model: ShellModel): THREE.Group {
  const mesh = new THREE.Mesh(model.geometries[0], shellMaterial({ value: 0 }));
  mesh.userData.single = true;
  return new THREE.Group().add(mesh);
}

/** The coarse stand-in of one monument. It shows what lies beyond its reach; the
 * real models show the rest. */
export class Shell {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  private readonly parent: THREE.Group;
  private readonly reach: THREE.IUniform<number> = { value: 0 };
  private readonly range = new LevelRange();
  private readonly center = new THREE.Vector3();
  private readonly radius: number;
  private readonly scale: number;
  private model: ShellModel;
  private level = 0;

  constructor(parent: THREE.Group, model: ShellModel, matrix: THREE.Matrix4, center: THREE.Vector3, radius: number) {
    this.parent = parent;
    this.model = model;
    this.mesh = new THREE.Mesh(model.geometries[0], shellMaterial(this.reach));
    this.mesh.matrixAutoUpdate = false;
    this.mesh.onAfterRender = () => { this.mesh.frustumCulled = true; };
    this.send();
    this.mesh.receiveShadow = true;
    this.mesh.matrix.copy(matrix);
    this.mesh.updateMatrixWorld(true);
    this.center.copy(center);
    this.radius = radius;
    this.scale = matrix.getMaxScaleOnAxis();
    parent.add(this.mesh);
  }

  /** Draw the shape once even when it is outside the view. Its many points then go to the
   * graphics card now, and not together with those of other shells when the camera turns. */
  private send(): void { this.mesh.frustumCulled = false; }

  /** Take a model with other detail levels. */
  replace(model: ShellModel): void {
    for (const geometry of this.model.geometries) geometry.dispose();
    this.model = model;
    this.level = 0;
    this.mesh.geometry = model.geometries[0];
    this.send();
  }

  /** Distance from the camera up to which the shell is open. */
  setReach(metres: number): void { this.reach.value = metres; }

  /** Pick the detail level that deviates less than this many pixels, and hide a shell that is open everywhere. */
  cull(view: CullView, deviation: number): void {
    const distance = Math.hypot(this.center.x - view.x, this.center.y - view.y, this.center.z - view.z);
    this.mesh.visible = distance + this.radius > this.reach.value - FADE;
    this.range.update(this.model.levels, view.pixels, Math.max(view.detailLimit, deviation), this.radius / this.scale);
    this.level = this.range.pick(this.level, distance * distance, this.radius * this.radius);
    this.mesh.geometry = this.model.geometries[this.level];
  }

  dispose(): void {
    this.parent.remove(this.mesh);
    this.mesh.material.dispose();
    for (const geometry of this.model.geometries) geometry.dispose();
  }
}
