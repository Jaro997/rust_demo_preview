import type { GroundData } from '../../replay/groundTypes.ts';

/** Number of the biome at a place in renderer space, in the order of the scene files:
 * arid, temperate, tundra, arctic. */
export type BiomeAt = (x: number, z: number) => number;

/** The look that the prefabs of the game have switched on. */
export const USUAL_BIOME = 1;

/** The strongest biome at each place, as the game asks for it. The jungle has no look of
 * its own in the files and shows the usual one [I]. */
export function strongestBiome({ worldSize, biomeSide, biome }: Pick<GroundData, 'worldSize' | 'biomeSide' | 'biome'>): BiomeAt {
  const texel = (metres: number): number => Math.min(biomeSide - 1, Math.max(0, Math.floor((metres / worldSize + 0.5) * biomeSide)));
  return (x, z) => {
    // The x axis of the renderer points the other way.
    const at = (texel(z) * biomeSide + texel(-x)) * 4;
    let best = USUAL_BIOME, most = 0, jungle = 255;
    for (let k = 0; k < 4; k++) {
      const share = biome[at + k];
      jungle -= share;
      if (share > most) { most = share; best = k; }
    }
    return jungle > most ? USUAL_BIOME : best;
  };
}

/** Two biomes and the share of the second. They count from 0: temperate, arid, tundra,
 * arctic, jungle. */
export type BiomeBlend = readonly [first: number, second: number, share: number];
export const USUAL_BLEND: BiomeBlend = [0, 0, 0];

/** The two strongest biomes at a place. The blend changes evenly between the texels, so
 * that a look made from it does too. */
export function biomeBlend({ worldSize, biomeSide, biome }: Pick<GroundData, 'worldSize' | 'biomeSide' | 'biome'>): (x: number, z: number) => BiomeBlend {
  const place = (metres: number): number => Math.min(biomeSide - 1, Math.max(0, (metres / worldSize + 0.5) * biomeSide - 0.5));
  return (x, z) => {
    // The x axis of the renderer points the other way.
    const column = place(-x), row = place(z), left = Math.floor(column), low = Math.floor(row);
    const shares: [number, number, number, number, number] = [0, 0, 0, 0, 0];
    for (let corner = 0; corner < 4; corner++) {
      const right = corner & 1, up = corner >> 1;
      const weight = (right ? column - left : 1 - column + left) * (up ? row - low : 1 - row + low);
      if (weight === 0) continue;
      const at = ((low + up) * biomeSide + left + right) * 4;
      const [arid = 0, temperate = 0, tundra = 0, arctic = 0] = biome.subarray(at, at + 4);
      // The jungle is what the others leave.
      [temperate, arid, tundra, arctic, Math.max(0, 255 - arid - temperate - tundra - arctic)].forEach((share, k) => { shares[k]! += share * weight; });
    }
    const [first, second, third] = [0, 1, 2, 3, 4].sort((a, b) => shares[b]! - shares[a]!) as [number, number, number];
    // Zero where the third becomes the second, and a half where the first two change
    // places: the look never jumps.
    const over = shares[third]!;
    return [first, second, 0.5 * (shares[second]! - over) / Math.max(shares[first]! - over, 1e-6)];
  };
}
