/** What a path on the ground is. */
export type GroundPathKind = 'road' | 'rail' | 'river' | 'powerline';

/** A road, rail line, river, or power line of the map. */
export interface GroundPath {
  readonly kind: GroundPathKind;
  /** Metres from edge to edge. */
  readonly width: number;
  /** The game's order of size: 0 is the ring road, 1 a side road, 2 a trail. */
  readonly tier: number;
  readonly loop: boolean;
  /** Native x, y, and z of each node. */
  readonly nodes: Float32Array;
}

/** Value of {@link GroundData.water} where there is no water. */
export const NO_WATER = -32768;

/** What the ground of a map is made of. Rows run along native z and columns along
 * native x, both from minus half the world size to plus half. */
export interface GroundData {
  /** Side of the world in metres. */
  readonly worldSize: number;
  /** Metres are `value * heightScale + heightOffset`, also in the water grid. */
  readonly heightScale: number;
  readonly heightOffset: number;
  /** Samples along one side, the outer ones on the border of the world. */
  readonly heightSide: number;
  readonly heights: Int16Array;
  /** Texels along one side. */
  readonly splatSide: number;
  /** Weights of dirt, snow, sand, and rock. All eight sum up to 255. */
  readonly splat0: Uint8Array;
  /** Weights of grass, forest, stones, and gravel. */
  readonly splat1: Uint8Array;
  readonly biomeSide: number;
  /** Weights of arid, temperate, tundra, and arctic. The rest up to 255 is jungle. */
  readonly biome: Uint8Array;
  /** Samples along one side, the outer ones on the border of the world. */
  readonly waterSide: number;
  /** Level of the water surface, or {@link NO_WATER}. Water goes on for some cells
   * under its shore, so the shore is where the ground rises above it. */
  readonly water: Int16Array;
  readonly paths: readonly GroundPath[];
}
