import * as THREE from 'three';
import type { CullView } from '../cullView.ts';
import { PoolStage, type DrawPool } from '../drawPool.ts';
import { casterChanges, castersOf, CasterSet, isRestless, type CasterSource, type DepthMaterials, type ShadowBox, type SunAxes } from './shadowCasters.ts';

// The shadow of the sun. Two square maps lie side by side in one texture: a fine one
// around the camera and a coarse one for the land around it. Both stay as they are
// while the camera moves inside them, and a new one is drawn over several frames
// beside the old one. The squares only move by whole steps of their pixels, so the
// edge of a shadow never crawls. Things that move are drawn on top of a copy. A third,
// small map holds the players in front of the camera, whose arms and weapons need finer
// pixels.

/** Pixels of one map on each side at the usual quality. */
const USUAL_SIDE = 2048;
/** A square moves by a multiple of this many pixels. The pattern of thin leaves
 * repeats with it. */
const STEP = 4;
/** The map of the players: its side against that of the others, half its size in metres,
 * and the metres by which it moves. */
const CLOSE = { share: 0.5, half: 24, step: 0.75, margin: 2.5 };
/** Width of the texture against its height. */
const WIDTH = 2 + CLOSE.share;
/** Steps from the middle of the fine map to that of the small one fit in this many. */
const CELLS = 1024;
/** Half the depth of the maps in metres. It holds the largest map from corner to
 * corner, so all maps can share it. */
const DEPTH = 4000;

/** How one of the maps covers the land. All values are metres. */
interface Cover extends Pick<ShadowBox, 'half' | 'smallest' | 'deviation'> {
  /** The camera can go this far from the middle before the map moves. */
  readonly slack: number;
  /** Milliseconds between two maps that only differ in their contents. */
  readonly rest: number;
  /** Slope and constant that push the casters away from the sun. */
  readonly push: number;
}
const NEAR: Cover = { half: 160, slack: 14, smallest: 0.25, deviation: 0.06, rest: 350, push: 1.5 };
/** Largest distance from the camera with fine shadows. */
const NEAR_END = NEAR.half - NEAR.slack - 4;
/** The coarse map is this much larger than the distance of the last shadow, in metres and
 * as a share, and the camera can go this far in it. */
const FAR_GAP = 20, FAR_SLACK = 0.0875;
/** The coarse map for shadows up to a distance. */
export function farCover(end: number): Cover {
  const half = (end + FAR_GAP) / (1 - FAR_SLACK), size = half / 640;
  return { half, slack: half * FAR_SLACK, smallest: 1.5 * size, deviation: 0.4 * size, rest: 2500, push: 2 };
}
/** A coarse map that ends soon after the fine one is not worth its work. */
const FAR_LEAST = 180;

/** How good the shadows are, and how much work. */
export interface ShadowQuality {
  /** Pixels of a map on each side. */
  readonly side: number;
  /** Milliseconds between two pictures of the things that move. The shadow of a player
   * never lags behind by more than a frame of the game at the usual 15. */
  readonly rest: number;
  /** Distance at which all shadows have faded away, in metres. */
  readonly distance: number;
}
const USUAL: ShadowQuality = { side: USUAL_SIDE, rest: 15, distance: 564 };

/** Metres that a surface moves along its normal before it looks for its shadow. */
const NORMAL_BIAS = 0.09;
/** Metres towards the sun, for the same purpose. */
const BIAS = 0.03;
const FAR_BIAS = 0.7;

/** Models and milliseconds that one frame spends on a new map. */
const MAX_SETS = 260;
const MAX_TIME = 1;
/** Three's lookup takes five random samples, which shows as grain. This one is an even
 * tent over five by five pixels, and it knows both maps. It gets the end of the fine
 * shadows as the radius, and the place of the fine map in the coarse one as the size.
 * The intensity holds the place of the small map: 1 + x + y * CELLS, in steps. The bias
 * is always the same, so its uniform holds the distance of the last shadow, or zero
 * without a coarse map, with the sign of the bias. */
const LOOKUP = /* glsl */`
#if defined( SHADOWMAP_TYPE_PCF )
  float shadowTile( const in sampler2DShadow map, vec3 at, const in float left, const in float side ) {
    vec2 whole = vec2( textureSize( map, 0 ) );
    vec2 pixel = clamp( at.xy * side, 3.0, side - 3.0 );
    vec2 base = floor( pixel + 0.5 );
    vec2 part = pixel + 0.5 - base;
    base -= 0.5;
    vec3 wx = vec3( 4.0 - 3.0 * part.x, 7.0, 1.0 + 3.0 * part.x );
    vec3 wy = vec3( 4.0 - 3.0 * part.y, 7.0, 1.0 + 3.0 * part.y );
    vec3 px = ( base.x + vec3( ( 3.0 - 2.0 * part.x ) / wx.x - 2.0, ( 3.0 + part.x ) / wx.y, part.x / wx.z + 2.0 ) + left ) / whole.x;
    vec3 py = ( base.y + vec3( ( 3.0 - 2.0 * part.y ) / wy.x - 2.0, ( 3.0 + part.y ) / wy.y, part.y / wy.z + 2.0 ) ) / whole.y;
    float light =
      wy.x * ( wx.x * textureLod( map, vec3( px.x, py.x, at.z ), 0.0 ) + wx.y * textureLod( map, vec3( px.y, py.x, at.z ), 0.0 ) + wx.z * textureLod( map, vec3( px.z, py.x, at.z ), 0.0 ) ) +
      wy.y * ( wx.x * textureLod( map, vec3( px.x, py.y, at.z ), 0.0 ) + wx.y * textureLod( map, vec3( px.y, py.y, at.z ), 0.0 ) + wx.z * textureLod( map, vec3( px.z, py.y, at.z ), 0.0 ) ) +
      wy.z * ( wx.x * textureLod( map, vec3( px.x, py.z, at.z ), 0.0 ) + wx.y * textureLod( map, vec3( px.y, py.z, at.z ), 0.0 ) + wx.z * textureLod( map, vec3( px.z, py.z, at.z ), 0.0 ) );
    return light / 144.0;
  }
  // Four samples are enough where a pixel of the map is wide.
  float shadowTileFar( const in sampler2DShadow map, vec3 at ) {
    vec2 whole = vec2( textureSize( map, 0 ) );
    float side = whole.y;
    vec2 pixel = clamp( at.xy * side, 3.0, side - 3.0 );
    vec2 base = floor( pixel + 0.5 );
    vec2 part = pixel + 0.5 - base;
    base -= 0.5;
    vec2 wx = vec2( 3.0 - 2.0 * part.x, 1.0 + 2.0 * part.x );
    vec2 wy = vec2( 3.0 - 2.0 * part.y, 1.0 + 2.0 * part.y );
    vec2 px = ( base.x + vec2( ( 2.0 - part.x ) / wx.x - 1.0, part.x / wx.y + 1.0 ) + side ) / whole.x;
    vec2 py = ( base.y + vec2( ( 2.0 - part.y ) / wy.x - 1.0, part.y / wy.y + 1.0 ) ) / side;
    float light =
      wy.x * ( wx.x * textureLod( map, vec3( px.x, py.x, at.z ), 0.0 ) + wx.y * textureLod( map, vec3( px.y, py.x, at.z ), 0.0 ) ) +
      wy.y * ( wx.x * textureLod( map, vec3( px.x, py.y, at.z ), 0.0 ) + wx.y * textureLod( map, vec3( px.y, py.y, at.z ), 0.0 ) );
    return light / 16.0;
  }
  float getShadow( sampler2DShadow shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
    float away = length( vViewPosition );
    float end = abs( shadowBias ), bias = sign( shadowBias ) * ${(BIAS / (2 * DEPTH)).toFixed(9)};
    if ( away >= max( end, shadowRadius ) || shadowIntensity == 0.0 ) return 1.0;
    float side = float( textureSize( shadowMap, 0 ).y );
    vec3 at = vec3( shadowCoord.xy, shadowCoord.z + bias );
    float coarse = smoothstep( shadowRadius * 0.82, shadowRadius, away );
    float light = 1.0;
    if ( coarse > 0.0 && end > shadowRadius ) {
      float ratio = ${(NEAR.half * (1 - FAR_SLACK)).toFixed(4)} / ( end + ${FAR_GAP.toFixed(1)} );
      vec3 far = vec3( ( at.xy - 0.5 ) * ratio + shadowMapSize, at.z + bias * ${(FAR_BIAS / BIAS).toFixed(4)} );
      vec2 edge = abs( far.xy - 0.5 );
      float gone = max( smoothstep( end * 0.8, end, away ), smoothstep( 0.47, 0.495, max( edge.x, edge.y ) ) );
      if ( gone < 1.0 ) light = mix( shadowTileFar( shadowMap, far ), 1.0, gone );
    }
    if ( coarse < 1.0 ) light = mix( shadowTile( shadowMap, at, 0.0, side ), light, coarse );
    float cell = shadowIntensity - 1.0;
    vec2 middle = ( vec2( mod( cell, ${CELLS.toFixed(1)} ), floor( cell / ${CELLS.toFixed(1)} ) ) - ${(CELLS / 2).toFixed(1)} ) * ${(CLOSE.step / (2 * NEAR.half)).toFixed(8)} + 0.5;
    vec2 close = ( at.xy - middle ) * ${(NEAR.half / CLOSE.half).toFixed(6)} + 0.5;
    if ( min( close.x, close.y ) > 0.0 && max( close.x, close.y ) < 1.0 ) light = min( light, shadowTile( shadowMap, vec3( close, at.z ), side * 2.0, side * ${CLOSE.share.toFixed(2)} ) );
    return light;
  }
#elif defined( SHADOWMAP_TYPE_VSM )
`;

/** Replace the lookup in the renderer's own shader chunk, before any material uses it. */
function patchLookup(chunks: Record<string, string>): void {
  const chunk = chunks.shadowmap_pars_fragment;
  const start = chunk.lastIndexOf('#if defined( SHADOWMAP_TYPE_PCF )', chunk.indexOf('float getShadow('));
  const end = chunk.indexOf('#elif defined( SHADOWMAP_TYPE_VSM )', start);
  if (start < 0 || end < 0) throw new Error('The shadow lookup of three.js has changed');
  chunks.shadowmap_pars_fragment = chunk.slice(0, start) + LOOKUP.trim() + chunk.slice(end + '#elif defined( SHADOWMAP_TYPE_VSM )'.length);
  // A surface that faces away from the sun gets no light from it, with or without a
  // shadow. Only leaves and skin let some of it through.
  const lights = chunks.lights_fragment_begin.replace('( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ]',
    '( directLight.visible && receiveShadow && FACES_LIGHT ) ? getShadow( directionalShadowMap[ i ]');
  if (lights === chunks.lights_fragment_begin) throw new Error('The shadow lookup of three.js has changed');
  chunks.lights_fragment_begin = `#if defined( LOOK_LEAF ) || defined( LOOK_SKIN )
  #define FACES_LIGHT true
#else
  #define FACES_LIGHT dot( geometryNormal, directLight.direction ) > 0.0
#endif
${lights}`;
}
patchLookup(THREE.ShaderChunk);

/** The place of an instance in the pool. */
const PLACE = /* glsl */`
  #ifdef USE_BATCHING
    poolFetch();
  #endif
  #include <batching_vertex>
`;
const SOLID_VERTEX = /* glsl */`
#include <batching_pars_vertex>
#include <skinning_pars_vertex>
void main() {
  ${PLACE}
  #include <skinbase_vertex>
  #include <begin_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
}
`;
const CUTOUT_VERTEX = /* glsl */`
#include <batching_pars_vertex>
uniform mat3 place;
varying vec2 at;
void main() {
  at = ( place * vec3( uv, 1.0 ) ).xy;
  ${PLACE}
  #include <begin_vertex>
  #include <project_vertex>
}
`;
/** Where a pixel of the map holds many leaves, a fixed pattern lets their share of
 * the light through. */
const CUTOUT_FRAGMENT = /* glsl */`
uniform sampler2D map;
uniform vec4 channel;
uniform float cutoff;
varying vec2 at;
const float ORDER[ 16 ] = float[ 16 ]( 0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0 );
void main() {
  vec2 size = vec2( textureSize( map, 0 ) );
  vec2 dx = dFdx( at ) * size, dy = dFdy( at ) * size;
  float level = 0.5 * log2( max( max( dot( dx, dx ), dot( dy, dy ) ), 1e-8 ) );
  ivec2 cell = ivec2( gl_FragCoord.xy ) & 3;
  float share = ( ORDER[ cell.y * 4 + cell.x ] + 0.5 ) / 16.0;
  if ( dot( texture2D( map, at ), channel ) < mix( cutoff, share, smoothstep( 0.5, 2.0, level ) ) ) discard;
}
`;

/** Materials that only write depth, for one of the maps. */
class ShadowMaterials implements DepthMaterials {
  readonly solid: THREE.ShaderMaterial;
  private readonly cutouts = new Map<THREE.Material, THREE.ShaderMaterial>();
  private readonly push: number;

  constructor(push: number) {
    this.push = push;
    this.solid = this.material({ name: 'shadow', vertexShader: SOLID_VERTEX, fragmentShader: 'void main() {}' });
  }

  private material(parameters: THREE.ShaderMaterialParameters): THREE.ShaderMaterial {
    // Models often lack the faces that nobody sees, so both sides cast.
    return new THREE.ShaderMaterial({
      ...parameters, side: THREE.DoubleSide, forceSinglePass: true, colorWrite: false, toneMapped: false, blending: THREE.NoBlending,
      polygonOffset: true, polygonOffsetFactor: this.push, polygonOffsetUnits: 0,
    });
  }

  for(source: THREE.Material, geometry: THREE.BufferGeometry): THREE.Material {
    const { map, alphaTest, userData } = source as THREE.MeshStandardMaterial;
    const channel = 'rgba'.indexOf((userData.alphaChannel as string | undefined) ?? 'a');
    if (alphaTest <= 0 || !map || channel < 0 || !geometry.hasAttribute('uv')) return this.solid;
    let cutout = this.cutouts.get(source);
    if (cutout) return cutout;
    // The picture can come after the model.
    const picture = (): THREE.Texture => (source as THREE.MeshStandardMaterial).map!;
    cutout = this.material({
      name: 'shadow-cutout', vertexShader: CUTOUT_VERTEX, fragmentShader: CUTOUT_FRAGMENT,
      uniforms: {
        map: { get value() { return picture(); } },
        place: { get value() { const map = picture(); map.updateMatrix(); return map.matrix; } },
        channel: { value: new THREE.Vector4().setComponent(channel, 1) },
        cutoff: { value: alphaTest },
      },
    });
    this.cutouts.set(source, cutout);
    source.addEventListener('dispose', this.forget);
    return cutout;
  }

  private readonly forget = ({ target }: { target: THREE.Material }): void => {
    target.removeEventListener('dispose', this.forget);
    this.cutouts.get(target)?.dispose();
    this.cutouts.delete(target);
  };

  /** One mesh for each kind of shader. */
  samples(pool?: DrawPool): THREE.Object3D[] {
    const geometry = new THREE.PlaneGeometry();
    const leaf = new THREE.MeshBasicMaterial({ map: new THREE.Texture(), alphaTest: 0.5 });
    return [this.solid, this.for(leaf, geometry)].flatMap(material => [new THREE.InstancedMesh(geometry, material, 1), ...(pool ? [pool.sample(geometry, material)] : [])]);
  }

  dispose(): void {
    for (const source of [...this.cutouts.keys()]) this.forget({ target: source });
    this.solid.dispose();
  }
}

/** One of the two maps: where it lies, and what it shows. */
class Tile {
  readonly cover: Cover;
  /** Pixels on each side. */
  readonly side: number;
  readonly materials: ShadowMaterials;
  /** The square on the screen. */
  box: ShadowBox;
  /** The contents have changed. */
  stale = true;
  finished = -Infinity;
  private readonly step: number;

  constructor(cover: Cover, side: number, materials = new ShadowMaterials(cover.push)) {
    this.cover = cover;
    this.side = side;
    this.materials = materials;
    this.step = cover.half * 2 / side * STEP;
    // Nowhere, until the first map is there.
    this.box = { ...cover, x: Infinity, y: Infinity, depth: 0 };
  }

  /** The square around a place on the plane of the map. */
  around(x: number, y: number, depth: number): ShadowBox {
    return { ...this.cover, x: Math.round(x / this.step) * this.step, y: Math.round(y / this.step) * this.step, depth };
  }

  /** How far a place is from the middle. */
  offset(x: number, y: number): number { return Math.max(Math.abs(x - this.box.x), Math.abs(y - this.box.y)); }
}

/** One model and what it puts into each map. */
interface Caster { readonly source: CasterSource; readonly near: CasterSet; readonly far: CasterSet }

/** Bodies that move in every frame. They are not batches. Those in front of the camera
 * go into the small map, and others into the fine one. */
export interface ShadowBodies {
  /** Some of them have moved since the last call. */
  moved(): boolean;
  /** Placed meshes with this material, of the bodies whose place passes. */
  casters(material: THREE.Material, passes: (x: number, y: number, z: number) => boolean): readonly THREE.Object3D[];
}

/** A map in the making. */
interface Job { readonly tile: Tile; readonly box: ShadowBox; readonly casters: readonly Caster[]; next: number }

function depthTarget(name: string, width: number, height: number, compare: THREE.TextureComparisonFunction | null): THREE.WebGLRenderTarget {
  const depthTexture = new THREE.DepthTexture(width, height, THREE.UnsignedIntType);
  depthTexture.name = name;
  depthTexture.compareFunction = compare;
  depthTexture.minFilter = depthTexture.magFilter = compare === null ? THREE.NearestFilter : THREE.LinearFilter;
  // A target needs a colour. This is the smallest one.
  return new THREE.WebGLRenderTarget(width, height, { depthTexture, format: THREE.RedFormat, generateMipmaps: false });
}

/** The shadows of the sun for every material that takes the light of `sun` on an
 * object with `receiveShadow`. The casters are the instance batches directly below the
 * children of the scene. The direction of the sun must not change. */
export class SunShadow {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly sun: THREE.DirectionalLight;
  private readonly axes: SunAxes;
  private quality = USUAL;
  private near = new Tile(NEAR, USUAL.side);
  private far = new Tile(farCover(USUAL.distance), USUAL.side);
  private readonly casters = new Map<CasterSource, Caster>();
  /** Casters and parents at the time of the last `collect`. */
  private collected = -1;
  private parents: readonly THREE.Object3D[] = [];
  /** What the materials read: the fine map on the left and the coarse one on the right. */
  private readonly atlas: THREE.WebGLRenderTarget;
  /** A single pixel for the time without shadows. The materials cannot draw without a map. */
  private readonly blank: THREE.WebGLRenderTarget;
  /** The fine map without the things that move. */
  private still: THREE.WebGLRenderTarget;
  /** A map in the making. */
  private draft: THREE.WebGLRenderTarget;
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 2 * DEPTH);
  /** It takes the meshes to draw as its children. */
  private readonly stage = new THREE.Scene();
  /** Draws the casters from the pool. */
  private readonly pooled?: PoolStage;
  private job?: Job;
  bodies?: ShadowBodies;
  /** Middle of the small map, in steps from that of the fine one. */
  private readonly close = { x: 0, y: 0 };
  /** The copy with the moving things must be made again. */
  private restless = true;
  private composed = -Infinity;
  private changed = true;
  private on = true;
  private disposed = false;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, sun: THREE.DirectionalLight, pool?: DrawPool) {
    this.pooled = pool && new PoolStage(pool);
    this.renderer = renderer;
    this.scene = scene;
    this.sun = sun;
    const reversed = renderer.state.buffers.depth.getReversed();
    const compare = reversed ? THREE.GreaterEqualCompare : THREE.LessEqualCompare;
    const { side } = this.quality;
    this.atlas = depthTarget('sun shadow', side * WIDTH, side, compare);
    // A copy between two depths needs the same format, but not the same sampling.
    this.still = depthTarget('still shadow', side, side, null);
    this.draft = depthTarget('shadow draft', side, side, null)
    this.blank = depthTarget('no shadow', 1, 1, compare);
    this.stage.matrixWorldAutoUpdate = false;

    const { camera } = this;
    camera.position.copy(sun.position).sub(sun.target.position).normalize();
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    this.axes = { right: new THREE.Vector3(), up: new THREE.Vector3(), toSun: new THREE.Vector3() };
    camera.matrixWorld.extractBasis(this.axes.right, this.axes.up, this.axes.toSun);
    (camera as THREE.OrthographicCamera & { _reversedDepth: boolean })._reversedDepth = reversed;

    renderer.shadowMap.enabled = true;
    // This class draws the maps. The renderer only hands them to the materials.
    renderer.shadowMap.autoUpdate = false;
    sun.castShadow = true;
    const { shadow } = sun;
    shadow.autoUpdate = false;
    shadow.map = this.atlas;
    shadow.normalBias = NORMAL_BIAS;
    shadow.radius = 1;
    this.into(this.atlas, () => {
      renderer.clear(true, true, false);
      this.stage.children = [...this.near.materials.samples(pool), ...this.far.materials.samples(pool)];
      renderer.compile(this.stage, camera);
      this.stage.children = [];
    });
    renderer.domElement.addEventListener('webglcontextrestored', this.restore);
  }

  /** Without shadows this holds no maps and no instances. The light still counts as one
   * with a shadow, so no material needs another shader. */
  get enabled(): boolean { return this.on; }
  set enabled(on: boolean) {
    if (on === this.on || this.disposed) return;
    this.on = on;
    this.changed = true;
    this.sun.shadow.intensity = 0;
    if (on) {
      this.sun.shadow.map = this.atlas;
      this.into(this.atlas, () => { this.renderer.clear(false, true, false); });
      this.restore();
    } else this.release();
  }

  /** Change the size of the maps, how often they follow what moves, and how far the
   * shadows reach. The next frames draw the maps anew. */
  setQuality(next: ShadowQuality): void {
    const { side, distance } = this.quality;
    if (this.disposed) return;
    this.quality = next;
    if (next.side === side && next.distance === distance) return;
    // A small map has large pixels, in which small things and fine meshes are lost.
    const coarse = Math.max(1, USUAL_SIDE / next.side);
    const cover = ({ smallest, deviation, ...rest }: Cover): Cover => ({ ...rest, smallest: smallest * coarse, deviation: deviation * coarse });
    this.near = new Tile(cover(NEAR), next.side, this.near.materials);
    this.far = new Tile(cover(farCover(next.distance)), next.side, this.far.materials);
    this.changed = true;
    this.sun.shadow.intensity = 0;
    this.empty();
    if (next.side !== side) {
      this.atlas.setSize(next.side * WIDTH, next.side);
      for (const target of [this.still, this.draft]) target.setSize(next.side, next.side);
    }
    if (this.on) this.into(this.atlas, () => { this.renderer.clear(false, true, false); });
  }

  /** Whether there is a coarse map. */
  private get wide(): boolean { return this.quality.distance >= FAR_LEAST; }

  /** Free the maps and the instances. The next use makes them again. */
  private release(): void {
    this.sun.shadow.map = this.blank;
    this.into(this.blank, () => { this.renderer.clear(false, true, false); });
    this.empty();
    this.freeMaps();
  }

  /** Forget the instances and the map in the making. */
  private empty(): void {
    this.job = undefined;
    for (const { near, far } of this.casters.values()) { near.dispose(); far.dispose(); }
    this.casters.clear();
    this.collected = -1;
  }

  private freeMaps(): void {
    for (const target of [this.atlas, this.still, this.draft]) {
      target.depthTexture?.dispose();
      target.dispose();
    }
  }

  /** Draw both maps again. Changes of the instances do not need this. */
  invalidate(): void { this.near.stale = this.far.stale = this.restless = true; }

  private readonly restore = (): void => {
    if (!this.on) {
      this.into(this.blank, () => { this.renderer.clear(false, true, false); });
      return;
    }
    this.job = undefined;
    this.near.box = this.near.around(Infinity, Infinity, 0);
    this.far.box = this.far.around(Infinity, Infinity, 0);
    this.invalidate();
  };

  /** Follow the view. Call it once for each frame, after the batches have their
   * instances and before the scene draws. Returns true when the shadows on the screen
   * have changed. */
  update(view: CullView): boolean {
    if (this.disposed) return false;
    if (this.on) {
      this.collect();
      this.look(view);
      this.build(view);
      if (this.bodies && (this.follow(view) || this.bodies.moved())) this.restless = true;
      if (this.restless && performance.now() - this.composed >= this.quality.rest) this.compose(view);
      this.publish(view);
    }
    const { changed } = this;
    this.changed = false;
    return changed;
  }

  /** Keep one caster for each batch in the scene. */
  private collect(): void {
    const { children } = this.scene;
    if (this.collected === casterChanges() && this.parents.length === children.length && this.parents.every((parent, at) => parent === children[at])) return;
    this.collected = casterChanges();
    this.parents = [...children];
    let count = 0;
    for (const parent of this.scene.children) {
      for (const source of castersOf(parent) ?? []) {
        count++;
        if (this.casters.has(source)) continue;
        this.casters.set(source, {
          source, near: new CasterSet(source, this.near.box, this.near.materials), far: new CasterSet(source, this.far.box, this.far.materials),
        });
      }
    }
    if (count === this.casters.size) return;
    const present = new Set(this.scene.children.flatMap(parent => [...castersOf(parent) ?? []]));
    for (const [source, { near, far }] of this.casters) {
      if (present.has(source)) continue;
      if (near.shown) this.near.stale = this.restless = true;
      if (far.shown) this.far.stale = true;
      near.dispose();
      far.dispose();
      this.casters.delete(source);
    }
  }

  /** Find out whether something inside the maps has changed. */
  private look(view: CullView): void {
    for (const { source, near, far } of this.casters.values()) {
      const { revision } = source;
      if (near.seen === revision && far.seen === revision) continue;
      near.seen = far.seen = revision;
      const contents = near.choose(this.near.box, this.axes, view);
      if (isRestless(source)) {
        // The first map after its first moves leaves it out.
        if (near.shown && !near.moving) this.near.stale = true;
        near.moving = true;
        if (contents !== near.drawn) this.restless = true;
        if (far.shown) this.far.stale = true;
        continue;
      }
      if (contents !== near.shown) this.near.stale = true;
      if (this.wide && !this.far.stale && far.choose(this.far.box, this.axes, view) !== far.shown) this.far.stale = true;
    }
  }

  /** Work on the next map, a part in each frame. */
  private build(view: CullView): void {
    const { right, up, toSun } = this.axes;
    const x = right.x * view.x + right.y * view.y + right.z * view.z;
    const y = up.x * view.x + up.y * view.y + up.z * view.z;
    if (!this.job) {
      const now = performance.now();
      const due = (this.wide ? [this.near, this.far] : [this.near]).find(tile => tile.offset(x, y) > tile.cover.slack || (tile.stale && now - tile.finished > tile.cover.rest));
      if (!due) return;
      due.stale = false;
      this.job = { tile: due, box: due.around(x, y, toSun.x * view.x + toSun.y * view.y + toSun.z * view.z), casters: [...this.casters.values()], next: 0 };
      this.into(this.draft, () => { this.renderer.clear(false, true, false); });
    }
    const { job } = this;
    const { tile, box, casters } = job;
    const end = performance.now() + MAX_TIME;
    const sets: CasterSet[] = [];
    while (job.next < casters.length && sets.length < MAX_SETS && performance.now() < end) {
      const caster = casters[job.next++];
      if (this.casters.get(caster.source) !== caster) continue;
      const set = tile === this.near ? caster.near : caster.far;
      if (isRestless(caster.source)) continue;
      set.write(set.choose(box, this.axes, view));
      if (set.drawn) sets.push(set);
    }
    this.draw(this.draft, box, sets);
    if (job.next >= casters.length) this.finish(job);
  }

  /** Put a finished map on the screen. */
  private finish({ tile, box, casters }: Job): void {
    this.job = undefined;
    tile.box = box;
    tile.finished = performance.now();
    for (const { source, near, far } of casters) {
      const set = tile === this.near ? near : far;
      set.shown = isRestless(source) ? 0 : set.drawn;
      // Changes since its turn show in the next look.
      near.seen = -1;
    }
    this.changed = true;
    if (tile === this.near) {
      [this.still, this.draft] = [this.draft, this.still];
      // The square has moved, so the copy must not wait.
      this.restless = true;
      this.composed = -Infinity;
    } else this.copy(this.draft, 1);
  }

  /** Move the small map to what the camera sees. Returns true when it has moved. */
  private follow({ x, y, z, planes }: CullView): boolean {
    const { near: { box }, axes: { right, up }, close } = this;
    if (box.x === Infinity) return false;
    // The four side planes of the view look inwards, so their sum looks forwards.
    const ahead = [0, 1, 2].map(k => planes[k] + planes[4 + k] + planes[8 + k] + planes[12 + k]);
    const scale = CLOSE.half * 0.6 / (Math.hypot(...ahead) || 1);
    const at = [x + ahead[0] * scale, y + ahead[1] * scale, z + ahead[2] * scale];
    const cell = (axis: THREE.Vector3, middle: number): number => {
      const steps = Math.round((axis.x * at[0] + axis.y * at[1] + axis.z * at[2] - middle) / CLOSE.step);
      return Math.min(Math.max(steps, 1 - CELLS / 2), CELLS / 2 - 1);
    };
    const next = { x: cell(right, box.x), y: cell(up, box.y) };
    if (next.x === close.x && next.y === close.y) return false;
    Object.assign(close, next);
    return true;
  }

  /** The fine map with everything that moves. */
  private compose(view: CullView): void {
    this.restless = false;
    this.composed = performance.now();
    if (this.near.box.x === Infinity) return;
    this.changed = true;
    this.copy(this.still, 0);
    const sets: CasterSet[] = [];
    for (const { source, near } of this.casters.values()) {
      if (!isRestless(source)) continue;
      near.write(near.choose(this.near.box, this.axes, view));
      if (near.drawn) sets.push(near);
    }
    const { bodies, near: { box, materials: { solid } }, axes: { right, up }, close } = this;
    if (!bodies) { this.draw(this.atlas, box, sets); return; }
    const small = { ...box, half: CLOSE.half, x: box.x + close.x * CLOSE.step, y: box.y + close.y * CLOSE.step };
    const reach = CLOSE.half - CLOSE.margin;
    const inside = (x: number, y: number, z: number): boolean =>
      Math.abs(right.x * x + right.y * y + right.z * z - small.x) < reach && Math.abs(up.x * x + up.y * y + up.z * z - small.y) < reach;
    this.draw(this.atlas, box, sets, bodies.casters(solid, (x, y, z) => !inside(x, y, z)));
    const { atlas, quality: { side } } = this;
    atlas.scissor.set(side * 2, 0, side * CLOSE.share, side * CLOSE.share);
    atlas.scissorTest = true;
    this.into(atlas, () => { this.renderer.clear(false, true, false); });
    this.draw(atlas, small, [], bodies.casters(solid, inside), side * 2, side * CLOSE.share);
    atlas.scissorTest = false;
  }

  /** Tell the materials where the maps are. */
  private publish(view: CullView): void {
    const { near, far, close, axes: { right, up }, sun: { shadow }, quality: { distance }, wide } = this;
    const placed = near.box.x !== Infinity && (!wide || far.box.x !== Infinity);
    if (!placed) shadow.intensity = 0;
    if (!placed) return;
    if (this.changed) {
      shadow.intensity = 1 + (this.bodies ? close.x + CELLS / 2 + (close.y + CELLS / 2) * CELLS : 0);
      this.aim(near.box);
      const { camera } = this;
      shadow.matrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, camera.reversedDepth ? 1 : 0.5, camera.reversedDepth ? 0 : 0.5, 0, 0, 0, 1)
        .multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
      shadow.bias = (camera.reversedDepth ? 1 : -1) * (wide ? distance : 0.001);
      if (wide) shadow.mapSize.set(near.box.x - far.box.x, near.box.y - far.box.y).divideScalar(2 * far.cover.half).addScalar(0.5);
    }
    // A fast camera can leave the middle before the next map is ready.
    const away = near.offset(right.x * view.x + right.y * view.y + right.z * view.z, up.x * view.x + up.y * view.y + up.z * view.z);
    shadow.radius = Math.max(1, Math.min(NEAR_END, distance, NEAR.half - away - 4));
  }

  private aim({ x, y, half }: ShadowBox): void {
    const { camera, axes: { right, up, toSun } } = this;
    camera.position.set(0, 0, 0).addScaledVector(right, x).addScaledVector(up, y).addScaledVector(toSun, DEPTH);
    camera.left = camera.bottom = -half;
    camera.right = camera.top = half;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }

  private draw(target: THREE.WebGLRenderTarget, box: ShadowBox, sets: readonly CasterSet[], bodies: readonly THREE.Object3D[] = [], left = 0, side = this.quality.side): void {
    const meshes: THREE.Object3D[] = [...bodies];
    for (const { pooled, parts, meshes: own } of sets) {
      if (pooled) this.pooled!.add(pooled, parts);
      else meshes.push(...own);
    }
    if (this.pooled) meshes.push(...this.pooled.finish());
    if (!meshes.length) return;
    this.aim(box);
    // Children without a parent: they belong to nobody else, and this saves a list.
    this.stage.children = meshes;
    target.viewport.set(left, 0, side, side);
    this.into(target, () => { this.renderer.render(this.stage, this.camera); });
    this.stage.children = [];
  }

  private into(target: THREE.WebGLRenderTarget, work: () => void): void {
    const { renderer } = this;
    const { autoClear } = renderer;
    const before = renderer.getRenderTarget();
    renderer.autoClear = false;
    renderer.setRenderTarget(target);
    try {
      work();
    } finally {
      renderer.setRenderTarget(before);
      renderer.autoClear = autoClear;
    }
  }

  /** Copy a map into its place in the atlas. The renderer's own copy only works at the
   * origin. */
  private copy(from: THREE.WebGLRenderTarget, tile: 0 | 1): void {
    const { renderer, quality: { side } } = this;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const buffer = (target: THREE.WebGLRenderTarget): WebGLFramebuffer => (renderer.properties.get(target) as { __webglFramebuffer: WebGLFramebuffer }).__webglFramebuffer;
    this.into(this.atlas, () => {
      renderer.state.setScissorTest(false);
      renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, buffer(from));
      gl.blitFramebuffer(0, 0, side, side, tile * side, 0, (tile + 1) * side, side, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
      renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.restore);
    this.release();
    this.sun.shadow.map = null;
    this.blank.depthTexture?.dispose();
    this.blank.dispose();
    this.pooled?.dispose();
    this.near.materials.dispose();
    this.far.materials.dispose();
    this.sun.castShadow = false;
  }
}
