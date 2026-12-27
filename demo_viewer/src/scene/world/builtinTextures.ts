import * as THREE from 'three';
import { BAKED, TextureBaker, bakeMaterial } from './textureBaker.ts';
import { FINISH_SHADER, LAYER_PICTURES, MAX_SHEETS, ROAD_PICTURE, SHEET_SHADERS, joinShader, type Picture, type Sheet } from './builtinShaders.ts';

/** Side of a layer in texels. */
const SIDE = 1024;
const LAYERS = LAYER_PICTURES.length;

type Rgb = readonly [number, number, number];
interface Finish {
  /** Mean colour, linear. It stands in until the picture is drawn. */
  readonly mean: Rgb;
  readonly smoothness: number;
  /** Height of the shape in texels at {@link SIDE}. */
  readonly relief: number;
  /** Added to the height, for the same mean as in the game. */
  readonly lift: number;
  /** Factor that brings the mean colour of the program to `mean`. */
  readonly balance: Rgb;
}

/** In the order of the layers. The means are those of the game's own textures, so
 * that the same tints suit both. */
const FINISHES: readonly Finish[] = [
  { mean: [0.232, 0.208, 0.140], smoothness: 0.03, relief: 40, lift: 0.09, balance: [1.07, 1.1, 1.19] },
  { mean: [0.623, 0.638, 0.639], smoothness: 0.15, relief: 45, lift: 0, balance: [1, 1.01, 1] },
  { mean: [0.402, 0.368, 0.301], smoothness: 0.06, relief: 62, lift: 0.05, balance: [1.04, 1.05, 1.08] },
  { mean: [0.264, 0.284, 0.303], smoothness: 0.03, relief: 54, lift: -0.08, balance: [1.07, 1.11, 1.15] },
  { mean: [0.279, 0.222, 0.150], smoothness: 0.02, relief: 14, lift: 0.21, balance: [1.58, 1.53, 2.35] },
  { mean: [0.224, 0.204, 0.180], smoothness: 0.02, relief: 18, lift: 0.1, balance: [1.57, 1.75, 1.96] },
  { mean: [0.207, 0.236, 0.253], smoothness: 0.05, relief: 26, lift: 0, balance: [1.06, 1.11, 1.23] },
  { mean: [0.291, 0.306, 0.288], smoothness: 0.04, relief: 22, lift: 0.19, balance: [1.07, 1.09, 1.15] },
];
const ROAD: Finish = { mean: [0.098, 0.096, 0.091], smoothness: 0.33, relief: 5, lift: 0, balance: [1.03, 1.06, 1.06] };

/** Hands the page back between two pieces of work. */
const pause = (): Promise<void> => new Promise(resolve => { setTimeout(resolve, 4); });

/** The pictures of the ground that need no game. */
export interface BuiltinTextures {
  /** 16 layers: see `GROUND_GLSL`. */
  readonly layers: THREE.Texture;
  readonly roadAlbedo: THREE.Texture;
  readonly roadNormal: THREE.Texture;
  /** Settles when the pictures are complete. Until then they show their mean colours. */
  readonly ready: Promise<void>;
  dispose(): void;
}

/** Make the pictures. They can be used at once and gain their details within some
 * frames, since building the programs takes a moment. */
export function bakeBuiltin(renderer: THREE.WebGLRenderer): BuiltinTextures {
  const baker = new TextureBaker(renderer);
  const colored = { ...BAKED, colorSpace: THREE.SRGBColorSpace };
  const layers = new THREE.WebGLArrayRenderTarget(SIDE, SIDE, LAYERS * 2, colored);
  const roadColor = new THREE.WebGLRenderTarget(SIDE, SIDE * 2, colored);
  const roadSurface = new THREE.WebGLRenderTarget(SIDE, SIDE * 2, BAKED);
  const targets = [layers, roadColor, roadSurface];
  let disposed = false;

  const flatten = (): void => {
    FINISHES.forEach(({ mean, smoothness }, index) => {
      baker.fill([...mean, 0.5], layers, index, false);
      baker.fill([smoothness, 0.5, 0.9, 0.5], layers, LAYERS + index, index === LAYERS - 1);
    });
    baker.fill([...ROAD.mean, 1], roadColor);
    baker.fill([0.5, 0.5, ROAD.smoothness, 1], roadSurface);
  };

  const paint = async (): Promise<void> => {
    // The sheets need fractions below zero.
    if (!renderer.extensions.has('EXT_color_buffer_float')) return;
    const uniforms = {
      periodsX: { value: new THREE.Vector4() }, periodsY: { value: new THREE.Vector4() },
      seed: { value: 0 }, octaves: { value: 0 }, warp: { value: 0 }, shear: { value: 0 }, amount: { value: 1 },
      shape: { value: new THREE.Vector3() }, warpMap: { value: null as THREE.Texture | null },
      sheets: { value: [] as THREE.Texture[] }, part: { value: 0 }, one: { value: 1 },
      colorMap: { value: null as THREE.Texture | null }, shapeMap: { value: null as THREE.Texture | null },
      relief: { value: 1 }, lift: { value: 0 }, balance: { value: new THREE.Vector3() },
    };
    const program = (shader: string): THREE.RawShaderMaterial => bakeMaterial(shader, uniforms);
    const kinds = { cloud: program(SHEET_SHADERS.cloud), cells: program(SHEET_SHADERS.cells), marks: program(SHEET_SHADERS.marks), pebbles: program(SHEET_SHADERS.pebbles) };
    const finish = program(FINISH_SHADER);
    const joins = [...LAYER_PICTURES, ROAD_PICTURE].map(picture => program(joinShader(picture)));
    const materials = [...Object.values(kinds), finish, ...joins];
    const plain = { depthBuffer: false, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter };
    const table = (height: number): { sheets: THREE.WebGLRenderTarget[]; color: THREE.WebGLRenderTarget; shape: THREE.WebGLRenderTarget } => ({
      sheets: Array.from({ length: MAX_SHEETS }, () => new THREE.WebGLRenderTarget(SIDE, height, { ...plain, type: THREE.HalfFloatType })),
      color: new THREE.WebGLRenderTarget(SIDE, height, plain),
      shape: new THREE.WebGLRenderTarget(SIDE, height, plain),
    });
    const tables = [table(SIDE), table(SIDE * 2)];
    const release = ({ sheets, color, shape }: (typeof tables)[0]): void => {
      for (const target of [...sheets, color, shape]) target.dispose();
    };
    const drawSheet = (sheet: Sheet, on: THREE.WebGLRenderTarget, warp: THREE.Texture): void => {
      const pairs = [0, 1, 2, 3].map(index => sheet.periods[index] ?? 1).map(period => typeof period === 'number' ? [period, period] : period);
      uniforms.periodsX.value.fromArray(pairs.map(pair => pair[0]));
      uniforms.periodsY.value.fromArray(pairs.map(pair => pair[1]));
      uniforms.seed.value = sheet.seed;
      uniforms.octaves.value = sheet.octaves ?? 1;
      uniforms.warp.value = sheet.warp ?? 0;
      uniforms.shear.value = sheet.shear ?? 0;
      uniforms.amount.value = sheet.amount ?? 1;
      uniforms.shape.value.fromArray(sheet.shape ?? [0, 0, 0]);
      uniforms.warpMap.value = warp;
      baker.draw(kinds[sheet.kind], on);
    };
    const drawPicture = async (picture: Picture, join: THREE.Material, { sheets, color, shape }: (typeof tables)[0], { relief, lift, balance }: Finish): Promise<void> => {
      for (const [index, sheet] of picture.sheets.entries()) {
        // A sheet cannot bend itself, and the first one is never bent.
        drawSheet(sheet, sheets[index], sheets[index ? 0 : 1].texture);
        if (index % 3 === 2) await pause();
      }
      uniforms.sheets.value = sheets.map(sheet => sheet.texture);
      [color, shape].forEach((target, part) => {
        uniforms.part.value = part;
        baker.draw(join, target);
      });
      uniforms.colorMap.value = color.texture;
      uniforms.shapeMap.value = shape.texture;
      uniforms.relief.value = relief * SIDE / 1024;
      uniforms.lift.value = lift;
      uniforms.balance.value.fromArray(balance);
    };
    const drawFinish = (part: number, target: THREE.WebGLRenderTarget, layer: number, mipmaps: boolean): void => {
      uniforms.part.value = part;
      baker.draw(finish, target, layer, mipmaps);
    };
    try {
      await baker.compile(materials);
      for (const [index, picture] of LAYER_PICTURES.entries()) {
        await pause();
        if (disposed) return;
        await drawPicture(picture, joins[index], tables[0], FINISHES[index]);
        if (disposed) return;
        drawFinish(0, layers, index, false);
        drawFinish(1, layers, LAYERS + index, index === LAYERS - 1);
      }
      await pause();
      if (disposed) return;
      // The road needs twice the room, so this comes first.
      release(tables[0]);
      await drawPicture(ROAD_PICTURE, joins[LAYERS], tables[1], ROAD);
      if (disposed) return;
      drawFinish(2, roadColor, 0, true);
      drawFinish(3, roadSurface, 0, true);
    } finally {
      for (const material of materials) material.dispose();
      tables.forEach(release);
    }
  };

  const fill = (): Promise<void> => {
    flatten();
    return paint();
  };
  // The renderer listens first, so it can draw again by then.
  const restore = (): void => { void fill(); };
  const canvas = renderer.domElement;
  canvas.addEventListener('webglcontextrestored', restore);
  return {
    layers: layers.texture,
    roadAlbedo: roadColor.texture,
    roadNormal: roadSurface.texture,
    ready: fill(),
    dispose: () => {
      disposed = true;
      canvas.removeEventListener('webglcontextrestored', restore);
      for (const target of targets) target.dispose();
      baker.dispose();
    },
  };
}
