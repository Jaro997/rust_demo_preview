import * as THREE from 'three';
import type { TerrainData } from '../replay/types.ts';
import type { GroundData } from '../replay/groundTypes.ts';
import type { AirTextures } from './world/airTextures.ts';
import type { CullView } from './cullView.ts';
import { GrassLayer, type Clearing } from './world/grass.ts';
import type { Footprints } from './world/grassMask.ts';
import { groundHeightAt, groundMaps, mapUniforms, type GroundMaps, type MapUniforms } from './world/groundMaps.ts';
import { groundMaterial, plainGround, type GroundLook } from './world/groundMaterial.ts';
import { GroundPatches } from './world/groundPatches.ts';
import { builtinGroundTextures, loadGroundTextures, loadWaterTextures, type GroundTextures, type WaterTextures } from './world/groundTextures.ts';
import { Water, type WaterQuality } from './world/water.ts';

const GRAY_TERRAIN_HEX = 0x1b1c1e;
const WIRE_HEX = 0x2e3237;
/** The ground hides less than it costs, so everything solid comes before it. */
const GROUND_ORDER = 100;

export interface TerrainOptions { visible: boolean; material: 'surface' | 'gray'; wireframe: boolean }

interface Materials {
  color: THREE.MeshStandardMaterial;
  gray: THREE.MeshStandardMaterial;
  line: THREE.MeshBasicMaterial;
}

interface Terrain {
  ground: GroundData;
  maps: GroundMaps;
  patches: GroundPatches;
  surface: THREE.Mesh;
  wire: THREE.Mesh;
}

// Apply terrain visibility/material/wireframe gating.
export function applyTerrainOptions(
  terrain: Pick<Terrain, 'surface' | 'wire'> & Pick<Materials, 'color' | 'gray'> & { water: { visible: boolean } },
  options: TerrainOptions,
): void {
  terrain.surface.visible = options.visible;
  terrain.surface.material = options.material === 'surface' ? terrain.color : terrain.gray;
  terrain.wire.visible = options.visible && options.wireframe;
  terrain.water.visible = options.visible && options.material === 'surface';
}

/** The ground of the map with its water and grass. */
export class TerrainLayer {
  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly frameCenter: (center: THREE.Vector3) => void;
  private readonly changed: () => void;
  private terrain?: Terrain;
  private generation = 0;
  private disposed = false;
  private optionsValue: TerrainOptions = { visible: true, material: 'surface', wireframe: false };
  private textures?: GroundTextures;
  private waterTextures?: WaterTextures;
  private textureRequest = new AbortController();
  private textureShare = 1;
  private readonly look: GroundLook;
  private readonly uniforms = mapUniforms();
  private readonly eye = new THREE.Vector3();
  private readonly materials: Materials;
  private readonly water: Water;
  /** The shaders of the ground and of the water are built. */
  private readonly ready: Promise<unknown>;
  /** Only there while it is wanted, since it takes memory. */
  private grass: GrassLayer | undefined;
  private grassFactor = 1;

  /** `changed` runs when the ground looks different although nobody called. `build`
   * builds the shaders of an object while the page goes on. */
  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer, air: AirTextures, frameCenter: (center: THREE.Vector3) => void, changed: () => void, build: (object: THREE.Object3D) => Promise<unknown>) {
    this.scene = scene;
    this.renderer = renderer;
    this.frameCenter = frameCenter;
    this.changed = changed;
    this.look = { groundLayers: { value: null }, roadColors: { value: null }, roadShapes: { value: null }, railPaint: { value: 1 }, airNoise: air.noise };
    this.materials = this.makeMaterials();
    this.water = new Water(scene, this.uniforms, air);
    // The driver needs a second for these. It starts while the map is still loading.
    const group = new THREE.Group(), shape = new THREE.PlaneGeometry();
    group.add(new THREE.Mesh(shape, this.materials.color), new THREE.Mesh(shape, this.water.material));
    for (const child of group.children) child.receiveShadow = true;
    this.ready = build(group);
    this.grass = new GrassLayer(scene);
  }

  private makeMaterials(): Materials {
    const eye = { patchEye: { value: this.eye } };
    const color = groundMaterial(this.uniforms, this.look, eye);
    const offset = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, roughness: 1, metalness: 0 };
    // sRGB gray to match the sRGB scene background.
    const gray = new THREE.MeshStandardMaterial({ color: new THREE.Color().setHex(GRAY_TERRAIN_HEX, THREE.SRGBColorSpace), ...offset });
    // Declare the hex as linear so the wireframe stays light. An sRGB color
    // would be converted to linear and render darker.
    const line = new THREE.MeshBasicMaterial({ color: new THREE.Color().setHex(WIRE_HEX, THREE.LinearSRGBColorSpace), wireframe: true, toneMapped: false, fog: false });
    for (const material of [gray, line]) plainGround(this.uniforms, eye, material);
    return { color, gray, line };
  }

  get options(): TerrainOptions { return this.optionsValue; }

  /** The ground can be seen in its own colours. */
  get natural(): boolean { return this.optionsValue.visible && this.optionsValue.material === 'surface'; }

  /** Show another terrain, or none. Resolves when it is on the graphics card. */
  async set(data: TerrainData | null): Promise<void> {
    const generation = ++this.generation;
    this.remove();
    const ground = data?.ground;
    if (!ground || this.disposed) return;
    const current = (): boolean => generation === this.generation && !this.disposed;
    this.loadTextures();
    let maps: GroundMaps;
    try {
      maps = await groundMaps(this.renderer, ground, async () => {
        await new Promise(resolve => { setTimeout(resolve, 0); });
        if (!current()) throw new Error('another terrain');
      });
      await this.ready;
      if (!current()) { maps.dispose(); return; }
    } catch (error) {
      if (!current()) return;
      throw error;
    }
    const patches = new GroundPatches(ground, this.eye);
    const mesh = (material: THREE.Material): THREE.Mesh => {
      const result = new THREE.Mesh(patches.geometry, material);
      result.name = 'ground';
      result.frustumCulled = false;
      result.matrixAutoUpdate = result.matrixWorldAutoUpdate = false;
      result.renderOrder = GROUND_ORDER;
      result.receiveShadow = true;
      result.raycast = () => {};
      return result;
    };
    for (const [name, value] of Object.entries(maps.values)) this.uniforms[name as keyof MapUniforms].value = value;
    const { color, line } = this.materials;
    const surface = mesh(color), wire = mesh(line);
    this.terrain = { ground, maps, patches, surface, wire };
    this.water.set(ground);
    this.scene.add(surface, wire);
    this.plantGrass();
    this.applyOptions();
    this.frameCenter(new THREE.Vector3(0, groundHeightAt(ground, 0, 0) ?? 0, 0));
  }

  /** Height of the shown terrain below a point, or null without terrain there. */
  heightAt(x: number, z: number): number | null {
    return this.terrain && this.optionsValue.visible ? groundHeightAt(this.terrain.ground, x, z) : null;
  }

  /** Whether a point is below the ground, shown or not. */
  covers({ x, y, z }: THREE.Vector3): boolean {
    return this.terrain !== undefined && y < (groundHeightAt(this.terrain.ground, x, z) ?? -Infinity);
  }

  setOptions(options: Partial<TerrainOptions>): void {
    this.optionsValue = { ...this.optionsValue, ...options };
    this.applyOptions();
  }

  /** Grow a share of the blades. Zero is no grass, which takes no memory. */
  setGrass(share: number): void {
    this.grass?.setDensity(share);
    const shown = share > 0;
    if (shown === (this.grass !== undefined) || this.disposed) return;
    this.grass?.dispose();
    this.grass = shown ? new GrassLayer(this.scene) : undefined;
    this.grass?.setDensity(share);
    this.grass?.setDistance(this.grassFactor);
    this.plantGrass();
    this.applyOptions();
  }

  /** How far the grass reaches, as a factor of the usual distance. */
  setGrassDistance(factor: number): void {
    this.grassFactor = factor;
    this.grass?.setDistance(factor);
  }

  setWaterQuality(quality: WaterQuality): void { this.water.setQuality(quality); }

  /** Where the next picture shows no grass: around players and under bases. */
  keepClear(places: readonly Clearing[], footprints: readonly Footprints[]): void {
    this.grass?.setClearings(places);
    this.grass?.setFootprints(...footprints);
  }

  private plantGrass(): void {
    if (!this.terrain) return;
    const { ground } = this.terrain;
    this.grass?.setGround({ ...this.uniforms, groundLayers: this.look.groundLayers, airNoise: this.look.airNoise }, (x, z) => groundHeightAt(ground, x, z));
  }

  /** Choose what the next picture shows. */
  update(camera: THREE.PerspectiveCamera, view: CullView): void {
    const { terrain } = this;
    if (!terrain || !this.optionsValue.visible) return;
    const { position } = camera;
    terrain.patches.update(position, position.y - (groundHeightAt(terrain.ground, position.x, position.z) ?? 0), view.planes);
    this.water.update();
    this.grass?.update(camera);
  }

  /** Drop the current terrain and reject any terrain that is still decoding. */
  clear(): void {
    this.generation++;
    this.remove();
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
    this.textureRequest.abort();
    this.textures?.dispose();
    for (const texture of Object.values(this.waterTextures ?? {})) texture.dispose();
    this.grass?.dispose();
    this.grass = undefined;
    this.water.dispose();
    for (const material of Object.values(this.materials)) material.dispose();
  }

  /** The built-in pictures come first, and those of the game replace them. */
  private loadTextures(): void {
    if (this.textures) return;
    const builtin = builtinGroundTextures(this.renderer);
    this.useTextures(builtin);
    void builtin.ready.then(this.changed);
    this.loadGameTextures();
  }

  /** The ones before stay until these are on the graphics card. */
  private loadGameTextures(): void {
    this.textureRequest.abort();
    this.textureRequest = new AbortController();
    const { signal } = this.textureRequest;
    void loadGroundTextures(this.renderer, signal, this.textureShare).then(game => {
      if (!game) return;
      if (signal.aborted) { game.dispose(); return; }
      const before = this.textures;
      this.useTextures(game);
      before?.dispose();
      this.changed();
    }, () => { /* The page closes, or another size is wanted. */ });
    void loadWaterTextures(this.renderer, signal, this.textureShare).then(game => {
      if (!game) return;
      if (signal.aborted) { for (const texture of Object.values(game)) texture.dispose(); return; }
      const before = this.waterTextures;
      this.waterTextures = game;
      this.water.setTextures(game);
      for (const texture of Object.values(before ?? {})) texture.dispose();
      this.changed();
    }, () => { /* The page closes, or another size is wanted. */ });
  }

  /** Sides of the pictures of the ground and the water against the usual ones. */
  setTextureShare(share: number): void {
    if (share === this.textureShare || this.disposed) return;
    this.textureShare = share;
    if (this.textures) this.loadGameTextures();
  }

  private useTextures(textures: GroundTextures): void {
    this.textures = textures;
    this.look.groundLayers.value = textures.albedo;
    this.look.roadColors.value = textures.roadAlbedo;
    this.look.roadShapes.value = textures.roadNormal;
    // With the game the track is a model.
    this.look.railPaint.value = textures.source === 'game' ? 0 : 1;
  }

  private applyOptions(): void {
    if (this.grass) this.grass.visible = this.terrain !== undefined && this.natural;
    if (this.terrain) applyTerrainOptions({ ...this.terrain, ...this.materials, water: this.water }, this.optionsValue);
  }

  private remove(): void {
    const { terrain } = this;
    if (this.grass) this.grass.visible = false;
    if (!terrain) return;
    this.terrain = undefined;
    this.scene.remove(terrain.surface, terrain.wire);
    this.water.set(null);
    terrain.patches.dispose();
    terrain.maps.dispose();
    for (const uniform of Object.values(this.uniforms)) uniform.value = null;
  }
}
