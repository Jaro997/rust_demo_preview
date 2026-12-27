import * as THREE from 'three';
import { Page } from '../drawPool.ts';
import { LIGHTS_MAPS } from '../localMaterial.ts';
import { ROWS, type BoneRows } from './boneRows.ts';
import { CUTOFF, type Painter } from './painter.ts';
import { emptyMerged, type Merged, type Tile } from './pieces.ts';

// Many players with one draw call, and all their shadows. The meshes of a group of players
// share their vertex buffers and one large picture. Each vertex knows the row of its player
// in the texture with the transforms of all bones.

/** How large and how fine the players of a group are. */
export interface Kind {
  /** Pixels of the picture of one player on each side. */
  readonly side: number;
  /** Players in a row and in a column of the large picture. */
  readonly across: number;
  /** Vertices and corners of one group. A player with more gets a group of that size. */
  readonly vertices: number;
  readonly corners: number;
}
/** For the distance, and for the shadows of all. The picture takes most of the memory, so
 * the vertices must not run out before its places do. */
export const FAR_KIND: Kind = { side: 512, across: 4, vertices: 256_000, corners: 1_024_000 };
/** For players closer to the camera. */
export const FINE_KIND: Kind = { side: 1024, across: 2, vertices: 110_000, corners: 360_000 };

const VERTEX_PARS = /* glsl */`
attribute vec4 skinIndex, skinWeight, paint;
varying vec3 vPaint;
uniform highp sampler2D crowdBones;
#define crowdRow int( paint.w * 255.0 + 0.5 )
mat3x4 crowdPlace( const in int number ) {
  ivec2 at = ivec2( number * ${ROWS}, crowdRow );
  return mat3x4( texelFetch( crowdBones, at, 0 ), texelFetch( crowdBones, at + ivec2( 1, 0 ), 0 ), texelFetch( crowdBones, at + ivec2( 2, 0 ), 0 ) );
}
void main() {
  vPaint = paint.rgb;
  // The first transform is that of the player, the bones follow.
  ivec4 crowdBone = ivec4( skinIndex * 255.0 + 0.5 ) + 1;
  mat3x4 crowdWorld = crowdPlace( 0 );
  mat3x4 crowdSkin = skinWeight.x * crowdPlace( crowdBone.x );
  if ( skinWeight.y > 0.0 ) crowdSkin += skinWeight.y * crowdPlace( crowdBone.y );
  if ( skinWeight.z > 0.0 ) crowdSkin += skinWeight.z * crowdPlace( crowdBone.z );
  if ( skinWeight.w > 0.0 ) crowdSkin += skinWeight.w * crowdPlace( crowdBone.w );
`;

/** A vertex shader of the renderer that places the vertices of a crowd. */
export function crowdVertex(shader: string): string {
  return shader
    .replace('void main() {', VERTEX_PARS)
    .replace('#include <uv_vertex>', 'vMapUv = uv;')
    .replace('#include <skinnormal_vertex>', 'objectNormal = vec4( vec4( objectNormal, 0.0 ) * crowdSkin, 0.0 ) * crowdWorld;')
    .replace('#include <skinning_vertex>', 'transformed = vec4( vec4( transformed, 1.0 ) * crowdSkin, 1.0 ) * crowdWorld;');
}

/** In a shader that `crowdVertex` has changed: where the vertex was with other transforms. */
export const CROWD_PAST = /* glsl */`
#define crowdWas( number ) mat3x4( texelFetch( placesBefore, ivec2( ( number ) * ${ROWS}, crowdRow ), 0 ), texelFetch( placesBefore, ivec2( ( number ) * ${ROWS} + 1, crowdRow ), 0 ), texelFetch( placesBefore, ivec2( ( number ) * ${ROWS} + 2, crowdRow ), 0 ) )
  past = vec4( vec4( position, 1.0 ) * ( skinWeight.x * crowdWas( crowdBone.x ) + skinWeight.y * crowdWas( crowdBone.y ) + skinWeight.z * crowdWas( crowdBone.z ) + skinWeight.w * crowdWas( crowdBone.w ) ), 1.0 ) * crowdWas( 0 );
`;

const FRAGMENT_PARS = /* glsl */`
uniform sampler2D surfacePicture, occlusionPicture;
varying vec3 vPaint;
void main() {
`;
/** The slopes of a normal map, along the directions in which the picture grows. */
const RELIEF = /* glsl */`
{
  vec2 slope = crowdSurface.xy * 2.0 - 1.0;
  vec3 alongX = dFdx( - vViewPosition ), alongY = dFdy( - vViewPosition );
  vec2 uvX = dFdx( vMapUv ), uvY = dFdy( vMapUv );
  vec3 acrossY = cross( alongY, normal ), acrossX = cross( normal, alongX );
  vec3 right = acrossY * uvX.x + acrossX * uvY.x, up = acrossY * uvX.y + acrossX * uvY.y;
  float longest = max( dot( right, right ), dot( up, up ) );
  if ( longest > 0.0 ) normal = normalize( normal * sqrt( max( 1.0 - dot( slope, slope ), 0.05 ) ) + ( right * slope.x + up * slope.y ) * inversesqrt( longest ) );
}
`;

const OCCLUSION = /* glsl */`
float crowdOcclusion = texture2D( occlusionPicture, vMapUv ).r;
reflectedLight.indirectDiffuse *= crowdOcclusion;
reflectedLight.indirectSpecular *= crowdOcclusion;
`;

interface MultiDraw { multiDrawElementsWEBGL(mode: number, counts: Int32Array, countsOffset: number, type: number, starts: Int32Array, startsOffset: number, draws: number): void }

/** The players of a group that one pass draws. */
export class CrowdMesh extends THREE.Mesh<THREE.BufferGeometry> {
  readonly boundingSphere = new THREE.Sphere();
  private readonly starts: Int32Array;
  private readonly counts: Int32Array;
  used = 0;

  constructor(geometry: THREE.BufferGeometry, material: THREE.Material, room: number) {
    super(geometry, material);
    this.starts = new Int32Array(room);
    this.counts = new Int32Array(room);
    this.matrixAutoUpdate = this.matrixWorldAutoUpdate = false;
    this.frustumCulled = false;
    this.receiveShadow = true;
  }

  take(start: number, count: number): void {
    this.starts[this.used] = start * Uint32Array.BYTES_PER_ELEMENT;
    this.counts[this.used++] = count;
  }

  /** The renderer has set everything up for a draw without corners. */
  override onAfterRender = (renderer: THREE.WebGLRenderer): void => {
    const { starts, counts, used } = this;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const many = renderer.extensions.get('WEBGL_multi_draw') as MultiDraw | null;
    if (many) many.multiDrawElementsWEBGL(gl.TRIANGLES, counts, 0, gl.UNSIGNED_INT, starts, 0, used);
    else for (let i = 0; i < used; i++) gl.drawElements(gl.TRIANGLES, counts[i], gl.UNSIGNED_INT, starts[i]);
    for (let i = 0; i < used; i++) renderer.info.render.triangles += counts[i] / 3;
  };
}

/** Players that draw together. */
export class Group {
  readonly mesh: CrowdMesh;
  readonly picture: THREE.WebGLRenderTarget;
  readonly kind: Kind;
  readonly page: Page;
  readonly room: number;
  /** Places in the large picture without a player. */
  readonly free: number[];
  private readonly bones: BoneRows;
  private readonly shadows = new Map<THREE.Material, CrowdMesh>();
  /** Meshes with materials that are not of this group. */
  private readonly others = new WeakMap<THREE.Material, CrowdMesh>();
  /** The pass that `casters` last took this group for. */
  pass = 0;

  constructor(gl: WebGL2RenderingContext, painter: Painter, kind: Kind, vertices: number, corners: number, bones: BoneRows) {
    this.kind = kind;
    this.bones = bones;
    this.room = kind.across ** 2;
    this.free = Array.from({ length: this.room }, (_, i) => this.room - 1 - i);
    this.page = new Page(gl, emptyMerged(), Math.max(kind.vertices, vertices), Math.max(kind.corners, corners));
    // The mesh draws by itself.
    this.page.geometry.setDrawRange(0, 0);
    this.picture = painter.picture(kind.side * kind.across);
    this.mesh = new CrowdMesh(this.page.geometry, this.material(), this.room);
  }

  private material(): THREE.MeshStandardMaterial {
    const { picture: { textures: [map, surface, occlusion] }, bones: { texture: bones } } = this;
    const material = new THREE.MeshStandardMaterial({ name: 'crowd', map, alphaTest: CUTOFF, side: THREE.DoubleSide });
    material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, { crowdBones: { value: bones }, surfacePicture: { value: surface }, occlusionPicture: { value: occlusion } });
      shader.vertexShader = crowdVertex(shader.vertexShader);
      shader.fragmentShader = shader.fragmentShader
        .replace('void main() {', FRAGMENT_PARS)
        .replace('#include <color_fragment>', 'diffuseColor.rgb *= vPaint;\nvec4 crowdSurface = texture2D( surfacePicture, vMapUv );')
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = max( crowdSurface.b, 0.045 );')
        .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = crowdSurface.a;')
        .replace('#include <normal_fragment_maps>', RELIEF)
        .replace('#include <lights_fragment_maps>', LIGHTS_MAPS)
        .replace('#include <aomap_fragment>', OCCLUSION);
    };
    material.customProgramCacheKey = () => 'crowd';
    return material;
  }

  /** The mesh that writes the shadow with the settings of this material. */
  shadow(source: THREE.Material): CrowdMesh {
    let mesh = this.shadows.get(source);
    if (mesh) return mesh;
    const material = (source as THREE.ShaderMaterial).clone();
    material.uniforms = { crowdBones: { value: this.bones.texture } };
    material.vertexShader = crowdVertex(material.vertexShader);
    this.shadows.set(source, mesh = new CrowdMesh(this.page.geometry, material, this.room));
    return mesh;
  }

  /** The mesh that draws with a material that knows the crowd. */
  other(material: THREE.Material): CrowdMesh {
    let mesh = this.others.get(material);
    if (!mesh) this.others.set(material, mesh = new CrowdMesh(this.page.geometry, material, this.room));
    return mesh;
  }

  /** Where a player's picture lies in the large one. */
  tile(cell: number): Tile {
    const { across } = this.kind;
    return { x: cell % across / across, y: Math.floor(cell / across) / across, size: 1 / across };
  }

  dispose(): void {
    this.page.dispose();
    this.picture.dispose();
    (this.mesh.material as THREE.Material).dispose();
    for (const { material } of this.shadows.values()) (material as THREE.Material).dispose();
  }
}

/** Room for one player: in the picture of a group, and in its vertices. */
export interface Seat {
  readonly group: Group;
  readonly cell: number;
  readonly place: { readonly vertex: number; readonly index: number };
  readonly vertices: number;
  readonly corners: number;
}

/** One player in a group. */
export class Member {
  readonly group: Group;
  private readonly crowd: Crowd;
  private readonly seat: Seat;
  private readonly fine: number;
  private readonly few: number;
  private left = false;

  constructor(crowd: Crowd, seat: Seat, { fine, coarse }: Merged) {
    this.crowd = crowd;
    this.group = seat.group;
    this.seat = seat;
    this.fine = fine;
    this.few = coarse;
  }

  get tile(): Tile { return this.group.tile(this.seat.cell); }

  /** Draw the player with this mesh. */
  draw(mesh: CrowdMesh, coarse: boolean): void {
    const { fine, few, seat: { place: { index } } } = this;
    if (coarse && few > 0) mesh.take(index + fine, few); else mesh.take(index, fine);
  }

  /** A group with the mesh that draws this player, for whoever prepares its shader. */
  sample(): THREE.Group {
    const { mesh } = this.group, group = new THREE.Group();
    mesh.userData.single = true;
    group.children.push(mesh);
    return group;
  }

  /** Give the room back. */
  dispose(): void {
    if (this.left) return;
    this.left = true;
    this.crowd.leave(this.seat);
  }
}

/** All players that are one mesh. */
export class Crowd {
  readonly bones: BoneRows;
  readonly painter: Painter;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly groups: Group[] = [];
  private readonly casting: CrowdMesh[] = [];
  private pass = 0;

  constructor(renderer: THREE.WebGLRenderer, painter: Painter, bones: BoneRows) {
    this.renderer = renderer;
    this.painter = painter;
    this.bones = bones;
  }

  /** Take room for a player with so many vertices and corners. The geometry follows with
   * `join`. The free vertices of a group can lie in pieces, so only trying tells whether
   * there is enough. */
  reserve(kind: Kind, vertices: number, corners: number): Seat {
    const sit = (group: Group): Seat | undefined => {
      const place = group.free.length > 0 ? group.page.take(vertices, corners) : undefined;
      return place && { group, cell: group.free.pop()!, place, vertices, corners };
    };
    for (const group of this.groups) {
      const seat = group.kind === kind && sit(group);
      if (seat) return seat;
    }
    const group = new Group(this.renderer.getContext() as WebGL2RenderingContext, this.painter, kind, vertices, corners, this.bones);
    this.groups.push(group);
    return sit(group)!;
  }

  /** Put a player on the seat that waits for it. */
  join(seat: Seat, merged: Merged): Member {
    seat.group.page.write(merged.geometry, seat.place.vertex, seat.place.index);
    return new Member(this, seat, merged);
  }

  /** Give back a seat. */
  leave({ group, cell, place, vertices, corners }: Seat): void {
    if (!this.has(group)) return;
    group.page.give(place, vertices, corners);
    group.free.push(cell);
    this.tidy(group.kind);
  }

  /** Begin a picture. */
  begin(): void { for (const { mesh } of this.groups) mesh.used = 0; }

  /** Add what draws the players of this picture. */
  collect(out: THREE.Object3D[]): void { for (const { mesh } of this.groups) if (mesh.used > 0) out.push(mesh); }

  /** Begin a pass that draws shadows, or `trace`. */
  beginShadow(): void {
    this.pass++;
    this.casting.length = 0;
  }

  /** Let a player throw a shadow in this pass. */
  cast(member: Member, material: THREE.Material, coarse: boolean): void { this.take(member, member.group.shadow(material), coarse); }

  /** Draw a player in this pass with a material that knows the crowd. */
  trace(member: Member, material: THREE.Material): void { this.take(member, member.group.other(material), false); }

  private take(member: Member, mesh: CrowdMesh, coarse: boolean): void {
    const { group } = member;
    if (group.pass !== this.pass) {
      group.pass = this.pass;
      mesh.used = 0;
      this.casting.push(mesh);
    }
    member.draw(mesh, coarse);
  }

  /** Meshes of this pass. They hold until the next one. */
  get casters(): readonly THREE.Object3D[] { return this.casting; }

  has(group: Group): boolean { return this.groups.includes(group); }

  /** Free the groups without players. One of each kind stays for the next player. */
  tidy(kind: Kind): void {
    const empty = this.groups.filter(group => group.kind === kind && group.free.length === group.room);
    for (const group of empty.slice(1)) this.drop(group);
  }

  private drop(group: Group): void {
    group.dispose();
    this.groups.splice(this.groups.indexOf(group), 1);
  }

  /** Free everything. All players have left, or the graphics card has lost them. */
  clear(): void { for (const group of [...this.groups]) this.drop(group); }
}
