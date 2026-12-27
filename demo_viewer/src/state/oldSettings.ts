// Reads the settings of the versions before, which stored every value under one key.

import { DISPLAY_FPS, nearestPreset, NO_FPS_LIMIT, PRESETS } from '../graphics.ts';
import { DISTANCE_DEFAULTS } from '../utils.ts';
import { defaultSettings, type ViewerSettings } from './settings.ts';

/** The standards of that time. They stay as they are when the present ones change. */
const oldStandard = () => ({
  graphics: {
    textures: 'quarter', filter: '4x', shadowQuality: 'high', shadowDistance: 560, water: 'high', viewDistance: 125, detail: 'high', trees: 'high',
    grass: 'high', grassDistance: 125, players: 'high', effects: 'all', particles: 'high', debris: true, edges: '4x', sharpen: 0, resolution: 100, upscale: 'fsr',
    hands: true, targetFps: 'off', maxFps: 'display', backgroundFps: '60',
  },
  view: {
    clan: true, labels: false, showWiresPipes: false, showPlayers: true, showBuildings: true, showDoors: true, showDeployables: true,
    showPrefabs: true, earlyBases: true, overlayPlayers: false, terrainMesh: true, terrainWireframe: false, terrainTexture: true, realPlayers: true, smoothMovement: true,
  },
  labels: { showPlayerLabels: true, playerGear: false, playerBelt: false },
  nameDistance: 100, dotDistance: 500, decorDistance: 800, fov: 60, sensitivity: 100, flySpeed: 25,
  sound: true, volume: 50, gameVolume: 100, voiceVolume: 100, ambientVolume: 60,
  hints: true, fps: false, stats: false, seconds: false, oneList: false,
});

/** Copy the known values of the right type from `stored` into `target`. */
function merge<T extends object>(target: T, stored: unknown): T {
  if (typeof stored !== 'object' || stored === null) return target;
  const values = stored as Record<string, unknown>;
  for (const key of Object.keys(target) as (keyof T & string)[]) {
    const value = values[key], current = target[key];
    if (typeof current === 'object' && current !== null) merge(current, value);
    else if (typeof value === typeof current && (typeof value !== 'number' || Number.isFinite(value))) target[key] = value as T[typeof key];
  }
  return target;
}

/** Bring graphics of a still older version to the names above. */
function upgradeGraphics(stored: unknown): unknown {
  if (typeof stored !== 'object' || stored === null) return stored;
  const { shadows, grass, ...rest } = stored as Record<string, unknown>;
  // Since there is a quality of the shadows, the names are the ones above.
  if (rest.shadowQuality !== undefined) return stored;
  return {
    ...rest,
    ...(shadows === false && { shadowQuality: 'off' }),
    ...(typeof grass === 'boolean' && { grass: grass ? 'high' : 'off' }),
    // One value was for both.
    grassDistance: rest.viewDistance, trees: rest.detail,
  };
}

/** Values that differ from the old standard were chosen by the user. All others get the
 * present standard. */
function chosen<T extends object>(old: T, standard: T): Partial<T> {
  return Object.fromEntries(Object.entries(old).filter(([key, value]) => value !== standard[key as keyof T])) as Partial<T>;
}

/** The present settings from an old file. Levels and numbers are not checked yet. */
export function fromOldSettings(stored: unknown): ViewerSettings {
  const file = (typeof stored === 'object' ? stored : null) as { graphics?: unknown; view?: { simpleGraphics?: unknown } } | null;
  const start = oldStandard(), standard = oldStandard();
  // The first versions had one switch for slow graphics cards.
  if (file?.graphics === undefined && file?.view?.simpleGraphics === true) merge(start.graphics, { ...PRESETS.low, viewDistance: 75 });
  const { graphics, view, labels, decorDistance, hints, sensitivity, flySpeed, ...rest } = merge(start, { ...file, graphics: upgradeGraphics(file?.graphics) });
  // The squares ended before the names, which showed all the same.
  rest.dotDistance = Math.max(rest.dotDistance, rest.nameDistance);
  // The counters showed the frame rate as well.
  rest.fps ||= rest.stats;
  // The presets changed the resolution too, so nobody knows who chose it.
  const { viewDistance, maxFps, targetFps, resolution: _, ...quality } = graphics;
  const now = defaultSettings();
  const present = {
    ...now.graphics, ...quality,
    // Two values were for one distance.
    treeDistance: Math.min(DISTANCE_DEFAULTS.max, Math.round(viewDistance / 100 * decorDistance)),
    maxFps: maxFps === 'display' ? DISPLAY_FPS : maxFps === 'unlimited' ? NO_FPS_LIMIT : Number(maxFps) || now.graphics.maxFps,
    targetFps: Number(targetFps) || 0,
  } as ViewerSettings['graphics'];
  return {
    ...now,
    ...chosen(rest, standard as unknown as typeof rest),
    // The hand is used to these two, whatever the standard is.
    sensitivity, flySpeed,
    hintLevel: hints ? now.hintLevel : 'off',
    view: { ...now.view, ...chosen(view, standard.view) },
    labels: { ...now.labels, ...chosen(labels, standard.labels) },
    graphics: present,
    preset: nearestPreset(present),
  };
}
