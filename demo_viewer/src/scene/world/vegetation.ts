import type { AssetCatalog } from '../assets.ts';
import type { DecorObjects, Placement } from '../decorObjects.ts';
import type { Footprints } from './grassMask.ts';
import type { AdvanceDelta, EntityState, NullableVec3, Vec3 } from '../../replay/types.ts';

/** Folders of what the game spawns on the ground: trees, bushes, ores, logs, and
 * the small things to pick up. */
const FOLDERS = ['assets/bundled/prefabs/autospawn/resource/', 'assets/bundled/prefabs/autospawn/collectable/'];

/** Metres beside a foundation in which nothing grows: about the radius of an ore or a
 * small bush, which would otherwise reach through the wall. */
const BASE_MARGIN = 1;

/** Added to the number that the place and the map give. It fits 90 % of the plants best;
 * one more or less changes their size by less than 0.1 % [I]. */
const GROWTH_STEP = 4;

/** Where the size of a spawned plant or ore lies between the smallest and the largest
 * one, from 0 to 1. The game does not send it: it works it out from the place and the
 * seed of the map. The list of all trees in a recording has the sizes, and they agree. */
export function growthShare([x, y, z]: Vec3, seed: number): number {
  let value = seed + GROWTH_STEP + Math.trunc(Math.fround(x * 10)) + Math.trunc(Math.fround(y * 100)) + Math.trunc(Math.fround(z * 1000)) | 0;
  value ^= value << 13;
  value ^= value >>> 17;
  value ^= value << 5;
  return (value >>> 0) / 2 ** 32;
}

interface Plant {
  readonly placement: Placement;
  shown: boolean;
}

const complete = (value: NullableVec3 | null | undefined): value is Vec3 => !!value?.every(part => part !== null);
const same = (a: Vec3, b: Vec3): boolean => a.every((part, index) => part === b[index]);

/** Shows the plants and ores that the demo recorded. They are part of the landscape:
 * nothing selects or counts them, and one that nobody has a model for shows nothing.
 * The recording keeps many of them where a base was built later. Those hide for as
 * long as the foundation stands. */
export class Vegetation {
  private readonly catalog: AssetCatalog;
  private readonly decor: Pick<DecorObjects, 'add' | 'remove'>;
  /** What stands where, by entity. */
  private readonly plants = new Map<string, Plant>();
  private footprints: readonly Footprints[] = [];
  /** Versions of the footprints that `plants` follows. */
  private versions: readonly number[] = [];
  private readonly known = new Map<number, boolean>();
  private seed: number;

  /** `seed` is that of the map. Without one the sizes are possible ones, but not those
   * of the recording. */
  constructor(catalog: AssetCatalog, decor: Pick<DecorObjects, 'add' | 'remove'>, seed: number | null) {
    this.catalog = catalog;
    this.decor = decor;
    this.seed = seed ?? 0;
  }

  setSeed(seed: number | null): void {
    this.seed = seed ?? 0;
    for (const [entity, { placement }] of [...this.plants]) {
      this.hide(entity);
      this.plant(entity, { ...placement, spawned: { share: growthShare(placement.position, this.seed), stage: placement.spawned?.stage ?? 0 } });
    }
  }

  setSnapshot(rows: readonly EntityState[]): void {
    const gone = new Set(this.plants.keys());
    for (const row of rows) if (this.show(row)) gone.delete(row.entity);
    for (const key of gone) this.hide(key);
  }

  applyDelta({ changed, removed }: Pick<AdvanceDelta, 'changed' | 'removed'>): void {
    for (const key of removed) this.hide(key);
    for (const row of changed) if (!this.show(row)) this.hide(row.entity);
  }

  /** Hide what stands in a base. Call it for each frame: it costs nothing while the
   * footprints stay the same. */
  keepClear(footprints: readonly Footprints[]): void {
    if (footprints.length === this.footprints.length
      && footprints.every((group, index) => group === this.footprints[index] && group.version === this.versions[index])) return;
    this.footprints = footprints;
    this.versions = footprints.map(({ version }) => version);
    for (const [entity, plant] of this.plants) this.place(entity, plant);
  }

  private show({ entity, components: { network, transform, resource } }: EntityState): boolean {
    const id = network.prefabId;
    if (id === null || !this.isPlant(id) || !complete(transform?.position)) return false;
    const { position } = transform;
    const rotation: Vec3 = complete(transform.rotation) ? transform.rotation : [0, 0, 0];
    const last = this.plants.get(entity)?.placement;
    const stage = resource?.stage ?? 0;
    if (last?.prefabId === id && last.spawned?.stage === stage && same(last.position, position) && same(last.rotation, rotation)) return true;
    this.hide(entity);
    this.plant(entity, { prefabId: id, position, rotation, scale: [1, 1, 1], spawned: { share: growthShare(position, this.seed), stage } });
    return true;
  }

  private plant(entity: string, placement: Placement): void {
    const plant = { placement, shown: false };
    this.plants.set(entity, plant);
    this.place(entity, plant);
  }

  /** Show a plant, or hide it while it stands in a base. */
  private place(entity: string, plant: Plant): void {
    const [x, , z] = plant.placement.position;
    // The x axis of the renderer points the other way.
    const shown = !this.footprints.some(group => group.covers(-x, z, BASE_MARGIN));
    if (shown === plant.shown) return;
    plant.shown = shown;
    if (shown) this.decor.add(`entity ${entity}`, plant.placement);
    else this.decor.remove(`entity ${entity}`);
  }

  private hide(entity: string): void {
    if (this.plants.get(entity)?.shown) this.decor.remove(`entity ${entity}`);
    this.plants.delete(entity);
  }

  private isPlant(id: number): boolean {
    let plant = this.known.get(id);
    if (plant === undefined) {
      const prefab = Object.hasOwn(this.catalog.prefabs, id) ? this.catalog.prefabs[id] : undefined;
      plant = prefab?.category === 'excluded' && FOLDERS.some(folder => prefab.path.startsWith(folder));
      this.known.set(id, plant);
    }
    return plant;
  }
}
