import * as THREE from 'three';
import type { GroundData } from '../../replay/groundTypes.ts';
import type { Vec3 } from '../../replay/types.ts';
import { GROUND_LAYERS } from './groundTextures.ts';

// The colour of the ground from far away, for the snow, grass, and sand that the game
// lays on top of rocks. One small picture of the whole map is enough for that.

/** Texels along one side of the map. */
const SIDE = 512;
/** Rows that are worked out at a time. */
const ROWS = 64;
/** Mean linear colour and mean height of each ground layer in the game's pictures. */
const LAYER_MEANS: readonly { readonly color: Vec3; readonly height: number }[] = [
  { color: [0.221, 0.196, 0.132], height: 0.485 },
  { color: [0.61, 0.627, 0.629], height: 0.405 },
  { color: [0.387, 0.354, 0.286], height: 0.53 },
  { color: [0.247, 0.266, 0.281], height: 0.469 },
  { color: [0.253, 0.2, 0.134], height: 0.51 },
  { color: [0.203, 0.181, 0.156], height: 0.392 },
  { color: [0.196, 0.224, 0.241], height: 0.375 },
  { color: [0.272, 0.291, 0.271], height: 0.379 },
];
const BIOMES = 5;

const empty = new THREE.DataTexture(new Uint8Array(4), 1, 1);
empty.needsUpdate = true;

/** Uniforms that every material with a cover shares. */
export const groundCover: Readonly<Record<'groundCover' | 'groundCoverScale', THREE.IUniform>> = {
  groundCover: { value: empty },
  /** One divided by the side of the world. Zero without a ground: nothing is covered. */
  groundCoverScale: { value: 0 },
};

/** Colour of each layer in each biome. */
function layerColors(): Float32Array {
  const colors = new Float32Array(LAYER_MEANS.length * BIOMES * 3);
  LAYER_MEANS.forEach(({ color, height }, layer) => {
    const { tint, overlay } = GROUND_LAYERS[layer];
    for (let biome = 0; biome < BIOMES; biome++) {
      const over = overlay[biome];
      const share = over ? Math.min(1, (height + over.factor) ** over.falloff) * over.opacity : 0;
      for (let k = 0; k < 3; k++) colors[(layer * BIOMES + biome) * 3 + k] = color[k] * tint[biome][k] * (1 - share) + (over?.color[k] ?? 0) * share;
    }
  });
  return colors;
}

const toSrgb = (value: number): number => Math.round(255 * (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055));
/** Steps of the table that turns linear light into stored values. */
const STEPS = 4096;

/** Fill some rows of the picture. */
function paintRows(out: Uint8Array, ground: GroundData, colors: Float32Array, table: Uint8Array, from: number, to: number): void {
  const { splatSide, splat0, splat1, biomeSide, biome } = ground;
  const weights = new Float32Array(BIOMES);
  for (let row = from; row < to; row++) {
    const splatRow = Math.floor((row + 0.5) / SIDE * splatSide) * splatSide;
    const biomeRow = Math.floor((row + 0.5) / SIDE * biomeSide) * biomeSide;
    for (let column = 0; column < SIDE; column++) {
      const splat = (splatRow + Math.floor((column + 0.5) / SIDE * splatSide)) * 4;
      const zone = (biomeRow + Math.floor((column + 0.5) / SIDE * biomeSide)) * 4;
      let rest = 255;
      for (let k = 0; k < 4; k++) { weights[k] = biome[zone + k]; rest -= biome[zone + k]; }
      weights[4] = Math.max(0, rest);
      let r = 0, g = 0, b = 0;
      for (let layer = 0; layer < 8; layer++) {
        const weight = layer < 4 ? splat0[splat + layer] : splat1[splat + layer - 4];
        if (weight === 0) continue;
        for (let k = 0; k < BIOMES; k++) {
          const share = weight * weights[k];
          if (share === 0) continue;
          const at = (layer * BIOMES + k) * 3;
          r += colors[at] * share; g += colors[at + 1] * share; b += colors[at + 2] * share;
        }
      }
      const to = (row * SIDE + column) * 4;
      const scale = (STEPS - 1) / 65025;
      out[to] = table[Math.min(STEPS - 1, Math.round(r * scale))];
      out[to + 1] = table[Math.min(STEPS - 1, Math.round(g * scale))];
      out[to + 2] = table[Math.min(STEPS - 1, Math.round(b * scale))];
      out[to + 3] = 255;
    }
  }
}

let latest: GroundData | null = null;

/** Take the ground of another map. The covers change once their colours are worked
 * out, a few milliseconds at a time; resolves to true then. */
export async function setGroundCover(ground: GroundData | null): Promise<boolean> {
  if (ground === latest) return false;
  latest = ground;
  const { groundCover: map, groundCoverScale: scale } = groundCover;
  scale.value = 0;
  if (map.value !== empty) { (map.value as THREE.Texture).dispose(); map.value = empty; }
  if (!ground) return true;
  const colors = layerColors();
  const table = Uint8Array.from({ length: STEPS }, (_, step) => toSrgb(step / (STEPS - 1)));
  const pixels = new Uint8Array(SIDE * SIDE * 4);
  for (let row = 0; row < SIDE; row += ROWS) {
    paintRows(pixels, ground, colors, table, row, row + ROWS);
    await new Promise(resolve => { setTimeout(resolve, 0); });
    if (latest !== ground) return false;
  }
  const texture = new THREE.DataTexture(pixels, SIDE, SIDE);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  map.value = texture;
  scale.value = 1 / ground.worldSize;
  return true;
}
