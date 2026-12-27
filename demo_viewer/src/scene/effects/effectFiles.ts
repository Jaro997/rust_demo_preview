import * as THREE from 'three';
import { localTexture } from '../localMaterial.ts';
import { parseLocalTexture, type TextureUse } from '../localFiles.ts';
import { LOAD_PRIORITY, type LoadPriority } from '../loadQueue.ts';
import { parseEffectFile, type EffectFile, type ParticleLook } from './effectFile.ts';
import { PAINT, paintOf, paintValues, picturesOf, type PaintValues } from './particleLook.ts';
import { solidGeometry, solidMaterial } from './solidDraw.ts';

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_TEXTURE_BYTES = 8 * 1024 * 1024;
/** Longer side of the pictures in pixels, at the usual size of the textures. */
const TEXTURE_LIMIT = 512;

/** Where the files come from. `LocalModels` is one. */
export interface EffectSource { file(path: string, maximum: number, priority: LoadPriority): Promise<ArrayBuffer> }

/** A look and how it is painted. */
export interface Paint {
  readonly look: ParticleLook | null;
  readonly paint: number;
  readonly values: PaintValues;
  /** Place in the list of all paints. */
  readonly index: number;
  /** Its pictures are on the graphics card. */
  ready: boolean;
}

/** A mesh with its material. */
export interface SolidAsset { readonly geometry: THREE.BufferGeometry; readonly material: THREE.ShaderMaterial; readonly paint: number; ready: boolean }

/** An effect whose file is there. Its pictures can follow later. */
export interface LoadedEffect {
  readonly file: EffectFile;
  /** One for each look; null for one that the viewer does not draw. */
  readonly paints: readonly (Paint | null)[];
  /** For each system its meshes, or null when it has none. */
  readonly solids: readonly (readonly SolidAsset[] | null)[];
  readonly bodies: readonly (SolidAsset | null)[];
}

/** Effects, their pictures, and their looks, each loaded once. A replay uses few of
 * them, so they stay. */
export class EffectFiles {
  /** What the shader needs for each paint, by its index. */
  readonly values: PaintValues[] = [];
  /** Draws a light that is only a glow. */
  readonly lamp: Paint;
  private readonly source: EffectSource;
  private readonly upload: (texture: THREE.Texture) => Promise<void> | undefined | void;
  private readonly changed: () => void;
  private readonly effects = new Map<string, LoadedEffect | null>();
  private readonly paints = new Map<string, Paint>();
  private readonly pictures = new Map<string, Promise<THREE.Texture>>();
  private readonly solids = new Map<string, SolidAsset>();
  private limit = TEXTURE_LIMIT;
  private disposed = false;

  /** `upload` hands a picture to the graphics card, and `changed` runs when something
   * has arrived. */
  constructor(source: EffectSource, upload: (texture: THREE.Texture) => Promise<void> | undefined | void, changed: () => void) {
    this.source = source;
    this.upload = upload;
    this.changed = changed;
    this.lamp = this.add('lamp', null, PAINT.lamp);
    this.lamp.ready = true;
  }

  /** An effect by its prefab id or path: undefined while it loads, and null when the
   * game has nothing to show for it. */
  get(name: string, priority: LoadPriority): LoadedEffect | null | undefined {
    const known = this.effects.get(name);
    if (known !== undefined || this.effects.has(name)) return known;
    this.effects.set(name, undefined as unknown as null);
    void this.load(name, priority).then(effect => { this.effects.set(name, effect); }, () => { this.effects.set(name, null); }).finally(() => { if (!this.disposed) this.changed(); });
    return undefined;
  }

  private async load(name: string, priority: LoadPriority): Promise<LoadedEffect | null> {
    const path = name.split('/').map(encodeURIComponent).join('/');
    const file = parseEffectFile(new TextDecoder().decode(await this.source.file(`effect/${path}`, MAX_FILE_BYTES, priority)));
    if (this.disposed) return null;
    // What is off shows only when a flag or the code of the game can turn it on.
    const canShow = ({ active }: { readonly active: boolean }): boolean => active || (file.switches ?? file.health) !== undefined;
    const used = new Set<number>();
    for (const system of file.systems) {
      const { look, meshes, draw } = system;
      if (canShow(system) && look !== null && draw.mode < 5 && !meshes?.length) used.add(look);
    }
    for (const { look } of file.streaks) if (look !== null) used.add(look);
    if (file.mark) used.add(file.mark.look);
    const paints = file.looks.map((look, index) => used.has(index) ? this.paint(look, index === file.mark?.look, priority) : null);
    const solid = (mesh: number, look: number | null): SolidAsset | null => look === null ? null : this.solid(file, mesh, file.looks[look], priority);
    return {
      file, paints,
      solids: file.systems.map(system => {
        const { draw, look, meshes } = system;
        if (!canShow(system) || draw.mode !== 4 || !meshes?.length) return null;
        const assets = meshes.map(mesh => solid(mesh, look)).filter(asset => asset !== null);
        return assets.length ? assets : null;
      }),
      bodies: file.bodies.map(({ mesh, look }) => solid(mesh, look)),
    };
  }

  private paint(look: ParticleLook, flat: boolean, priority: LoadPriority): Paint | null {
    const paint = flat ? PAINT.flat : paintOf(look);
    if (paint === null) return null;
    const key = `${paint} ${JSON.stringify(look)}`, known = this.paints.get(key);
    if (known) return known;
    const entry = this.add(key, look, paint);
    void this.allOf(picturesOf(look), priority).then(pictures => {
      if (!pictures) return;
      const { values } = entry, [map, ...rest] = pictures;
      if (map) values.map = map;
      if (paint === PAINT.smoke) {
        const below = rest.pop(), above = rest.pop(), glow = rest.pop();
        if (above) values.lightAbove = above;
        if (below) values.lightBelow = below;
        if (glow) values.glowMap = glow;
      }
      entry.ready = true;
      this.changed();
    });
    return entry;
  }

  private add(key: string, look: ParticleLook | null, paint: number): Paint {
    const entry: Paint = { look, paint, values: paintValues(paint, look), index: this.values.length, ready: false };
    this.values.push(entry.values);
    this.paints.set(key, entry);
    return entry;
  }

  private solid(file: EffectFile, mesh: number, look: ParticleLook, priority: LoadPriority): SolidAsset | null {
    const paint = paintOf(look);
    if (paint === null) return null;
    const shape = file.solids[mesh], key = `${JSON.stringify(look)} ${JSON.stringify(shape.positions)}`, known = this.solids.get(key);
    if (known) return known;
    const asset: SolidAsset = { geometry: solidGeometry(shape), material: solidMaterial(paint, look), paint, ready: false };
    this.solids.set(key, asset);
    // A mesh has only its colours.
    void this.allOf(picturesOf(look).slice(0, 1), priority).then(pictures => {
      if (!pictures) return;
      if (pictures[0]) asset.material.uniforms.map.value = pictures[0];
      asset.ready = true;
      this.changed();
    });
    return asset;
  }

  /** Load the pictures of a look. One that fails leaves its place empty, and without
   * the first one there is nothing to show. */
  private async allOf(uses: readonly TextureUse[], priority: LoadPriority): Promise<(THREE.Texture | null)[] | null> {
    const pictures = await Promise.all(uses.map(use => this.picture(use.id, priority).catch(() => null)));
    return this.disposed || (uses.length && !pictures[0]) ? null : pictures;
  }

  private picture(id: string, priority: LoadPriority): Promise<THREE.Texture> {
    let picture = this.pictures.get(id);
    if (!picture) this.pictures.set(id, picture = (async () => {
      const texture = await this.loadPicture(id, priority);
      texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
      await this.upload(texture);
      return texture;
    })());
    return picture;
  }

  private async loadPicture(id: string, priority: LoadPriority): Promise<THREE.CompressedTexture> {
    return localTexture(parseLocalTexture(await this.source.file(`texture/${id}?limit=${this.limit}`, MAX_TEXTURE_BYTES, priority)));
  }

  /** Sides of the pictures against the usual ones. Each picture shows until the new one
   * is here, and then takes its contents, because many paints hold it. */
  setTextureShare(share: number): void {
    const limit = TEXTURE_LIMIT * share;
    if (limit === this.limit) return;
    this.limit = limit;
    for (const [id, picture] of this.pictures) void picture.then(async texture => {
      const next = await this.loadPicture(id, LOAD_PRIORITY.decor);
      if (this.disposed || limit !== this.limit) return;
      texture.dispose();
      texture.image = next.image;
      texture.mipmaps = next.mipmaps;
      texture.needsUpdate = true;
      await this.upload(texture);
      this.changed();
    }).catch(() => { /* It keeps what it has. */ });
  }

  dispose(): void {
    this.disposed = true;
    for (const picture of this.pictures.values()) void picture.then(texture => texture.dispose(), () => {});
    for (const { geometry, material } of this.solids.values()) {
      geometry.dispose();
      material.dispose();
    }
  }
}
