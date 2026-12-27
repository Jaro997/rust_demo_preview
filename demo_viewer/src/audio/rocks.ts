import type { DecorPlacement } from '../replay/types.ts';
import type { SoundWorld } from './types.ts';

/** Side of a cell of the grid in metres. */
const CELL = 100;

interface Kind { readonly name: RegExp; readonly material: string; readonly reach: number; readonly under?: boolean }

/** Cliffs, rocks, ice, and caves of the map by their short names. The material is the one
 * of their colliders in the game files. The reach in metres is an estimate: about 0.7 of
 * the sphere around the model. */
const KINDS: readonly Kind[] = [
  { name: /^cliff_hills_large/, material: 'rock', reach: 43 },
  { name: /^cliff_hills_mid/, material: 'rock', reach: 23 },
  { name: /^cliff_/, material: 'rock', reach: 67 },
  { name: /^rock_formation_medium/, material: 'rock', reach: 9 },
  { name: /^rock_formation_small/, material: 'rock', reach: 7 },
  { name: /^rock_formation_[a-e]$/, material: 'rock', reach: 36 },
  { name: /^rock_formation_/, material: 'rock', reach: 25 },
  { name: /^formation_large/, material: 'rock', reach: 23 },
  { name: /^formation_/, material: 'rock', reach: 13 },
  { name: /^iceberg_/, material: 'snow', reach: 92 },
  { name: /^ice_sheet_/, material: 'snow', reach: 40 },
  { name: /^shore_ice_/, material: 'snow', reach: 18 },
  { name: /^cave_/, material: 'rock', reach: 100, under: true },
];

interface Rock { readonly x: number; readonly z: number; readonly reach: number; readonly kind: Kind }

const keyOf = (column: number, row: number): number => (column + 1024) * 2048 + row + 1024;
const cellOf = (value: number): number => Math.floor(value / CELL);

/** Tells what the rocks of the map are made of at a place in the axes of the game. */
export class Rocks {
  private readonly world: SoundWorld;
  private readonly cells = new Map<number, Rock[]>();
  private from: readonly DecorPlacement[] | null = null;

  constructor(world: SoundWorld) { this.world = world; }

  /** Material of a rock at this place, or null. `under` asks for caves instead. */
  at(x: number, z: number, under = false): string | null {
    const { landmarks } = this.world;
    if (landmarks !== this.from) this.sort(landmarks);
    let best: Rock | null = null, share = 1;
    for (const rock of this.cells.get(keyOf(cellOf(x), cellOf(z))) ?? []) {
      if ((rock.kind.under ?? false) !== under) continue;
      const near = Math.hypot(rock.x - x, rock.z - z) / rock.reach;
      if (near < share) { share = near; best = rock; }
    }
    return best?.kind.material ?? null;
  }

  private sort(landmarks: readonly DecorPlacement[]): void {
    this.from = landmarks;
    this.cells.clear();
    const kinds = new Map<number, Kind | null>();
    for (const { prefabId, position: [x, , z], scale } of landmarks) {
      let kind = kinds.get(prefabId);
      if (kind === undefined) {
        const name = this.world.prefabName(prefabId) ?? '';
        kinds.set(prefabId, kind = KINDS.find(one => one.name.test(name)) ?? null);
      }
      if (!kind) continue;
      const reach = kind.reach * Math.max(scale[0], scale[2]), rock: Rock = { x, z, reach, kind };
      for (let column = cellOf(x - reach); column <= cellOf(x + reach); column++) for (let row = cellOf(z - reach); row <= cellOf(z + reach); row++) {
        const key = keyOf(column, row), cell = this.cells.get(key);
        if (cell) cell.push(rock);
        else this.cells.set(key, [rock]);
      }
    }
  }
}
