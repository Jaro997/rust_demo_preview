// What moves by itself: players, vehicles, doors. For a picture between two others it is not
// enough to know the way of the camera. So these things are drawn once more, and each of
// their pixels gets the way that it has gone since the picture before.

import * as THREE from 'three';
import { isOutside, type CullView } from '../cullView.ts';
import { PooledSet, PoolStage, ROW_SLOTS, type DrawPool, type StagePart } from '../drawPool.ts';
import { CROWD_PAST, crowdVertex, type Crowd } from '../players/crowd.ts';
import { castersOf, isRestless, type CasterSource } from './shadowCasters.ts';
import { MOVES, movesVertex } from './middleShaders.ts';

/** Metres up to which the way of a thing can be seen. */
const REACH = 250;

/** The place of a vertex when the instance stood where it was one picture ago. */
const POOL_PAST = /* glsl */`
  poolFetch();
  transformed = ( poolPlace * vec4( position, 1.0 ) ).xyz;
  {
    ivec2 at = ivec2( ( poolSlot % ${ROW_SLOTS} ) * 4, poolSlot / ${ROW_SLOTS} );
    past = texelFetch( placesBefore, at, 0 ).xyz * position.x + texelFetch( placesBefore, at + ivec2( 1, 0 ), 0 ).xyz * position.y +
      texelFetch( placesBefore, at + ivec2( 2, 0 ), 0 ).xyz * position.z + texelFetch( placesBefore, at + ivec2( 3, 0 ), 0 ).xyz;
  }
`;

/** Players that can be drawn once more, each with one mesh. */
export interface Bodies {
  readonly crowd?: Crowd;
  /** Meshes of everybody in the picture, with a material that knows the crowd. */
  shown(material: THREE.Material): readonly THREE.Object3D[];
}

/** A copy on the graphics card of a texture with places, from the picture before. */
class Before {
  private readonly renderer: THREE.WebGLRenderer;
  private target?: THREE.WebGLRenderTarget;
  private readonly from: WebGLFramebuffer;
  /** The texture that the copy comes from. */
  private source?: THREE.Texture;

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer;
    this.from = (renderer.getContext() as WebGL2RenderingContext).createFramebuffer();
  }

  /** The places before, or null when nobody knows them. */
  of(texture: THREE.Texture): THREE.Texture | null { return this.source === texture ? this.target!.texture : null; }

  take(texture: THREE.DataTexture, rows: number): void {
    const { renderer } = this, { width, height } = texture.image as { width: number; height: number };
    const own = (renderer.properties.get(texture) as { __webglTexture?: WebGLTexture }).__webglTexture;
    this.source = undefined;
    if (!own) return;
    if (this.target?.width !== width || this.target.height !== height) {
      this.target?.dispose();
      this.target = new THREE.WebGLRenderTarget(width, height, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, generateMipmaps: false });
      renderer.initRenderTarget(this.target);
    }
    const gl = renderer.getContext() as WebGL2RenderingContext, { state } = renderer;
    const to = (renderer.properties.get(this.target) as { __webglFramebuffer: WebGLFramebuffer }).__webglFramebuffer;
    state.setScissorTest(false);
    state.bindFramebuffer(gl.READ_FRAMEBUFFER, this.from);
    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, own, 0);
    state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to);
    gl.blitFramebuffer(0, 0, width, rows, 0, 0, width, rows, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    state.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    this.source = texture;
  }

  dispose(): void {
    this.target?.dispose();
    (this.renderer.getContext() as WebGL2RenderingContext).deleteFramebuffer(this.from);
  }
}

interface Known { readonly set: PooledSet; readonly parts: readonly StagePart[]; revision: number; /** Pictures since its last change. */ calm: number }

let _slots = new Int32Array(256);

export class Movers {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly pool: DrawPool;
  private readonly draws: PoolStage;
  private readonly places: Before;
  private readonly bones: Before;
  private readonly stage = new THREE.Scene();
  private readonly known = new Map<CasterSource, Known>();
  private readonly common = { depths: { value: null as THREE.Texture | null }, viewBefore: { value: new THREE.Matrix4() }, lensBefore: { value: new THREE.Vector2() } };
  private readonly pooled: THREE.ShaderMaterial;
  private readonly walking: THREE.ShaderMaterial;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, pool: DrawPool) {
    this.renderer = renderer;
    this.scene = scene;
    this.pool = pool;
    this.draws = new PoolStage(pool);
    this.places = new Before(renderer);
    this.bones = new Before(renderer);
    this.stage.matrixWorldAutoUpdate = false;
    const material = (name: string, vertexShader: string): THREE.ShaderMaterial => new THREE.ShaderMaterial({
      name, vertexShader, fragmentShader: MOVES, uniforms: { ...this.common, placesBefore: { value: null } },
      side: THREE.DoubleSide, forceSinglePass: true, depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.NoBlending,
    });
    this.pooled = material('moves', movesVertex(POOL_PAST));
    this.walking = material('moves of players', crowdVertex(movesVertex(CROWD_PAST)));
    this.walking.uniforms.crowdBones = { value: null };
  }

  /** Build the programs with any model of the scene. */
  async compile(camera: THREE.Camera, bodies: Bodies | undefined): Promise<void> {
    const { scene, pool, pooled, walking, renderer } = this, stage = new THREE.Scene();
    const parts = scene.children.flatMap(parent => [...castersOf(parent) ?? []]).flatMap(source => [...source.parts]);
    const place = parts.map(({ geometry }) => pool.find(geometry)).find(found => found !== undefined);
    if (place) stage.add(pool.sample(place.geometry, pooled));
    const body = bodies?.shown(walking)[0];
    stage.children.push(...body ? [body] : []);
    await renderer.compileAsync(stage, camera);
  }

  /** Remember where everything is in the picture that is finished now. */
  remember(bodies: Bodies | undefined): void {
    const { pool } = this;
    this.places.take(pool.instances, Math.ceil(pool.usedSlots / ROW_SLOTS));
    const rows = bodies?.crowd?.bones;
    if (rows) this.bones.take(rows.texture, (rows.texture.image as { height: number }).height);
  }

  /** Draw the ways since the picture that `remember` knows. `depths` are those of the new
   * picture in metres. False when nothing has moved. */
  draw(target: THREE.WebGLRenderTarget, depths: THREE.Texture, camera: THREE.PerspectiveCamera, before: THREE.PerspectiveCamera, view: CullView, bodies: Bodies | undefined): boolean {
    const { renderer, stage, common, pooled, walking, pool } = this;
    const meshes: THREE.Object3D[] = [];
    pooled.uniforms.placesBefore.value = this.places.of(pool.instances);
    if (pooled.uniforms.placesBefore.value) meshes.push(...this.collect(view));
    const rows = bodies?.crowd?.bones;
    walking.uniforms.placesBefore.value = rows ? this.bones.of(rows.texture) : null;
    if (bodies && rows && walking.uniforms.placesBefore.value) {
      walking.uniforms.crowdBones.value = rows.texture;
      meshes.push(...bodies.shown(walking));
    }
    if (!meshes.length) return false;
    common.depths.value = depths;
    common.viewBefore.value.copy(before.matrixWorldInverse);
    common.lensBefore.value.set(before.projectionMatrix.elements[0], before.projectionMatrix.elements[5]);
    stage.children = meshes;
    renderer.setRenderTarget(target);
    renderer.render(stage, camera);
    stage.children = [];
    return true;
  }

  /** The instances on the screen of all models that move. */
  private collect(view: CullView): readonly THREE.Object3D[] {
    const { known, draws, pool } = this, present = new Set<CasterSource>();
    for (const parent of this.scene.children) for (const source of castersOf(parent) ?? []) {
      if (!isRestless(source) || source.pool !== pool) continue;
      present.add(source);
      let one = known.get(source);
      if (!one) {
        const parts = source.parts.filter(({ material }) => material.visible && !material.transparent).map(({ geometry, levels }) => ({ geometry: levels[0] ?? geometry, material: this.pooled }));
        known.set(source, one = { set: new PooledSet(), parts, revision: -1, calm: 0 });
      }
      one.calm = one.revision === source.revision ? one.calm + 1 : 0;
      one.revision = source.revision;
      // After its last step the way must become zero once.
      if (one.calm > 1) continue;
      this.choose(one.set, source, view);
      draws.add(one.set, one.parts);
    }
    for (const source of known.keys()) if (!present.has(source)) known.delete(source);
    return draws.finish();
  }

  private choose(set: PooledSet, { spheres, count, firstSlot }: CasterSource, view: CullView): void {
    if (_slots.length < count) _slots = new Int32Array(count * 2);
    let used = 0;
    for (let slot = 0; slot < count; slot++) {
      const at = slot * 4, x = spheres[at], y = spheres[at + 1], z = spheres[at + 2], radius = spheres[at + 3];
      if (Math.hypot(x - view.x, y - view.y, z - view.z) - radius < REACH && !isOutside(view.planes, x, y, z, -radius)) _slots[used++] = slot;
    }
    set.write(_slots, used, firstSlot ?? 0);
  }

  dispose(): void {
    this.places.dispose();
    this.bones.dispose();
    this.draws.dispose();
    this.pooled.dispose();
    this.walking.dispose();
  }
}
