// A ground part for a file from before it existed. Such a file has only the
// painted picture of the map and coarse heights, so this reads the paint
// backwards: which material and biome gives a color like this one? The colors
// are those of crates/core/src/terrain/palette.rs. The result is a guess that
// looks plausible, and it has no paths.

import { type GroundData, NO_WATER } from './groundTypes.ts';
import type { TerrainData } from './types.ts';
import { MAX_GROUND_BIOME_SIDE, MAX_GROUND_SPLAT_SIDE, MAX_GROUND_WATER_SIDE } from './limits.ts';

type Color = readonly [number, number, number];
/** Paint of dirt, snow, sand, rock, grass, forest, stones, and gravel. */
const SPLAT: readonly Color[] = [[110, 88, 62], [235, 238, 240], [203, 186, 143], [128, 128, 132], [110, 138, 76], [66, 96, 52], [160, 155, 145], [128, 120, 108]];
/** Tints of arid, temperate, tundra, arctic, and jungle. */
const TINT: readonly Color[] = [[1.18, 1.02, 0.72], [0.92, 1.02, 0.82], [0.98, 1, 1.05], [1.25, 1.28, 1.32], [0.68, 0.95, 0.62]];
const PAVED: Color = [86, 86, 90], TRAIL: Color = [139, 114, 84], BEACH: Color = [210, 196, 152];
const DEEP: Color = [58, 100, 134], SHALLOW: Color = [88, 132, 162], SWAMP: Color = [72, 92, 74];
const SNOW = 1, SAND = 2, ROCK = 3, STONES = 6, GRAVEL = 7, DIRT = 0, TEMPERATE = 1, ARCTIC = 3, BIOMES = 5;
/** Squared color distance that an even mix of two materials costs, and one with
 * a gray material, which is rare on real maps. Tuned on four of them. */
const MIX_COST = 200, GRAY_COST = 500;

/** Weight of the votes from far away, and of the biome without any votes. */
const FAR_VOTES = 0.1, NO_VOTES = 1e-5;

/** Metres of depth where the paint is deepest, and the span to the lightest. */
const DEEP_METRES = 0.9, DEPTH_SPAN = 1.4;
/** Depth of water whose paint does not tell it. */
const PLAIN_DEPTH = 1.2;
/** Least depth of painted water, so that coarse heights do not dam a river. */
const LEAST_DEPTH = 0.3;
/** Rounds that even out the levels of painted water. */
const SMOOTH_PASSES = 6;
/** Cells that the water goes on under its shore. */
const SHORE_CELLS = 3;

/** The map format's height encoding: zero metres are 16,383. */
const HEIGHT_SCALE = 1000 / 32766, HEIGHT_OFFSET = -500;
const stored = (metres: number): number => Math.max(-32767, Math.min(32767, Math.round((metres - HEIGHT_OFFSET) / HEIGHT_SCALE)));

/** Colors are looked up by five bits of each channel. */
const COLORS = 1 << 15;
const colorIndex = (r: number, g: number, b: number): number => r >> 3 << 10 | g >> 3 << 5 | b >> 3;
/** What a color is, besides natural ground. */
const GROUND = 0, WATER = 1, ROAD = 2, SHORE = 3;

/** Nearest place on the line from `a` to `b`, 0 to 1, and its squared distance. */
function onLine(r: number, g: number, b: number, from: Color, to: Color): [share: number, distance: number] {
  const x = to[0] - from[0], y = to[1] - from[1], z = to[2] - from[2];
  const share = Math.max(0, Math.min(1, ((r - from[0]) * x + (g - from[1]) * y + (b - from[2]) * z) / (x * x + y * y + z * z)));
  return [share, (r - from[0] - x * share) ** 2 + (g - from[1] - y * share) ** 2 + (b - from[2] - z * share) ** 2];
}

/** Two RGBA texels that hold the weights of the eight materials. */
function weights(...shares: readonly [channel: number, share: number][]): [number, number] {
  const out: [number, number] = [0, 0];
  let left = 255;
  shares.forEach(([channel, share], i) => {
    const value = i === shares.length - 1 ? left : Math.min(left, Math.round(share * 255));
    left -= value;
    out[channel >> 2] = (out[channel >> 2]! | value << (channel & 3) * 8) >>> 0;
  });
  return out;
}

interface Tables {
  /** Weights of an untinted color as the mix of two materials. */
  first: Uint32Array;
  second: Uint32Array;
  /** Likeliest biome of a painted color, and how sure that is. */
  biome: Uint8Array;
  trust: Float32Array;
}

let tables: Tables | undefined;

function colorTables(): Tables {
  if (tables) return tables;
  const first = new Uint32Array(COLORS), second = new Uint32Array(COLORS), miss = new Float32Array(COLORS);
  const biome = new Uint8Array(COLORS), trust = new Float32Array(COLORS);
  const channel = (index: number, shift: number): number => (index >> shift & 31) * 8 + 4;
  for (let index = 0; index < COLORS; index++) {
    const r = channel(index, 10), g = channel(index, 5), b = channel(index, 0);
    let best = Infinity, from = 0, to = 0, share = 0;
    for (let i = 0; i < SPLAT.length; i++) for (let j = i + 1; j < SPLAT.length; j++) {
      const [at, distance] = onLine(r, g, b, SPLAT[i]!, SPLAT[j]!);
      // A plain material is likelier than a mix that looks the same.
      const error = distance + (i === ROCK || j === ROCK || j === STONES ? GRAY_COST : MIX_COST) * 4 * at * (1 - at);
      if (error < best) { best = error; from = i; to = j; share = at; }
    }
    miss[index] = best;
    [first[index], second[index]] = weights([from, 1 - share], [to, share]);
  }
  for (let index = 0; index < COLORS; index++) {
    const color = [channel(index, 10), channel(index, 5), channel(index, 0)];
    const errors = TINT.map(tint => {
      const [r, g, b] = color.map((value, i) => value / tint[i]!) as [number, number, number];
      return r > 255 || g > 255 || b > 255 ? 10_000 : miss[colorIndex(r, g, b)]!;
    });
    // Only snow of the arctic is so bright that the paint clips.
    const best = color.every(value => value > 250) ? ARCTIC : errors.indexOf(Math.min(...errors));
    biome[index] = best;
    const rest = Math.min(...errors.filter((_, i) => i !== best));
    trust[index] = best === ARCTIC && color.every(value => value > 250) ? 1 : (rest - errors[best]!) / (rest + errors[best]! + 3);
  }
  return tables = { first, second, biome, trust };
}

/** What the paint shows beside natural ground, by exact color. */
function paintKind(r: number, g: number, b: number): number {
  if (b > r + 50 && b > g + 20) return WATER;
  if (r === SWAMP[0] && g === SWAMP[1] && b === SWAMP[2]) return WATER;
  if (r === BEACH[0] && g === BEACH[1] && b === BEACH[2]) return SHORE;
  return r >= PAVED[0] && r <= TRAIL[0] && b <= PAVED[2] && b >= TRAIL[2] && onLine(r, g, b, PAVED, TRAIL)[1] < 2 ? ROAD : GROUND;
}

/** Mean over a square around each cell, along both axes. */
function blur(values: Float32Array, side: number, radius: number): Float32Array {
  const rows = new Float32Array(values.length), out = new Float32Array(values.length), sums = new Float32Array(side), share = 1 / (2 * radius + 1) ** 2;
  for (let start = 0; start < values.length; start += side) {
    let sum = 0;
    for (let i = -radius; i < side; i++) {
      if (i + radius < side) sum += values[start + i + radius]!;
      if (i > radius) sum -= values[start + i - radius - 1]!;
      if (i >= 0) rows[start + i] = sum;
    }
  }
  // Whole rows at a time, because a walk down the columns is slow.
  for (let row = -radius; row < side; row++) {
    const add = (row + radius) * side, drop = (row - radius - 1) * side;
    if (row + radius < side) for (let i = 0; i < side; i++) sums[i]! += rows[add + i]!;
    if (row > radius) for (let i = 0; i < side; i++) sums[i]! -= rows[drop + i]!;
    if (row >= 0) for (let i = 0; i < side; i++) out[row * side + i] = sums[i]! * share;
  }
  return out;
}

/** Biome weights from the votes of the natural pixels. */
function biomes(pixels: Uint8Array | Uint8ClampedArray, side: number, kinds: Uint8Array): { biomeSide: number; biome: Uint8Array<ArrayBuffer>; main: Uint8Array } {
  const { biome: likely, trust } = colorTables();
  const biomeSide = Math.min(side, MAX_GROUND_BIOME_SIDE), cells = biomeSide * biomeSide;
  const votes = Array.from({ length: BIOMES }, () => new Float32Array(cells));
  // Two samples per axis and cell are enough for something this wide.
  const samples = Math.min(side, biomeSide * 2);
  for (let z = 0; z < samples; z++) for (let x = 0; x < samples; x++) {
    const pixel = Math.floor((z + 0.5) * side / samples) * side + Math.floor((x + 0.5) * side / samples);
    if (kinds[pixel] !== GROUND) continue;
    const color = colorIndex(pixels[pixel * 4]!, pixels[pixel * 4 + 1]!, pixels[pixel * 4 + 2]!);
    votes[likely[color]!]![Math.floor(z * biomeSide / samples) * biomeSide + Math.floor(x * biomeSide / samples)]! += trust[color]!;
  }
  // The near votes decide, and the far ones fill the sea and other gaps.
  const near = votes.map(plane => blur(blur(plane, biomeSide, 4), biomeSide, 4)), far = near.map(plane => blur(blur(plane, biomeSide, 24), biomeSide, 24));
  const biome = new Uint8Array(cells * 4), main = new Uint8Array(cells);
  for (let cell = 0; cell < cells; cell++) {
    let total = 0, most = 0;
    const shares = near.map((plane, i) => {
      const share = (plane[cell]! + far[i]![cell]! * FAR_VOTES + (i === TEMPERATE ? NO_VOTES : 0)) ** 3;
      total += share;
      if (share > most) { most = share; main[cell] = i; }
      return share;
    });
    let left = 255;
    for (let i = 0; i < 4; i++) {
      const value = Math.min(left, Math.round(shares[i]! / total * 255));
      biome[cell * 4 + i] = value;
      left -= value;
    }
  }
  return { biomeSide, biome, main };
}

/** Material weights of every pixel. */
function splats(pixels: Uint8Array | Uint8ClampedArray, side: number, kinds: Uint8Array, main: Uint8Array, biomeSide: number): Pick<GroundData, 'splat0' | 'splat1'> {
  const { first, second } = colorTables(), splat0 = new Uint32Array(side * side), splat1 = new Uint32Array(side * side);
  const paved = weights([STONES, 0.45], [GRAVEL, 0.55]), trail = weights([DIRT, 0.45], [GRAVEL, 0.55]);
  const sand = weights([SAND, 1]), snow = weights([SNOW, 1]);
  // Color channels without their tint: 256 values for each channel of each biome.
  const plain = new Uint16Array(BIOMES * 3 * 256);
  TINT.forEach((tint, biome) => tint.forEach((factor, i) => {
    for (let value = 0; value < 256; value++) plain[(biome * 3 + i) * 256 + value] = Math.min(31, value / factor >> 3) << 10 - 5 * i;
  }));
  for (let row = 0, pixel = 0; row < side; row++) {
    const cells = Math.floor(row * biomeSide / side) * biomeSide;
    for (let column = 0; column < side; column++, pixel++) {
      const r = pixels[pixel * 4]!, b = pixels[pixel * 4 + 2]!, kind = kinds[pixel];
      let known = sand;
      if (kind === GROUND) {
        const biome = main[cells + Math.floor(column * biomeSide / side)]!;
        // Bright paint is clipped, so its color does not lead back.
        if (biome !== ARCTIC || r < 250 || b < 250) {
          const table = biome * 768, color = plain[table + r]! | plain[table + 256 + pixels[pixel * 4 + 1]!]! | plain[table + 512 + b]!;
          splat0[pixel] = first[color]!;
          splat1[pixel] = second[color]!;
          continue;
        }
        known = snow;
      } else if (kind === ROAD) known = r < (PAVED[0] + TRAIL[0]) / 2 ? paved : trail;
      splat0[pixel] = known[0];
      splat1[pixel] = known[1];
    }
  }
  return { splat0: new Uint8Array(splat0.buffer), splat1: new Uint8Array(splat1.buffer) };
}

/** Square grid of heights as stored numbers, with at most `most` samples along
 * one side. */
function storedHeights({ metadata: { width, height }, heights }: TerrainData, most: number): [side: number, Int16Array<ArrayBuffer>] {
  const side = Math.min(Math.max(width, height), most), out = new Int16Array(side * side);
  for (let row = 0; row < side; row++) {
    const z = row * (height - 1) / (side - 1), top = Math.min(Math.floor(z), height - 2), fz = z - top;
    for (let column = 0; column < side; column++) {
      const x = column * (width - 1) / (side - 1), left = Math.min(Math.floor(x), width - 2), fx = x - left, at = top * width + left;
      const above = heights[at]! + (heights[at + 1]! - heights[at]!) * fx, below = heights[at + width]! + (heights[at + width + 1]! - heights[at + width]!) * fx;
      out[row * side + column] = stored(above + (below - above) * fz);
    }
  }
  return [side, out];
}

/** Calls `visit` for each cell in the square of three by three around a cell. */
function around(cell: number, side: number, visit: (cell: number) => void): void {
  const row = Math.floor(cell / side), column = cell % side;
  for (let z = Math.max(0, row - 1); z <= Math.min(side - 1, row + 1); z++) for (let x = Math.max(0, column - 1); x <= Math.min(side - 1, column + 1); x++) visit(z * side + x);
}

/** Water level of each height sample from the painted water. */
function waterLevels(pixels: Uint8Array | Uint8ClampedArray, pixelSide: number, kinds: Uint8Array, ground: Int16Array, side: number): Int16Array<ArrayBuffer> {
  const water = new Int16Array(side * side).fill(NO_WATER), sea = stored(0);
  /** Inland cells, and the level of those whose paint tells the depth. */
  const inland: number[] = [], known = new Map<number, number>();
  const pixelAt = (index: number, step: number): number => Math.max(0, Math.min(pixelSide - 1, Math.floor(index * pixelSide / (side - 1) + step)));
  const columns = Array.from({ length: side }, (_, column) => [pixelAt(column, -0.5), pixelAt(column, 0.5)] as const);
  for (let row = 0, cell = 0; row < side; row++) {
    const rows = [pixelAt(row, -0.5) * pixelSide, pixelAt(row, 0.5) * pixelSide] as const;
    for (let column = 0; column < side; column++, cell++) {
      const [left, right] = columns[column]!;
      if (kinds[rows[0] + left] !== WATER && kinds[rows[0] + right] !== WATER && kinds[rows[1] + left] !== WATER && kinds[rows[1] + right] !== WATER) continue;
      water[cell] = sea;
      if (ground[cell]! < sea) continue;
      inland.push(cell);
      let depth = 0, count = 0;
      for (const z of rows) for (const x of [left, right]) {
        const tint = (pixels[(z + x) * 4]! - DEEP[0]) / (SHALLOW[0] - DEEP[0]);
        if (kinds[z + x] !== WATER || tint < 0.02 || tint > 0.98) continue;
        depth += DEEP_METRES - tint * DEPTH_SPAN;
        count++;
      }
      if (count) known.set(cell, ground[cell]! + depth / count / HEIGHT_SCALE);
    }
  }
  for (const cell of inland) water[cell] = known.has(cell) ? Math.round(known.get(cell)!) : NO_WATER;
  // Deep water gets the level of the water next to it.
  for (let missing = inland.filter(cell => !known.has(cell)), before = -1; missing.length && missing.length !== before;) {
    before = missing.length;
    const levels = missing.map(cell => meanAround(water, side, cell));
    missing.forEach((cell, i) => { water[cell] = Math.round(levels[i]!); });
    missing = missing.filter(cell => water[cell] === NO_WATER);
  }
  // The depths are rough, and a water surface is smooth.
  for (let pass = 0; pass < SMOOTH_PASSES; pass++) {
    const levels = inland.map(cell => meanAround(water, side, cell));
    inland.forEach((cell, i) => { water[cell] = Math.round(levels[i]!); });
  }
  const least = Math.round(LEAST_DEPTH / HEIGHT_SCALE), plain = Math.round(PLAIN_DEPTH / HEIGHT_SCALE);
  for (const cell of inland) water[cell] = ground[cell]! + (water[cell] === NO_WATER ? plain : Math.max(least, water[cell]! - ground[cell]!));
  extendWater(water, ground, side);
  return water;
}

/** Mean level of the wet cells around a cell, or {@link NO_WATER}. */
function meanAround(levels: Int16Array | Float32Array, side: number, cell: number): number {
  let sum = 0, count = 0;
  around(cell, side, near => { if (levels[near] !== NO_WATER) { sum += levels[near]!; count++; } });
  return count ? sum / count : NO_WATER;
}

/** Let every water go on under its shore, but not out of hollows behind it.
 * crates/core/src/terrain/ground/water.rs has the same rule. */
function extendWater(water: Int16Array, ground: Int16Array, side: number): void {
  const dry = water.map(level => level === NO_WATER ? 1 : 0), reach = Float32Array.from(water);
  let edge: number[] = [];
  for (let cell = 0; cell < water.length; cell++) {
    if (dry[cell] || !((cell % side && dry[cell - 1]) || ((cell + 1) % side && dry[cell + 1]) || dry[cell - side] || dry[cell + side])) continue;
    edge.push(cell);
  }
  for (let ring = 0; ring < SHORE_CELLS; ring++) {
    const next = new Map<number, number>();
    for (const cell of edge) around(cell, side, shore => {
      if (reach[shore] !== NO_WATER || next.has(shore)) return;
      next.set(shore, meanAround(reach, side, shore));
    });
    for (const [cell, level] of next) {
      reach[cell] = level;
      let lowest = Math.round(level);
      around(cell, side, near => { if (dry[near]) lowest = Math.min(lowest, ground[near]! - 1); });
      water[cell] = Math.max(lowest, NO_WATER + 1);
    }
    edge = [...next.keys()];
  }
}

/** Guess the ground from the painted pixels (RGBA, `side` × `side`). */
export function groundFromPixels(terrain: TerrainData, pixels: Uint8Array | Uint8ClampedArray, side: number): GroundData {
  const kinds = new Uint8Array(side * side);
  for (let pixel = 0; pixel < kinds.length; pixel++) kinds[pixel] = paintKind(pixels[pixel * 4]!, pixels[pixel * 4 + 1]!, pixels[pixel * 4 + 2]!);
  const { biomeSide, biome, main } = biomes(pixels, side, kinds);
  const [heightSide, heights] = storedHeights(terrain, MAX_GROUND_WATER_SIDE);
  return {
    worldSize: Math.round(-2 * terrain.metadata.origin[0]), heightScale: HEIGHT_SCALE, heightOffset: HEIGHT_OFFSET,
    heightSide, heights,
    splatSide: side, ...splats(pixels, side, kinds, main, biomeSide),
    biomeSide, biome,
    waterSide: heightSide, water: waterLevels(pixels, side, kinds, heights, heightSide),
    paths: [],
  };
}

/** Guess the ground of a terrain that has only the painted picture. */
export async function groundFromSurface(terrain: TerrainData): Promise<GroundData> {
  const { surfaceWidth, surfaceHeight } = terrain.metadata, side = Math.min(Math.max(surfaceWidth, surfaceHeight), MAX_GROUND_SPLAT_SIDE);
  const image = await createImageBitmap(new Blob([terrain.surface as Uint8Array<ArrayBuffer>], { type: 'image/png' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const context = new OffscreenCanvas(side, side).getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('The terrain surface could not be read');
  // Mixed colors would look like other paint.
  context.imageSmoothingEnabled = false;
  context.drawImage(image, 0, 0, side, side);
  image.close();
  return groundFromPixels(terrain, context.getImageData(0, 0, side, side).data, side);
}

/** The terrain, with a guessed ground when its file has none. This takes about
 * a quarter of a second, so only the worker does it. */
export async function withGround(terrain: TerrainData | null): Promise<TerrainData | null> {
  if (!terrain || terrain.ground) return terrain;
  try {
    return { ...terrain, ground: await groundFromSurface(terrain) };
  } catch (error) {
    // The painted picture is still there.
    console.warn('the ground could not be guessed', error);
    return terrain;
  }
}
