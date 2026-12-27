import * as THREE from 'three';
import type { LoadedModel, Surface } from '../localModels.ts';
import { modelParts, type ModelLevel, type ModelPart } from '../modelParts.ts';
import type { SkinMaterials } from '../skins.ts';
import { hang } from './holster.ts';
import type { Shape } from './pieces.ts';
import type { Dressing, Lease, PartAsset, PlayerFiles, Thing } from './playerFiles.ts';
import { matrixOf, type Character, type Held, type Paint, type Rows } from './rig.ts';
import type { BoneTexture, Skeletons } from './skeletons.ts';

// The clothes, the body, and the things of one player, loaded and ready to draw.

/** What a player has on. */
export interface Outfit {
  readonly steamId: string;
  /** The character that the player has chosen, when the recording knows it. */
  readonly chosen: { readonly packed: string; readonly extra: number } | null;
  /** The number of the chosen underwear, or null for the usual one. */
  readonly underwear: number | null;
  readonly worn: readonly Thing[];
  readonly held: Thing | null;
  /** Items that hang on the body, one for each place. */
  readonly belt: readonly Thing[];
}

/** Hairs, caps and cloth of one piece, ready to draw. */
interface Dressed {
  readonly part: Lease<PartAsset>;
  /** Null where a skin hides a piece. */
  readonly surfaces: Map<Paint, Surface | null>;
  readonly own: Character;
}
/** A model that a bone carries. */
interface Carried { readonly lease: Lease<LoadedModel>; readonly model: LoadedModel; readonly skin: SkinMaterials | undefined; readonly bone: number; readonly offset: THREE.Matrix4; readonly held: boolean; /** It sits on another thing. */ readonly part: boolean; readonly meshes: { readonly mesh: THREE.Mesh; readonly part: ModelPart }[]; readonly world: THREE.Matrix4 }

/** What an outfit needs on the graphics card. */
export interface Look { readonly dressed: readonly Dressed[]; readonly carried: readonly Carried[]; readonly held: Held | null; readonly levels: number }

const BALL = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 1.6);

/** Load what a player has on. */
export async function loadLook(files: PlayerFiles, shared: Skeletons, { steamId, chosen, underwear, worn, held, belt }: Outfit): Promise<Look> {
  const [character, inHand, ...clothes] = await Promise.all([files.character(steamId, chosen, underwear), held === null ? null : files.thing(held), ...worn.map(thing => files.thing(thing))]);
  const hanging = await Promise.all(belt.map(thing => files.thing(thing)));
  const dressings = clothes.flatMap(dressing => dressing.item?.wear ? [{ wear: dressing.item.wear, skin: dressing.skin }] : []);
  const wears = dressings.map(({ wear }) => wear);
  const hidden = wears.reduce((all, wear) => all | wear.hidesSkin, 0);
  const bald = wears.reduce((all, wear) => all | wear.hidesHair, 0);
  const shape = wears.reduce((most, wear) => Math.max(most, wear.hairShape), 0);
  const wanted: { name: string; shapes?: string; look?: Character['hair'][number]; skin?: Dressing['skin'] }[] = [];
  // Head, torso, legs, feet, and hands, each with its flag.
  [16, 1, 8, 2, 4].forEach((flag, i) => { const name = character.body[i]; if (name && !(hidden & flag)) wanted.push({ name }); });
  [1, 2, 4].forEach((flag, i) => {
    const hair = character.hair[i];
    if (hair && !(bald & flag) && !(hidden & 16)) wanted.push({ name: hair.part, look: hair, ...(hair.shapes !== null && shape > 0 && { shapes: `${hair.shapes}/${shape}` }) });
  });
  for (const { wear, skin } of dressings) {
    const name = character.female ? wear.female ?? wear.male : wear.male ?? wear.female;
    if (name) wanted.push({ name, ...(skin && { skin }) });
  }
  const dressed: Dressed[] = [];
  const carried: Carried[] = [];
  const look: Look = { dressed, carried, held: inHand?.item?.held ?? null, levels: 0 };
  const carry = async (item: Held, { skinId, mods }: Dressing, inHands: boolean, mount: ReturnType<typeof hang>): Promise<void> => {
    const bone = shared.byName.get(mount?.bone ?? item.bone);
    if (bone === undefined) return;
    const offset = mount?.offset ?? new THREE.Matrix4();
    await Promise.all([put(item.model, skinId, bone, offset, inHands, false), ...mods.flatMap(({ prefab, socket }) => {
      const at = item.sockets[socket] as Rows | undefined;
      // A sight that does not load is no reason to lose the weapon.
      return at ? [put(prefab, '0', bone, matrixOf(at).premultiply(offset), inHands, true).catch(() => {})] : [];
    })]);
  };
  const put = async (name: string, skinId: string, bone: number, offset: THREE.Matrix4, held: boolean, part: boolean): Promise<void> => {
    const lease = await files.model(name);
    const model = lease.value;
    const { parts } = modelParts(model.root, 'none');
    const skin = skinId === '0' ? undefined : await files.skinned(skinId, parts.map(part => part.materialId ?? '')).catch(() => undefined);
    const meshes = parts.flatMap((part, i) => {
      const own = skin?.materials[i];
      if (own === null) return [];
      const mesh = new THREE.Mesh(part.geometry, own ?? part.material);
      settle(mesh);
      return [{ mesh, part }];
    });
    const world = new THREE.Matrix4();
    for (const { mesh } of meshes) mesh.matrixWorld = world;
    carried.push({ lease, model, skin, bone, offset, held, part, meshes, world });
  };
  const work = [
    ...wanted.map(async ({ name, shapes, look: hair, skin }) => {
      const part = await files.part(name, shapes);
      const surfaces = new Map<Paint, Surface | null>();
      dressed.push({ part, surfaces, own: character });
      for (const { paint } of part.value.levels.flat()) {
        if (surfaces.has(paint)) continue;
        const changed = skin?.paints.find(({ material }) => material === paint.material)?.look;
        surfaces.set(paint, changed === null ? null : paint.own ? files.skin(character[paint.own], paint.own !== 'eyes') : hair ? files.hair(hair.look ?? paint.look) : files.cloth(changed ?? paint.look));
      }
      await Promise.all([...surfaces.values()].map(surface => surface?.ready));
    }),
    ...(inHand?.item?.held ? [carry(inHand.item.held, inHand, true, null)] : []),
    ...hanging.flatMap(thing => {
      const held = thing.item?.held, mount = held && hang(held, wears);
      return held && mount ? [carry(held, thing, false, mount)] : [];
    }),
  ];
  // One broken file must not hide the whole player.
  const results = await Promise.allSettled(work);
  if (!dressed.length) { release(look); throw new Error('the player has no body', { cause: results }); }
  await files.prepare(samples(look, shared));
  return { ...look, levels: Math.max(...dressed.map(({ part }) => part.value.levels.length)) };
}

/** One mesh for each material, so that all shaders are ready before the figure shows. Some
 * materials only belong to the coarse levels. */
function samples({ dressed, carried }: Look, { nowhere }: Skeletons): THREE.Group {
  const group = new THREE.Group();
  for (const { part, surfaces } of dressed) {
    const seen = new Set<Paint>();
    for (const { geometry, paint } of part.value.levels.flat()) {
      const surface = surfaces.get(paint);
      if (!surface || seen.has(paint)) continue;
      seen.add(paint);
      group.children.push(skinnedMesh(geometry, surface.material, nowhere));
    }
  }
  for (const { meshes } of carried) for (const { mesh } of meshes) { mesh.userData.single = true; group.children.push(mesh); }
  return group;
}

export function skinnedMesh(geometry: THREE.BufferGeometry, material: THREE.Material, bones: BoneTexture): THREE.SkinnedMesh {
  const mesh = new THREE.SkinnedMesh(geometry, material);
  // The bones hold places in the frame of the player, which the world matrix moves.
  mesh.bindMode = THREE.DetachedBindMode;
  mesh.bind(bones, new THREE.Matrix4());
  settle(mesh);
  // The renderer sorts by it, and would follow every bone to find it.
  mesh.boundingSphere = BALL;
  return mesh;
}

/** The meshes of clothes and body at one level. */
export function dressedMeshes({ dressed }: Look, level: number, bones: BoneTexture): THREE.SkinnedMesh[] {
  return pieces(dressed, level).map(({ geometry, material }) => skinnedMesh(geometry, material, bones));
}

function pieces(dressed: readonly Dressed[], level: number): Shape[] {
  return dressed.flatMap(({ part: { value: { levels } }, surfaces }) => levels[Math.min(level, levels.length - 1)].flatMap(({ geometry, paint }) => {
    const surface = surfaces.get(paint);
    return surface ? [{ geometry, material: surface.material }] : [];
  }));
}

/** Everything for one mesh with one picture: clothes at a level, and things that may be
 * wrong by `error` metres. */
export function shapesOf({ dressed, carried }: Look, { placed }: Skeletons, level: number, error: number, rough: boolean): Shape[] {
  const things = carried.flatMap(({ bone, offset, model, meshes }) => {
    const place = placed.matrix(bone, new THREE.Matrix4()).multiply(offset);
    const finest = modelLevel(model.levels, error);
    return meshes.map(({ mesh, part }): Shape => ({ geometry: part.levels[Math.min(finest, part.levels.length - 1)], material: mesh.material as THREE.Material, bone, place, rough }));
  });
  // Thin layers on top, such as the shade around the eyes, are too small to see.
  return [...pieces(dressed, level), ...things].filter(({ material }) => !material.transparent);
}

/** The renderer has nothing to work out for a mesh with a place of its own. */
export function settle(mesh: THREE.Mesh): void {
  mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
}

/** The coarsest level that is not wrong by more than `error` metres. */
export function modelLevel(levels: readonly ModelLevel[], error: number): number {
  let best = 0;
  levels.forEach((level, i) => { if (level.error <= error) best = i; });
  return best;
}

/** Give everything back. */
export function release({ dressed, carried }: Look): void {
  for (const { part, surfaces } of dressed) {
    for (const surface of surfaces.values()) surface?.release();
    part.release();
  }
  for (const { lease, skin } of carried) {
    skin?.release();
    lease.release();
  }
}
