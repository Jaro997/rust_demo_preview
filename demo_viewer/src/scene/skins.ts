import type * as THREE from 'three';
import type { Look } from './localFiles.ts';

// A skin replaces materials and nothing else: it names the materials of its item by
// their GUID and gives a new look for each. So one description fits every model of the
// item, whether it stands in the world as an instance or hangs on the bones of a
// player. docs/game-files.md, "Skins", tells how the launcher finds it.

/** Another item that the game shows in the place of the skinned one. */
export interface SkinRedirect {
  /** Short name of that item. */
  readonly item: string;
  /** Prefab that a player holds or wears, or that stands in the world. */
  readonly entity: string | null;
  /** Prefab of the item on the ground. */
  readonly world: string | null;
}

/** What the launcher tells about a skin. */
export interface Skin {
  /** The item that it belongs to. */
  readonly item: string;
  /** The materials that go, by GUID, and what comes for each. Null shows nothing. */
  readonly paints: readonly { readonly material: string; readonly look: Look | null }[];
  readonly redirect?: SkinRedirect;
}

/** Materials for something that wears a skin. */
export interface SkinMaterials {
  readonly item: string;
  /** One entry for each GUID that was asked for: the new material, null for a part
   * that must not show, or undefined for one that the skin leaves alone. */
  readonly materials: readonly (THREE.Material | null | undefined)[];
  /** Set when a model of its own takes the place of the item. It needs no skin. */
  readonly redirect?: SkinRedirect;
  /** Memory of the textures. */
  readonly bytes: number;
  /** Give the materials back, once nothing shows them any more. */
  release(): void;
}

/** A decimal skin id that fits in 64 bits. */
const SKIN_ID = /^[1-9][0-9]{0,19}$/;
const GUID = /^[0-9a-f]{32}$/;
const MARK = '|skin:';

/** True for the id of an item that has a skin. */
export function isSkin(skinId: string): boolean { return SKIN_ID.test(skinId); }

/** The key of a model with a skin, for everything that takes the key of a model. */
export function skinnedModel(model: string, skinId: string): string {
  return isSkin(skinId) ? `${model}${MARK}${skinId}` : model;
}

/** The parts of a key: the plain model, and the skin when it has one. */
export function splitSkin(key: string): { model: string; skinId?: string } {
  const at = key.lastIndexOf(MARK);
  if (at < 0) return { model: key };
  const skinId = key.slice(at + MARK.length);
  return isSkin(skinId) ? { model: key.slice(0, at), skinId } : { model: key };
}

/** The new look of each of these materials: null for one that shows nothing, and
 * undefined for one that the skin leaves alone. */
export function skinLooks(skin: Skin, materialIds: readonly string[]): (Look | null | undefined)[] {
  return materialIds.map(id => skin.paints.find(({ material }) => material === id)?.look);
}

/** Read the answer of the launcher. */
export function parseSkin(file: Uint8Array): Skin {
  const skin = JSON.parse(new TextDecoder().decode(file)) as Skin;
  if (typeof skin.item !== 'string' || !Array.isArray(skin.paints) || !skin.paints.every(({ material }) => GUID.test(material))) throw new Error('invalid local skin');
  return skin;
}
