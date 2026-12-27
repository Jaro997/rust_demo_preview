import * as THREE from 'three';
import type { LoadedModel, LocalModels, Surface } from '../localModels.ts';
import { localMaterial } from '../localMaterial.ts';
import { LOAD_PRIORITY } from '../loadQueue.ts';
import { isSkin, type Skin, type SkinMaterials } from '../skins.ts';
import { modelParts } from '../modelParts.ts';
import { RefPool } from '../sharedResources.ts';
import { scopeMaterial } from './scopeMaterial.ts';
import { skinMaterial } from './skinMaterial.ts';
import type { ClipSource } from './animator.ts';
import { parseClip, parseJson, parsePart, type Character, type Clip, type Item, type Paint, type Piece, type Rig, type SkinLook, type ViewMod, type ViewRecord } from './rig.ts';
import type { Look, TextureUse } from '../localFiles.ts';

const MAX_BYTES = 64 * 1024 * 1024;
/** Players come close to the camera, so their colours are finer than those of a base. */
const LIMITS = { base: 1024, details: 512 } as const;

/** Clothes and carried things that stay when nobody has them any more. A camera that turns
 * or flies meets the same ones again and again. */
const IDLE_PARTS = 160, IDLE_MODELS = 64;

/** Keeps the materials of carried things apart from those of the world. */
const HELD = 'held|';

/** One piece of a mesh on the skeleton. */
export interface SkinnedPiece { readonly geometry: THREE.BufferGeometry; readonly paint: Paint }
/** A mesh on the skeleton, finest level first. */
export interface PartAsset { readonly levels: readonly (readonly SkinnedPiece[])[] }

/** An item with the number of its skin, which is '0' without one. */
export interface Thing { readonly name: string; readonly skin: string; /** Sights and other parts on it. */ readonly mods?: readonly Mod[] }
/** A part on a weapon. */
export interface Mod { /** Path of its prefab, without the extension. */ readonly prefab: string; /** The recording's number for the place. */ readonly socket: number }
/** What an item looks like with its skin. */
export interface Dressing { readonly item: Item | null; readonly skin: Skin | undefined; readonly skinId: string; readonly mods: readonly Mod[] }

/** A thing with users. */
export interface Lease<T> { readonly value: T; release(): void }

function pieceGeometry(piece: Piece): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  const vertices = piece.position.length / 3;
  geometry.setAttribute('position', new THREE.BufferAttribute(piece.position, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(piece.normal, 4, true));
  geometry.setAttribute('uv', new THREE.BufferAttribute(piece.uv, 2));
  if (piece.uv1) geometry.setAttribute('uv1', new THREE.BufferAttribute(piece.uv1, 2));
  // A mesh without colours counts as white. The graphics card would take black for it.
  const color = new THREE.BufferAttribute(piece.color ?? new Uint8Array(vertices * 4).fill(255), 4, true);
  geometry.setAttribute('color', color);
  geometry.setAttribute('paint', color);
  const caps = new Float32Array(vertices * 4);
  for (let i = 0; i < vertices; i++) {
    for (let k = 0; k < 2; k++) {
      caps[i * 4 + k] = (piece.uv1 ?? piece.uv)[i * 2 + k];
      caps[i * 4 + 2 + k] = (piece.uv2 ?? piece.uv)[i * 2 + k];
    }
  }
  geometry.setAttribute('capUv', new THREE.BufferAttribute(caps, 4));
  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(piece.bones, 4));
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(piece.weights, 4, true));
  geometry.setIndex(new THREE.BufferAttribute(vertices > 65535 ? piece.index : new Uint16Array(piece.index), 1));
  return geometry;
}

/** Files about players, each loaded once. Movements and descriptions are small and stay;
 * meshes and materials go with their last user. */
export class PlayerFiles {
  private readonly game: LocalModels;
  private readonly changed: () => void;
  /** Resolves when the shaders of a group are ready. */
  readonly prepare: (group: THREE.Group) => Promise<void> | undefined;
  private readonly clips = new Map<string, Clip | null>();
  private readonly items = new Map<string, Promise<Item | null>>();
  private readonly views = new Map<string, Promise<ViewRecord | null>>();
  private readonly mods = new Map<string, Promise<ViewMod | null>>();
  private readonly looks = new Map<string, Promise<Character>>();
  private readonly parts = new RefPool<Promise<PartAsset>>(part => {
    void part.then(({ levels }) => { for (const { geometry } of levels.flat()) geometry.dispose(); }, () => {});
  }, { most: IDLE_PARTS, size: part => this.failed.has(part) ? Infinity : 1 });
  /** Models of carried things. Everybody with the same weapon shares it. */
  private readonly models = new RefPool<Promise<LoadedModel>>(model => {
    void model.then(({ root, release }) => {
      for (const { levels } of modelParts(root, 'none').parts) for (const geometry of levels) geometry.dispose();
      release();
    }, () => {});
  }, { most: IDLE_MODELS, size: model => this.failed.has(model) ? Infinity : 1 });
  /** Loads that ended with an error. The next user tries them again. */
  private readonly failed = new WeakSet<Promise<unknown>>();
  /** Grows with every movement that arrives. */
  version = 0;
  readonly rig: Promise<Rig>;

  constructor(game: LocalModels, prepare: (group: THREE.Group) => Promise<void> | undefined, changed: () => void) {
    this.game = game;
    this.prepare = prepare;
    this.changed = changed;
    this.rig = game.file('player/rig', MAX_BYTES, LOAD_PRIORITY.people).then(file => parseJson<Rig>(file));
    this.rig.catch(() => {});
  }

  /** A figure has its clothes. */
  settled(): void { this.changed(); }

  /** A movement, or undefined until it is there. The game lacks a few of them. */
  readonly clip = (name: string): Clip | undefined => this.movement(`player/clip/${encodeURIComponent(name)}`);

  /** The movements of a thing in the first person. */
  viewClips(item: string): ClipSource { return name => this.movement(`player/view-clip/${path(`${item}/${name}`)}`); }

  private movement(file: string): Clip | undefined {
    const known = this.clips.get(file);
    if (known !== undefined) return known ?? undefined;
    this.clips.set(file, null);
    void this.game.file(file, MAX_BYTES, LOAD_PRIORITY.people)
      .then(data => { this.clips.set(file, parseClip(data)); }, () => {})
      .finally(() => { this.version++; this.changed(); });
    return undefined;
  }

  /** How a thing looks in the first person, or null for one without such a model. */
  view(item: string): Promise<ViewRecord | null> { return this.described(this.views, `player/view/${encodeURIComponent(item)}`); }

  /** The same for a part of a weapon, by the path of its prefab. */
  viewMod(prefab: string): Promise<ViewMod | null> { return this.described(this.mods, `player/attachment/${path(prefab)}`); }

  private described<T>(known: Map<string, Promise<T | null>>, file: string): Promise<T | null> {
    let found = known.get(file);
    if (!found) known.set(file, found = this.game.file(file, MAX_BYTES, LOAD_PRIORITY.people).then(data => parseJson<T>(data), () => null));
    return found;
  }

  character(steamId: string, chosen: { readonly packed: string; readonly extra: number } | null, underwear: number | null): Promise<Character> {
    const query = [...(chosen ? [`packed=${chosen.packed}`, `extra=${chosen.extra}`] : []), ...(underwear === null ? [] : [`underwear=${underwear}`])].join('&');
    const path = `player/look/${encodeURIComponent(steamId)}${query && `?${query}`}`;
    let look = this.looks.get(path);
    if (!look) this.looks.set(path, look = this.game.file(path, MAX_BYTES, LOAD_PRIORITY.people).then(file => parseJson<Character>(file)));
    return look;
  }

  /** What an item looks like, or null when nobody can see it. */
  item(name: string): Promise<Item | null> {
    let item = this.items.get(name);
    if (!item) this.items.set(name, item = this.game.file(`player/item/${encodeURIComponent(name)}`, MAX_BYTES, LOAD_PRIORITY.people).then(file => parseJson<Item>(file), () => null));
    return item;
  }

  /** An item with its skin. Some skins show another item in its place. */
  async thing({ name, skin: skinId, mods = [] }: Thing): Promise<Dressing> {
    const skin = isSkin(skinId) ? await this.game.skin(skinId, LOAD_PRIORITY.people) : undefined;
    const other = skin?.redirect && await this.item(skin.redirect.item);
    return other ? { item: other, skin: undefined, skinId: '0', mods } : { item: await this.item(name), skin, skinId, mods };
  }

  /** The materials of a skin for the parts of a carried model. */
  async skinned(skinId: string, materialIds: readonly string[]): Promise<SkinMaterials | undefined> {
    return this.game.skinMaterials(skinId, materialIds, LOAD_PRIORITY.people, undefined, HELD);
  }

  private watch<T>(load: Promise<T>): Promise<T> {
    load.catch(() => { this.failed.add(load); });
    return load;
  }

  /** A mesh on the skeleton. Hair takes the shape that fits under a hat. */
  part(name: string, shapes = ''): Promise<Lease<PartAsset>> {
    return this.mesh(`player/part/${path(name)}${shapes && encodeURIComponent(`#${shapes}`)}`);
  }

  /** A mesh on the skeleton of a thing in the first person: `own`, `hands`, or gloves. */
  viewPart(item: string, name: string): Promise<Lease<PartAsset>> { return this.mesh(`player/view-part/${path(`${item}/${name}`)}`); }

  private async mesh(key: string): Promise<Lease<PartAsset>> {
    const value = await this.parts.acquire(key, () => this.watch(this.game.file(key, MAX_BYTES, LOAD_PRIORITY.people).then(file => {
      const { materials, levels } = parsePart(file);
      return { levels: levels.map(pieces => pieces.map(piece => ({ geometry: pieceGeometry(piece), paint: materials[piece.material] }))) };
    }))).catch((error: unknown) => { this.parts.release(key); throw error; });
    return { value, release: () => { this.parts.release(key); } };
  }

  skin(look: SkinLook, soft: boolean): Surface {
    return this.game.surface(`skin|${soft}|${JSON.stringify(look)}`, () => skinMaterial(look, soft), LOAD_PRIORITY.people, LIMITS);
  }

  /** A material of clothes. It is not shared with the world, whose meshes need another shader. */
  cloth(look: Look): Surface {
    return this.game.surface(`worn|${JSON.stringify(look)}`, () => localMaterial(look, true), LOAD_PRIORITY.people, LIMITS);
  }

  /** A material of hair. The game makes hair of metal, which shines by what it mirrors.
   * Without mirrors the same light has to come from the colour itself. */
  hair(look: Look): Surface {
    return this.cloth({ ...look, metalness: 0, surfaceMap: null, occlusionMap: null, smoothness: look.smoothness * 0.5 });
  }

  /** The picture of a sight that covers the whole screen. */
  scope(use: TextureUse): Surface {
    return this.game.surface(`scope|${use.id}`, () => scopeMaterial(use), LOAD_PRIORITY.people, { base: 2048, details: 2048 });
  }

  /** The model of a carried thing. */
  async model(name: string): Promise<Lease<LoadedModel>> {
    const value = await this.models.acquire(name, () => this.watch(this.game.load(name, LOAD_PRIORITY.people, HELD)))
      .catch((error: unknown) => { this.models.release(name); throw error; });
    return { value, release: () => { this.models.release(name); } };
  }
}

const path = (name: string): string => name.split('/').map(encodeURIComponent).join('/');
