// How good the picture is.

import {
  BACKGROUND_FPS_LEVELS, DETAIL_LEVELS, DISPLAY_FPS, EDGE_LEVELS, EFFECT_LEVELS, FILTER_LEVELS, GRASS_LEVELS, NO_FPS_LIMIT, PRESETS, QUALITY_LEVELS, SHADOW_LEVELS,
  TEXTURE_LEVELS, UPSCALE_LEVELS, WATER_LEVELS, type GraphicsQuality, type Preset,
} from '../../graphics.ts';
import { DISTANCE_DEFAULTS } from '../../utils.ts';
import type { ViewerSettings } from '../settings.ts';
import { inGraphics, levels, NEEDS_RUST, needsRust, own } from './make.ts';
import type { SettingRow } from './types.ts';

const QUALITY = { low: 'Low', medium: 'Medium', high: 'High', ultra: 'Ultra' };
const DETAIL = { low: 'Low', medium: 'Medium', high: 'High', full: ['Always full', 'Full'] } as const;

/** A row that the presets set as well, so it goes back to the chosen preset. */
const inQuality = (key: keyof GraphicsQuality): Pick<SettingRow, 'stores' | 'get' | 'set' | 'base'> =>
  ({ ...inGraphics(key), base: settings => PRESETS[settings.preset][key] });

const changedParts = ({ graphics, preset }: ViewerSettings): number =>
  (Object.keys(PRESETS[preset]) as (keyof GraphicsQuality)[]).filter(key => graphics[key] !== PRESETS[preset][key]).length;

const needsGround = ({ view }: ViewerSettings): string | null => view.terrainMesh && view.terrainTexture ? null : 'Set Terrain to Full first.';

const ROWS: readonly Omit<SettingRow, 'tab'>[] = [
  {
    id: 'quality', label: 'Quality', help: 'How good the picture is. The resolution stays as it is, and each part can still be changed.', words: 'graphics, preset, low settings', quick: 1,
    control: { ...levels(Object.keys(PRESETS) as Preset[], { potato: 'Potato', low: 'Low', medium: 'Medium', high: 'High', ultra: 'Ultra' }), wide: true },
    stores: ['preset'],
    get: ({ preset }) => preset,
    set: (settings, value) => {
      const preset = value as Preset;
      return { ...settings, preset, graphics: { ...settings.graphics, ...PRESETS[preset] } };
    },
    base: () => null,
    state: settings => {
      const count = changedParts(settings);
      return count > 0 ? `${count} changed` : '';
    },
  },
  {
    id: 'resolution', group: 'Speed', label: 'Resolution', help: 'Pixels of the 3D picture. Lower is faster and softer. Names and menus stay sharp.', words: 'render scale, supersampling', preview: true,
    control: { kind: 'slider', min: 40, max: 200, unit: ' %', scale: 'linear', step: 5 }, cost: 'graphics card high', ...inGraphics('resolution'),
  },
  {
    id: 'upscale', label: 'Upscaling', help: 'How a picture with fewer pixels fills the window. FSR 1 keeps the edges sharp.', words: 'dlss, sharp edges',
    control: levels(UPSCALE_LEVELS, { simple: 'Simple', fsr: 'FSR' }),
    needs: ({ graphics }) => graphics.resolution < 100 || graphics.targetFps > 0 ? null : 'Only used below 100 % resolution, or with Keep FPS at.',
    ...inGraphics('upscale'),
  },
  {
    id: 'frameGeneration', label: 'Frame generation', help: 'Experimental. A computed picture between two real ones. Smoother, but the mouse reacts a little later.', words: 'fsr, dlss, amd, nvidia, afmf, interpolation, smooth motion, double fps',
    control: { kind: 'switch' }, ...inGraphics('frameGeneration'),
  },
  {
    id: 'targetFps', label: 'Keep FPS at', help: 'Lowers the resolution for a while when the graphics card is too slow.', words: 'hold frame rate, dynamic resolution',
    control: { kind: 'slider', min: 0, max: 240, unit: '', scale: 'steps', steps: [0, 60, 75, 90, 100, 120, 144, 165, 200, 240], words: { 0: 'Off' } },
    ...inGraphics('targetFps'),
  },
  {
    id: 'maxFps', label: 'Max FPS', help: 'Never draws more pictures than this. Display is the rate of your monitor.', words: 'vsync, fps cap, limit, frame rate',
    control: { kind: 'slider', min: 30, max: NO_FPS_LIMIT, unit: '', scale: 'steps', steps: [30, 45, 60, 75, 90, 100, 120, 144, 165, 200, 240, DISPLAY_FPS, NO_FPS_LIMIT], words: { [DISPLAY_FPS]: 'Display', [NO_FPS_LIMIT]: 'No limit' } },
    ...inGraphics('maxFps'),
  },
  {
    id: 'backgroundFps', label: 'Background FPS', help: 'Most pictures per second while you use another window. Same: as Max FPS.', words: 'in the background, alt tab, limit',
    control: levels(BACKGROUND_FPS_LEVELS, { 15: '15', 30: '30', 60: '60', same: 'Same' }),
    ...inGraphics('backgroundFps'),
  },
  {
    id: 'showFps', label: 'Show FPS', help: 'Pictures per second, at the bottom left.', words: 'perf, frame rate, counter', quick: 9,
    control: { kind: 'switch' }, ...own('fps'),
  },
  {
    id: 'moreNumbers', label: 'More numbers', help: 'Time of each picture, time of day, place of the camera, players, and objects, below the FPS.', words: 'show everything, counters, coordinates, position, frame time',
    control: { kind: 'switch' }, needs: ({ fps }) => fps ? null : 'Turn on Show FPS first.', ...own('stats'),
  },
  {
    id: 'textures', group: 'Textures', label: 'Texture size', help: 'Like the texture quality in Rust. Half takes about 2 GB of memory in a large raid.', words: 'vram',
    control: levels(TEXTURE_LEVELS, { eighth: 'Eighth', quarter: 'Quarter', half: 'Half', full: 'Full' }),
    needs: needsRust, cost: 'memory high', ...inQuality('textures'),
  },
  {
    id: 'filter', label: 'Texture filter', help: 'Sharper floors and walls at a flat angle.', words: 'anisotropic, af',
    control: levels(FILTER_LEVELS, { '1x': 'Off', '2x': '2x', '4x': '4x', '8x': '8x', '16x': '16x' }),
    cost: 'graphics card medium', ...inQuality('filter'),
  },
  {
    id: 'shadowQuality', group: 'Light', label: 'Shadows', help: 'How sharp shadows are, and how often they follow what moves.', words: 'light, shadow',
    control: levels(SHADOW_LEVELS, { off: 'Off', ...QUALITY }),
    cost: 'graphics card medium, CPU medium', ...inQuality('shadowQuality'),
  },
  {
    id: 'shadowDistance', label: 'Shadow distance', help: 'No shadows farther away.', preview: true,
    control: { kind: 'slider', min: 50, max: 800, unit: ' m', scale: 'metres' },
    needs: ({ graphics }) => graphics.shadowQuality === 'off' ? 'Turn on Shadows first.' : null,
    cost: 'graphics card low, CPU low', ...inQuality('shadowDistance'),
  },
  {
    id: 'water', group: 'World', label: 'Water', help: 'High has waves on the shore and currents in rivers.', words: 'sea, ocean',
    control: levels(WATER_LEVELS, { low: 'Simple', medium: 'Medium', high: 'High' }),
    needs: needsGround, cost: 'graphics card medium near water', ...inQuality('water'),
  },
  {
    id: 'treeDistance', label: 'Tree distance', help: 'Also rocks. Bases and players always show, however far.', words: 'view distance, draw distance, trees and rocks up to, tree and rock distance', preview: true,
    control: { kind: 'slider', min: 0, max: DISTANCE_DEFAULTS.max, unit: ' m', scale: 'metres' },
    cost: 'graphics card low, CPU medium', ...inQuality('treeDistance'),
  },
  {
    id: 'trees', label: 'Tree detail', help: 'Detail of trees, rocks, and monuments far away.', words: 'trees and rocks, tree and rock detail, lod, mesh quality',
    control: levels(DETAIL_LEVELS, DETAIL), cost: 'graphics card low', ...inQuality('trees'),
  },
  {
    id: 'detail', label: 'Base detail', help: 'Detail of bases and objects far away.', words: 'mesh quality, lod, objects',
    control: levels(DETAIL_LEVELS, DETAIL), cost: 'graphics card high', ...inQuality('detail'),
  },
  {
    id: 'grass', label: 'Grass', help: 'How many blades grow.',
    control: levels(GRASS_LEVELS, { off: 'Off', low: 'Low', medium: 'Medium', high: 'High' }),
    needs: needsGround, cost: 'graphics card medium on grassland', ...inQuality('grass'),
  },
  {
    id: 'grassDistance', label: 'Grass distance', help: 'How far grass shows. 100 % is 72 m.', preview: true,
    control: { kind: 'slider', min: 25, max: 200, unit: ' %', scale: 'linear', step: 5 },
    needs: settings => needsGround(settings) ?? (settings.graphics.grass === 'off' ? 'Turn on Grass first.' : null),
    cost: 'graphics card low', ...inQuality('grassDistance'),
  },
  {
    id: 'playerDetail', group: 'Players and effects', label: 'Player detail', help: 'Detail of bodies and clothes.', words: 'models, lod',
    control: levels(QUALITY_LEVELS, QUALITY),
    needs: ({ view }, { gameFiles }) => !gameFiles ? NEEDS_RUST : view.realPlayers ? null : 'Set Player models to Rust first.',
    cost: 'graphics card medium, CPU medium', ...inQuality('players'),
  },
  {
    id: 'effects', label: 'Effects', help: 'Explosions, smoke, fire, impacts, and bullets.', words: 'tracers, rockets',
    control: levels(EFFECT_LEVELS, { none: 'None', large: ['Only large ones', 'Large'], all: 'All' }),
    needs: needsRust, cost: 'graphics card medium in a raid', ...inQuality('effects'),
  },
  {
    id: 'particles', label: 'Smoke and particles', help: 'How many particles there are, and how sharp large smoke is.',
    control: levels(QUALITY_LEVELS, QUALITY),
    needs: (settings, page) => needsRust(settings, page) ?? (settings.graphics.effects === 'none' ? 'Turn on Effects first.' : null),
    cost: 'graphics card medium in a raid', ...inQuality('particles'),
  },
  {
    id: 'debris', label: 'Pieces of broken walls', help: 'Off: a wall or a door that breaks is gone at once.', words: 'gibs',
    control: { kind: 'switch' }, needs: needsRust, cost: 'CPU low', ...inQuality('debris'),
  },
  {
    id: 'edges', group: 'Picture', label: 'Smooth edges', help: 'FXAA smooths the finished picture. 2x to 8x is MSAA, which looks at each pixel several times.', words: 'aa, antialiasing',
    control: levels(EDGE_LEVELS, { off: 'Off', fxaa: 'FXAA', '2x': ['MSAA 2x', '2x'], '4x': ['MSAA 4x', '4x'], '8x': ['MSAA 8x', '8x'] }),
    cost: 'graphics card medium, memory low', ...inQuality('edges'),
  },
  {
    id: 'sharpen', label: 'Sharpness', help: 'Makes a soft picture crisp.', words: 'sharpen, cas', preview: true,
    control: { kind: 'slider', min: 0, max: 100, unit: ' %', scale: 'linear', step: 5 }, cost: 'graphics card low', ...inQuality('sharpen'),
  },
];

export const GRAPHICS_ROWS: readonly SettingRow[] = ROWS.map(row => ({ ...row, tab: 'graphics' }));

