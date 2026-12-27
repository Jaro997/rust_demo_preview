import { NO_WATER, type GroundData } from '../replay/groundTypes.ts';

/** Names of the ground in the order of its weights. */
const FIRST = ['dirt', 'snow', 'sand', 'rock'] as const, SECOND = ['grass', 'forest', 'stones', 'gravel'] as const;
/** Side of the cells that mark a road, in metres. */
const ROAD_CELL = 2;
/** The trails of the map are dirt; wider roads have a hard cover. */
const TRAIL = 2;

/** Bits of the biomes in the game. */
const ARID = 1, JUNGLE = 16;
/** Bits of the kinds of ground in the game that the shape of the map tells. */
export const GROUND = { field: 1, beachside: 8, beach: 16, forest: 32, forestside: 64, ocean: 128, oceanside: 256, river: 16384, lake: 65536, offshore: 262144, mainland: 1 << 29 } as const;
/** The sea lies at this height, in metres. Other water is higher. */
const SEA = 0.5;
/** A place this near to the sea is at its side, in metres. An estimate. */
const SHORE = 20;

/** What the ground of the map is made of at a place in the axes of the game. */
export class GroundSurface {
  private readonly ground: GroundData;
  private readonly roads = new Set<number>();

  constructor(ground: GroundData) {
    this.ground = ground;
    for (const path of ground.paths) if (path.kind === 'road' && path.tier < TRAIL) this.mark(path.nodes, path.width / 2);
  }

  private mark(nodes: Float32Array, half: number): void {
    for (let i = 3; i + 2 < nodes.length; i += 3) {
      const dx = nodes[i] - nodes[i - 3], dz = nodes[i + 2] - nodes[i - 1];
      const length = Math.hypot(dx, dz);
      for (let along = 0; along < length; along += ROAD_CELL) for (let side = -half; side <= half; side += ROAD_CELL) {
        const share = along / length;
        this.roads.add(key(nodes[i - 3] + dx * share - dz / length * side, nodes[i - 1] + dz * share + dx / length * side));
      }
    }
  }

  at(x: number, z: number): string {
    if (this.roads.has(key(x, z))) return 'concrete';
    const { worldSize, splatSide, splat0, splat1 } = this.ground;
    const cell = (value: number): number => Math.min(splatSide - 1, Math.max(0, Math.floor((value / worldSize + 0.5) * splatSide)));
    const index = (cell(z) * splatSide + cell(x)) * 4;
    let best = 'dirt', most = -1;
    for (let i = 0; i < 4; i++) if (splat0[index + i] > most) { most = splat0[index + i]; best = FIRST[i]; }
    for (let i = 0; i < 4; i++) if (splat1[index + i] > most) { most = splat1[index + i]; best = SECOND[i]; }
    return best;
  }

  /** Bit of the biome with the largest share. */
  biomeAt(x: number, z: number): number {
    const { worldSize, biomeSide, biome } = this.ground;
    const cell = (value: number): number => Math.min(biomeSide - 1, Math.max(0, Math.floor((value / worldSize + 0.5) * biomeSide)));
    const index = (cell(z) * biomeSide + cell(x)) * 4;
    let best = JUNGLE, most = 255 - biome[index] - biome[index + 1] - biome[index + 2] - biome[index + 3];
    for (let i = 0; i < 4; i++) if (biome[index + i] > most) { most = biome[index + i]; best = ARID << i; }
    return best;
  }

  private wet(x: number, z: number): 'sea' | 'inland' | null {
    const { worldSize, heightSide, heights, heightScale, heightOffset } = this.ground;
    const half = worldSize / 2;
    if (Math.abs(x) > half || Math.abs(z) > half) return 'sea';
    const level = this.waterAt(x, z);
    if (level === null) return null;
    const cell = (value: number): number => Math.round((value / worldSize + 0.5) * (heightSide - 1));
    if (heights[cell(z) * heightSide + cell(x)] * heightScale + heightOffset >= level) return null;
    return level < SEA ? 'sea' : 'inland';
  }

  /** Bits of the kind of ground, as far as the shape of the map tells. The game has a
   * map of its own for this, which the page does not get. */
  groundAt(x: number, z: number): number {
    const water = this.wet(x, z);
    if (water === 'sea') return GROUND.ocean | GROUND.offshore;
    if (water === 'inland') return GROUND.lake | GROUND.river;
    const ground = this.at(x, z);
    let bits: number = ground === 'forest' ? GROUND.forest | GROUND.forestside : GROUND.field;
    for (let k = 0; k < 8; k++) if (this.wet(x + SHORE * Math.cos(k * Math.PI / 4), z + SHORE * Math.sin(k * Math.PI / 4)) === 'sea') {
      bits |= GROUND.oceanside | (ground === 'sand' || ground === 'stones' ? GROUND.beach | GROUND.beachside : 0);
      break;
    }
    return bits | GROUND.mainland;
  }

  /** Height of the water, or null where there is none. */
  waterAt(x: number, z: number): number | null {
    const { worldSize, waterSide, water, heightScale, heightOffset } = this.ground;
    if (waterSide < 2) return null;
    const cell = (value: number): number => Math.round((value / worldSize + 0.5) * (waterSide - 1));
    const column = cell(x), row = cell(z);
    if (column < 0 || row < 0 || column >= waterSide || row >= waterSide) return null;
    const level = water[row * waterSide + column];
    return level === NO_WATER ? null : level * heightScale + heightOffset;
  }
}

const key = (x: number, z: number): number => (Math.floor(x / ROAD_CELL) + 32768) * 65536 + Math.floor(z / ROAD_CELL) + 32768;
