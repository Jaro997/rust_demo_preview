// How good the picture is, and how much work it is.

export const TEXTURE_LEVELS = ['eighth', 'quarter', 'half', 'full'] as const;
export const FILTER_LEVELS = ['1x', '2x', '4x', '8x', '16x'] as const;
export const SHADOW_LEVELS = ['off', 'low', 'medium', 'high', 'ultra'] as const;
export const DETAIL_LEVELS = ['low', 'medium', 'high', 'full'] as const;
/** How much work the water is: a flat cheap surface, waves with foam and clouds, or also
 * rolling waves on the shore and currents in the rivers. */
export const WATER_LEVELS = ['low', 'medium', 'high'] as const;
export const GRASS_LEVELS = ['off', 'low', 'medium', 'high'] as const;
export const EDGE_LEVELS = ['off', 'fxaa', '2x', '4x', '8x'] as const;
export const EFFECT_LEVELS = ['none', 'large', 'all'] as const;
export const UPSCALE_LEVELS = ['simple', 'fsr'] as const;
export const QUALITY_LEVELS = ['low', 'medium', 'high', 'ultra'] as const;
/** Frames per second. `same` is the usual limit. */
export const BACKGROUND_FPS_LEVELS = ['15', '30', '60', 'same'] as const;
/** Values of `maxFps` above every real one: the rate of the monitor, and no limit. */
export const DISPLAY_FPS = 1000, NO_FPS_LIMIT = 1001;
type Quality = typeof QUALITY_LEVELS[number];

/** What a preset sets. */
export interface GraphicsQuality {
  /** Size of the textures of the installed game, as in the options of Rust. */
  textures: typeof TEXTURE_LEVELS[number];
  /** Anisotropic filter: samples for surfaces seen at a flat angle. */
  filter: typeof FILTER_LEVELS[number];
  /** Size of the shadow maps, and how often and how exactly they are drawn. */
  shadowQuality: typeof SHADOW_LEVELS[number];
  /** Metres up to which there are shadows. */
  shadowDistance: number;
  water: typeof WATER_LEVELS[number];
  /** Metres up to which trees and rocks show. */
  treeDistance: number;
  /** How early far models get fewer triangles or disappear. */
  detail: typeof DETAIL_LEVELS[number];
  /** The same for trees, rocks, and monuments. */
  trees: typeof DETAIL_LEVELS[number];
  /** How many blades grow. */
  grass: typeof GRASS_LEVELS[number];
  /** Percent of the usual distance up to which grass shows. */
  grassDistance: number;
  /** Detail of the bodies and clothes. */
  players: Quality;
  /** Explosions, smoke, fire, impacts, and bullets. */
  effects: typeof EFFECT_LEVELS[number];
  /** How many particles an effect has, and how sharp large smoke is. */
  particles: Quality;
  /** Pieces that fly around when a wall or another thing breaks. */
  debris: boolean;
  /** Smooth edges: a filter on the picture, or samples of each pixel. */
  edges: typeof EDGE_LEVELS[number];
  /** Percent of the strongest sharpening. */
  sharpen: number;
}

export interface GraphicsSettings extends GraphicsQuality {
  /** Percent of the pixels of the window, along each side. No preset changes it. */
  resolution: number;
  /** How a picture with fewer pixels fills the window. */
  upscale: typeof UPSCALE_LEVELS[number];
  /** The weapon and the hands of a player whose eyes the camera uses. */
  hands: boolean;
  /** Show a computed picture between two drawn ones. */
  frameGeneration: boolean;
  /** Frame rate that the resolution goes down for, or 0. */
  targetFps: number;
  /** Most frames per second, and the same while another window is in use. */
  maxFps: number;
  backgroundFps: typeof BACKGROUND_FPS_LEVELS[number];
}

export const PRESETS = {
  potato: {
    textures: 'eighth', filter: '2x', shadowQuality: 'off', shadowDistance: 140, water: 'low', treeDistance: 400, detail: 'low', trees: 'low',
    grass: 'off', grassDistance: 50, players: 'low', effects: 'large', particles: 'low', debris: false, edges: 'fxaa', sharpen: 60,
  },
  low: {
    textures: 'eighth', filter: '2x', shadowQuality: 'low', shadowDistance: 140, water: 'low', treeDistance: 600, detail: 'low', trees: 'low',
    grass: 'off', grassDistance: 50, players: 'low', effects: 'all', particles: 'low', debris: false, edges: 'fxaa', sharpen: 50,
  },
  medium: {
    textures: 'quarter', filter: '2x', shadowQuality: 'medium', shadowDistance: 300, water: 'medium', treeDistance: 800, detail: 'medium', trees: 'medium',
    grass: 'low', grassDistance: 75, players: 'medium', effects: 'all', particles: 'medium', debris: true, edges: '2x', sharpen: 0,
  },
  // Textures of half the size take three times the memory: about 2 GB in a large raid.
  high: {
    textures: 'quarter', filter: '4x', shadowQuality: 'high', shadowDistance: 560, water: 'high', treeDistance: 1000, detail: 'high', trees: 'high',
    grass: 'high', grassDistance: 125, players: 'high', effects: 'all', particles: 'high', debris: true, edges: '4x', sharpen: 0,
  },
  ultra: {
    textures: 'full', filter: '16x', shadowQuality: 'ultra', shadowDistance: 800, water: 'high', treeDistance: 1400, detail: 'full', trees: 'full',
    grass: 'high', grassDistance: 175, players: 'ultra', effects: 'all', particles: 'ultra', debris: true, edges: '8x', sharpen: 0,
  },
} as const satisfies Record<string, GraphicsQuality>;
export type Preset = keyof typeof PRESETS;

export const defaultGraphics = (): GraphicsSettings => ({ ...PRESETS.high, resolution: 100, upscale: 'fsr', hands: true, frameGeneration: false, targetFps: 0, maxFps: DISPLAY_FPS, backgroundFps: '60' });

/** The preset that differs least from these settings. */
export function nearestPreset(graphics: GraphicsQuality): Preset {
  const names = Object.keys(PRESETS) as Preset[];
  const differences = (preset: GraphicsQuality): number => (Object.keys(preset) as (keyof GraphicsQuality)[]).filter(key => preset[key] !== graphics[key]).length;
  return names.reduce((best, name) => differences(PRESETS[name]) < differences(PRESETS[best]) ? name : best);
}

/** Largest deviation of a simplified far-away model from the full one, in pixels. Zero
 * always draws full detail. */
export const DETAIL_PIXELS: Readonly<Record<GraphicsSettings['detail'], number>> = { low: 0.5, medium: 0.25, high: 0.125, full: 0 };
/** The same for what stands on the map, which has too much of everything for full detail. */
export const TREE_PIXELS: Readonly<Record<GraphicsSettings['trees'], number>> = { low: 2, medium: 1.2, high: 0.8, full: 0.4 };

/** The sides of all textures against those of the level `quarter`. */
export const TEXTURE_SHARES: Readonly<Record<GraphicsSettings['textures'], number>> = { eighth: 0.5, quarter: 1, half: 2, full: 4 };

/** Pixels of a shadow map on each side, and milliseconds between two pictures of what moves. */
export const SHADOW_MAPS: Readonly<Record<Exclude<GraphicsSettings['shadowQuality'], 'off'>, { readonly side: number; readonly rest: number }>> = {
  low: { side: 1024, rest: 30 }, medium: { side: 1536, rest: 15 }, high: { side: 2048, rest: 15 }, ultra: { side: 3072, rest: 7 },
};

/** Share of all blades of grass. */
export const GRASS_SHARES: Readonly<Record<GraphicsSettings['grass'], number>> = { off: 0, low: 0.35, medium: 0.65, high: 1 };

export const EDGE_SAMPLES: Readonly<Record<GraphicsSettings['edges'], number>> = { off: 0, fxaa: 0, '2x': 2, '4x': 4, '8x': 8 };
