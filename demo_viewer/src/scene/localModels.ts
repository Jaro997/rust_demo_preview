import * as THREE from 'three';
import { parseMotion, type DoorMotion } from './doors.ts';
import { setDrawOrder } from './drawOrder.ts';
import { boundingSphere } from './geometryMath.ts';
import { parseLocalModel, parseLocalTexture, type LocalModel, type LocalPart, type Look, type TextureUse } from './localFiles.ts';
import { disposeLocalMaterial, localMaterial, localTexture, shareTexture, type LocalMaterial } from './localMaterial.ts';
import { LOAD_PRIORITY, type LoadPriority } from './loadQueue.ts';
import { flatGroup, type ModelLevel, type ModelPart } from './modelParts.ts';
import { RefPool } from './sharedResources.ts';
import { parseSkin, skinLooks, type Skin, type SkinMaterials } from './skins.ts';
import { parsePrefabScene, type PrefabScene } from './world/sceneFile.ts';
import type { Vec3 } from '../replay/types.ts';

/** Largest model file that the page accepts. */
const MAX_MODEL_BYTES = 256 * 1024 * 1024;
/** A texture of 4096 pixels with 16 bytes per block and its mips. */
const MAX_TEXTURE_BYTES = 24 * 1024 * 1024;
/** Largest file that says what a prefab consists of. */
const MAX_SCENE_BYTES = 16 * 1024 * 1024;
/** Longer side of a loaded texture, in pixels. The downloaded models have
 * textures of the same size. */
export const LOCAL_TEXTURE_LIMIT = 512;
/** The same for the pictures of skins, which often hold fine drawings and text. The
 * further steps keep the memory in bounds when very many skins are on show. */
const SKIN_TEXTURE_LIMITS: readonly { readonly bytes: number; readonly picture: number; readonly detail: number }[] = [
  { bytes: 256 * 1024 * 1024, picture: 1024, detail: 512 },
  { bytes: 512 * 1024 * 1024, picture: 512, detail: 256 },
  { bytes: Infinity, picture: 256, detail: 128 },
];
/** Largest side that any texture gets, whatever the settings say. */
const MAX_TEXTURE_LIMIT = 2048;
/** With more than this in memory, further textures get half the size, and a quarter
 * with twice as much. */
const TEXTURE_BUDGET = 1536 * 1024 * 1024;
/** Memory of textures that nobody shows at the moment. A camera that flies over a map
 * leaves things and comes back to them, and a texture costs more to bring than to keep. */
const IDLE_TEXTURE_BYTES = 384 * 1024 * 1024;
/** First letters of the names of textures that belong to a skin. */
const SKIN_TEXTURE = /^[kw]/;
/** Largest description of a skin. */
const MAX_SKIN_BYTES = 1024 * 1024;
const MAX_MOTION_BYTES = 16 * 1024 * 1024;

/** A model that is ready to draw. */
export interface LoadedModel {
  readonly root: THREE.Group;
  readonly min: Vec3;
  readonly max: Vec3;
  readonly levels: readonly ModelLevel[];
  /** Memory of geometry and textures, counting shared textures for every user. */
  readonly bytes: number;
  /** Give back the shared materials. The geometry belongs to the caller. */
  release(): void;
}

/** The geometry of a far stand-in: positions, normals, and one colour per vertex. */
export interface ShellModel {
  /** One geometry for each detail level, finest first. They share their buffers. */
  readonly geometries: readonly THREE.BufferGeometry[];
  readonly levels: readonly ModelLevel[];
}

/** Fetches files below a given size, the most urgent one first. */
export interface FileSource {
  /** Fails without a request when `needed` says no as soon as the file has its turn. */
  fetch(url: URL, maximum: number, priority: LoadPriority, needed?: () => boolean): Promise<Uint8Array<ArrayBuffer>>;
  /** Make a waiting file at least this urgent. */
  raise(url: URL, priority: LoadPriority): void;
}

/** A model that is loading. */
interface Request {
  priority: LoadPriority;
  /** Its files, which become more urgent together with it. */
  readonly files: URL[];
}

/** A shared material. `ready` settles when the first picture can use it. */
export interface Surface { readonly material: THREE.Material; readonly ready: Promise<void>; release(): void }

/** Longer sides of the textures of a material, in pixels. */
export interface TextureLimits { readonly base: number; readonly details: number }

interface PooledTexture {
  readonly loaded: Promise<THREE.CompressedTexture>;
  readonly skin: boolean;
  /** Its size setting, and the longest side that it was asked for with. */
  readonly share: number;
  readonly limit: number;
  /** How often the graphics card had been lost by then. */
  readonly losses: number;
  /** Its longest side, as soon as it is known. */
  side: number;
  bytes: number;
  /** Memory that it takes at most. Without end when it could not be loaded. */
  most: number;
  resting: boolean;
  dropped: boolean;
}

interface PooledMaterial extends LocalMaterial {
  /** Settles when the first picture can use the material. */
  readonly ready: Promise<void>;
  bytes: number;
  readonly held: string[];
  dropped: boolean;
  /** It belongs to a player. */
  readonly worn: boolean;
  /** Load its textures again after their sizes have changed. Settles when all are here. */
  refill(priority: LoadPriority): Promise<void>;
}

/** Whether the server gives the same picture for `limit` as it gave for `asked`, where the
 * longest side had `side` pixels. It leaves out what is too large, and a much smaller
 * texture has nothing finer. */
export const samePicture = (side: number, asked: number, limit: number): boolean => limit > asked ? side * 2 <= asked : side <= limit;

const NO_PIXELS = new Uint8Array(0);

/** Give back the memory of pixels that the graphics card has. After a lost card the
 * renderer finds nothing to send, and `restore` loads the texture again. */
function forgetPixels(texture: THREE.CompressedTexture): void {
  texture.source.dataReady = false;
  for (const mip of texture.mipmaps as { data: Uint8Array }[]) mip.data = NO_PIXELS;
}

function levelGeometries(part: LocalPart): THREE.BufferGeometry[] {
  const attributes: Record<string, THREE.BufferAttribute> = {
    position: new THREE.BufferAttribute(part.position, 3),
    normal: new THREE.BufferAttribute(part.normal, 4, true),
    uv: new THREE.BufferAttribute(part.uv, 2),
  };
  if (part.uv1) attributes.uv1 = new THREE.BufferAttribute(part.uv1, 2);
  if (part.color) attributes.color = new THREE.BufferAttribute(part.color, 4, true);
  if (part.paint) attributes.paint = new THREE.BufferAttribute(part.paint, 4, true);
  const index = new THREE.BufferAttribute(part.index, 1);
  const sphere = boundingSphere(part.position);
  return part.levels.map(([first, count]) => {
    const geometry = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(attributes)) geometry.setAttribute(name, attribute);
    geometry.setIndex(index);
    geometry.setDrawRange(first, count);
    geometry.boundingSphere = sphere;
    return geometry;
  });
}

/** Models that the launcher reads from an installed game. Materials and textures
 * are shared between models. */
export class LocalModels {
  private readonly baseUrl: URL;
  private readonly files: FileSource;
  private readonly requests = new Map<string, Request>();
  private readonly motions = new Map<string, Promise<DoorMotion>>();
  private readonly changed: () => void;
  /** Textures that are on their way. */
  private readonly textureUrls = new Map<string, URL>();
  /** How urgent they are, with the texture once only its upload is left. */
  private readonly arriving = new Map<URL, { priority: LoadPriority; texture?: THREE.Texture }>();
  private readonly prepare: (texture: THREE.Texture, priority: LoadPriority) => Promise<void> | undefined | void;
  private readonly textures = new RefPool<PooledTexture>(texture => {
    texture.dropped = true;
    void texture.loaded.then(loaded => loaded.dispose(), () => {});
  }, {
    most: IDLE_TEXTURE_BYTES,
    // Nobody comes back to a texture of another size setting.
    size: ({ bytes, most, share }) => most === Infinity || share !== this.share ? Infinity : bytes || most,
    // Only the textures on show decide how fine the next ones are.
    rest: (texture, resting) => {
      texture.resting = resting;
      this.count(texture, resting ? -1 : 1);
    },
  });
  /** Descriptions of the skins that were asked for. They are small. */
  private readonly skins = new Map<string, Promise<Skin | undefined>>();
  /** Memory of the textures of skins on show, and of all on show. */
  private skinBytes = 0;
  private textureBytes = 0;
  /** Sides of the textures against the usual ones. */
  private share = 1;
  /** How often the graphics card was lost, and with it all textures. */
  private losses = 0;
  private readonly materials = new RefPool<PooledMaterial>(entry => {
    entry.dropped = true;
    disposeLocalMaterial(entry);
    for (const id of entry.held) this.textures.release(id);
  });

  /** `changed` runs when a texture arrives after its model was shown. Nothing uses a
   * texture before the result of `prepare` has resolved. */
  constructor(baseUrl: URL, files: FileSource, changed: () => void = () => {}, prepare: (texture: THREE.Texture, priority: LoadPriority) => Promise<void> | undefined | void = () => {}) {
    this.baseUrl = baseUrl;
    this.files = files;
    this.changed = changed;
    this.prepare = prepare;
  }

  get usage(): Readonly<{ textures: number; materials: number; skinBytes: number; textureBytes: number }> {
    return { textures: this.textures.size, materials: this.materials.size, skinBytes: this.skinBytes, textureBytes: this.textureBytes };
  }

  /** Give all materials larger or smaller textures: players first, then the materials in
   * `shown`. They keep the old ones until the new ones are here. Settles when all are. */
  async setTextureShare(share: number, shown: ReadonlySet<THREE.Material> = new Set()): Promise<void> {
    if (share === this.share) return;
    this.share = share;
    this.textures.clearResting(texture => texture.share !== share);
    await this.refill(shown);
  }

  /** Load all textures again after the graphics card has lost them. */
  async restore(): Promise<void> {
    this.losses++;
    this.textures.clearResting(() => true);
    await this.refill();
  }

  private async refill(shown: ReadonlySet<THREE.Material> = new Set()): Promise<void> {
    // Only textures that stay count for the budgets. The old ones leave soon.
    this.skinBytes = this.textureBytes = 0;
    for (const texture of this.textures.values()) if (!texture.resting) this.count(texture, 1);
    const { people, shown: visible, ahead } = LOAD_PRIORITY;
    const waiting = [...this.materials.values()].map(entry => ({ entry, priority: entry.worn ? people : shown.has(entry.material) ? visible : ahead }));
    waiting.sort((a, b) => a.priority - b.priority);
    await Promise.all(waiting.map(({ entry, priority }) => entry.refill(priority)));
  }

  /** Make a loading model at least this urgent. */
  raise(name: string, priority: LoadPriority): void {
    const request = this.requests.get(name);
    if (!request || request.priority <= priority) return;
    request.priority = priority;
    for (const url of request.files) this.raiseFile(url, priority);
  }

  /** Make the description of a skin at least this urgent. */
  raiseSkin(skinId: string, priority: LoadPriority): void {
    this.files.raise(new URL(`skin/${skinId}`, this.baseUrl), priority);
  }

  private raiseFile(url: URL, priority: LoadPriority): void {
    this.files.raise(url, priority);
    const arriving = this.arriving.get(url);
    if (!arriving || arriving.priority <= priority) return;
    arriving.priority = priority;
    if (arriving.texture) void this.prepare(arriving.texture, priority);
  }

  /** Load a model with the textures that its first picture needs. Models with another
   * `use` do not share their materials. */
  async load(name: string, priority: LoadPriority, use = ''): Promise<LoadedModel> {
    const url = this.modelUrl(name);
    const request: Request = { priority, files: [url] };
    this.requests.set(name, request);
    try {
      const file = await this.files.fetch(url, MAX_MODEL_BYTES, priority);
      return await this.build(parseLocalModel(file.buffer), request, use);
    } finally {
      this.requests.delete(name);
    }
  }

  /** A file that belongs to neither models nor textures. */
  async file(path: string, maximum: number, priority: LoadPriority): Promise<ArrayBuffer> {
    return (await this.files.fetch(new URL(path, this.baseUrl), maximum, priority)).buffer;
  }

  /** Share a material by its key. `build` makes it for the first user. */
  surface(key: string, build: () => LocalMaterial, priority: LoadPriority, limits: TextureLimits): Surface {
    const { material, ready } = this.materials.acquire(key, () => this.fill(build(), key, priority, [], limits));
    let released = false;
    return { material, ready, release: () => {
      if (released) return;
      released = true;
      this.materials.release(key);
    } };
  }

  /** What the game knows about a skin, or undefined for one that it does not know. */
  skin(skinId: string, priority: LoadPriority): Promise<Skin | undefined> {
    const url = new URL(`skin/${skinId}`, this.baseUrl);
    let skin = this.skins.get(skinId);
    if (skin) this.files.raise(url, priority);
    else this.skins.set(skinId, skin = this.files.fetch(url, MAX_SKIN_BYTES, priority).then(parseSkin).catch(() => undefined));
    return skin;
  }

  /** The materials that a skin puts in the place of those with these GUIDs. A name
   * lets `raise` find the request. Undefined when the game does not know the skin. */
  async skinMaterials(skinId: string, materialIds: readonly string[], priority: LoadPriority, name = `skin:${skinId}`, use = ''): Promise<SkinMaterials | undefined> {
    const request: Request = { priority, files: [new URL(`skin/${skinId}`, this.baseUrl)] };
    this.requests.set(name, request);
    const held: string[] = [];
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      for (const key of held) this.materials.release(key);
    };
    try {
      const skin = await this.skin(skinId, priority);
      if (!skin) return undefined;
      const { item, redirect } = skin;
      const pooled = skinLooks(skin, materialIds).map(look => look && this.holdMaterial(look, request, held, use));
      await Promise.all(pooled.map(material => material?.ready));
      const bytes = pooled.reduce((sum, material) => sum + (material?.bytes ?? 0), 0);
      return { item, materials: pooled.map(material => material && material.material), ...(redirect && { redirect }), bytes, release };
    } catch (error) {
      release();
      throw error;
    } finally {
      if (this.requests.get(name) === request) this.requests.delete(name);
    }
  }

  /** What a prefab of the map consists of. */
  async prefabScene(prefabId: number, priority: LoadPriority): Promise<PrefabScene> {
    const file = await this.files.fetch(new URL(`scene/${prefabId}`, this.baseUrl), MAX_SCENE_BYTES, priority);
    return parsePrefabScene(file.buffer);
  }

  /** Load the stand-in of a prefab without the levels finer than number `finest`. */
  async shell(name: string, finest: number, priority: LoadPriority): Promise<ShellModel> {
    const url = this.modelUrl(name);
    if (finest > 0) url.searchParams.set('level', String(finest));
    const { parts, levels } = parseLocalModel((await this.files.fetch(url, MAX_MODEL_BYTES, priority)).buffer);
    if (parts.length !== 1) throw new Error('invalid local shell');
    const geometries = levelGeometries(parts[0]);
    for (const geometry of geometries) geometry.deleteAttribute('uv');
    return { geometries, levels };
  }

  private modelUrl(name: string): URL { return this.pathUrl('model', name); }

  private pathUrl(kind: string, name: string): URL {
    return new URL(`${kind}/${name.split('/').map(encodeURIComponent).join('/')}`, this.baseUrl);
  }

  /** How the door in a prefab moves, and where other entities hang on it. */
  motion(name: string, priority: LoadPriority): Promise<DoorMotion> {
    let motion = this.motions.get(name);
    if (!motion) this.motions.set(name, motion = this.files.fetch(this.pathUrl('motion', name), MAX_MOTION_BYTES, priority).then(parseMotion));
    return motion;
  }

  private async build(model: LocalModel, request: Request, use: string): Promise<LoadedModel> {
    const keys: string[] = [];
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      for (const key of keys) this.materials.release(key);
    };
    try {
      const materials = model.materials.map(look => this.holdMaterial(look, request, keys, use));
      await Promise.all(materials.map(material => material.ready));
      const white = new THREE.Color(0xffffff);
      const parts = model.parts.map((part): ModelPart => {
        const levels = levelGeometries(part);
        return { geometry: levels[0], levels, material: materials[part.material].material, color: white, materialId: model.materialIds[part.material] };
      });
      const bytes = materials.reduce((sum, material) => sum + material.bytes, model.bytes);
      return { root: flatGroup(parts), min: model.min, max: model.max, levels: model.levels, bytes, release };
    } catch (error) {
      release();
      throw error;
    }
  }

  /** Take one use of the material with this look. Its key goes to `held`. */
  private holdMaterial(look: Look, request: Request, held: string[], use = ''): PooledMaterial {
    const key = use + JSON.stringify(look);
    held.push(key);
    const material = this.materials.acquire(key, () => this.createMaterial(look, key, request.priority));
    // Another model may have asked for these textures less urgently.
    for (const { id } of material.base) {
      const url = this.textureUrls.get(this.textureName(id));
      if (!url) continue;
      request.files.push(url);
      this.raiseFile(url, request.priority);
    }
    return material;
  }

  private createMaterial(look: Look, key: string, priority: LoadPriority): PooledMaterial {
    return this.fill(localMaterial(look), key, priority, [look.map, look.emissionMap]);
  }

  private textureName(id: string, limit?: number): string { return `${id}@${limit ?? ''}x${this.share} ${this.losses}`; }

  /** Load the textures of a new material. */
  private fill(built: LocalMaterial, key: string, priority: LoadPriority, pictures: readonly (TextureUse | null | undefined)[], limits?: TextureLimits): PooledMaterial {
    setDrawOrder(built.material, key);
    /** What the material shows now for each use. */
    const shown = new Map<TextureUse, { readonly name: string; readonly bytes: number; readonly from: PooledTexture }>();
    /** Textures that did not come. They are held so that nothing asks again. */
    const failed: string[] = [];
    let round = 0;
    /** Settles with the textures of the base in this round. */
    let current = Promise.resolve();
    const load = async (use: TextureUse, limit: number | undefined, urgency: LoadPriority, of: number): Promise<void> => {
      // A material that nothing uses any more must not take new textures.
      if (entry.dropped || of !== round) return;
      const name = this.textureName(use.id, limit), before = shown.get(use);
      if (before?.name === name) return;
      entry.held.push(name);
      const from = this.textures.acquire(name, () => this.startTexture(name, use.id, pictures.includes(use), urgency, limit, before?.from));
      const texture = await from.loaded.catch((error: unknown) => {
        if (of === round) failed.push(name);
        else this.letGo(entry, name);
        throw error;
      });
      if (entry.dropped) return;
      if (of !== round) { this.letGo(entry, name); return; }
      const { bytes } = from;
      entry.bytes += bytes - (before?.bytes ?? 0);
      built.set(use, texture);
      shown.set(use, { name, bytes, from });
      if (before) this.letGo(entry, before.name);
    };
    const start = (first: LoadPriority): { ready: Promise<void>; all: Promise<void> } => {
      const of = ++round;
      for (const name of failed.splice(0)) this.letGo(entry, name);
      const ready = Promise.all(built.base.map(use => load(use, limits?.base, first, of))).then(() => {});
      current = ready;
      // The detail textures wait for the base, and a model draws without them.
      const later = first === LOAD_PRIORITY.people ? LOAD_PRIORITY.peopleDetails : Math.max(first, LOAD_PRIORITY.details) as LoadPriority;
      const all = ready.then(() => Promise.allSettled(built.details.map(use => load(use, limits?.details, later, of)))).then(this.changed, () => { /* it keeps what it has */ });
      return { ready, all };
    };
    /** A size that changes while the first textures load must not leave the material bare. */
    const newest = async (): Promise<void> => {
      for (let of = 0; of !== round;) {
        of = round;
        await current.catch((error: unknown) => { if (of === round) throw error; });
      }
    };
    const refill = (urgency: LoadPriority): Promise<void> => start(urgency).all;
    const entry: PooledMaterial = { ...built, ready: Promise.resolve(), bytes: 0, held: [], dropped: false, worn: priority === LOAD_PRIORITY.people, refill };
    start(priority);
    return Object.assign(entry, { ready: newest() });
  }

  /** Give back one texture that a material held. */
  private letGo({ held }: PooledMaterial, name: string): void {
    held.splice(held.indexOf(name), 1);
    this.textures.release(name);
  }

  /** Textures of another size setting, or from before a loss, leave soon. */
  private stays({ share, losses }: Pick<PooledTexture, 'share' | 'losses'>): boolean { return share === this.share && losses === this.losses; }

  private count(texture: Pick<PooledTexture, 'bytes' | 'skin' | 'share' | 'losses'>, sign: 1 | -1): void {
    if (!this.stays(texture)) return;
    const { bytes, skin } = texture;
    this.textureBytes += sign * bytes;
    if (skin) this.skinBytes += sign * bytes;
  }

  /** `from` is the same picture in another size. */
  private startTexture(name: string, id: string, picture: boolean, priority: LoadPriority, wanted?: number, from?: PooledTexture): PooledTexture {
    const skin = SKIN_TEXTURE.test(id);
    const step = SKIN_TEXTURE_LIMITS.find(({ bytes }) => this.skinBytes < bytes)!;
    const usual = wanted ?? (!skin ? LOCAL_TEXTURE_LIMIT : picture ? step.picture : step.detail);
    const crowded = this.textureBytes < TEXTURE_BUDGET ? 1 : this.textureBytes < TEXTURE_BUDGET * 2 ? 2 : 4;
    const limit = Math.min(MAX_TEXTURE_LIMIT, usual * this.share / (this.share > 0.5 ? crowded : 1));
    const url = new URL(`texture/${id}?limit=${limit}`, this.baseUrl);
    this.textureUrls.set(name, url);
    const arriving: { priority: LoadPriority; texture?: THREE.Texture } = { priority };
    this.arriving.set(url, arriving);
    // One byte for each pixel, and a third more for the mips.
    const entry: Omit<PooledTexture, 'loaded'> = { skin, share: this.share, losses: this.losses, side: 0, limit, bytes: 0, most: limit * limit * 4 / 3, resting: false, dropped: false };
    const load = async (): Promise<THREE.CompressedTexture> => {
      try {
        let texture: THREE.CompressedTexture;
        if (from && from.side > 0 && from.losses === this.losses && samePicture(from.side, from.limit, limit)) {
          // Both share the memory on the graphics card.
          entry.side = from.side;
          entry.bytes = from.bytes;
          texture = shareTexture(await from.loaded);
        } else {
          const file = parseLocalTexture((await this.files.fetch(url, MAX_TEXTURE_BYTES, priority, () => this.stays(entry))).buffer);
          entry.side = Math.max(file.mips[0].width, file.mips[0].height);
          entry.bytes = file.mips.reduce((sum, { data }) => sum + data.byteLength, 0);
          texture = localTexture(file);
        }
        if (!entry.dropped && !entry.resting) this.count(entry, 1);
        arriving.texture = texture;
        const upload = this.prepare(texture, arriving.priority);
        if (upload) {
          await upload;
          forgetPixels(texture);
        }
        return texture;
      } finally {
        this.arriving.delete(url);
        if (this.textureUrls.get(name) === url) this.textureUrls.delete(name);
      }
    };
    const loaded = load();
    // The next user tries again.
    loaded.catch(() => { entry.most = Infinity; });
    return Object.assign(entry, { loaded });
  }
}
