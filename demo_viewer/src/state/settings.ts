// The viewer settings that the page remembers between demos.

import { DEFAULT_CAMERA_FOV, DEFAULT_CAMERA_SPEED } from '../scene/camera.ts';
import { defaultGraphics, type GraphicsSettings, type Preset } from '../graphics.ts';
import type { EyesNames, PlayerLabelToggles, ViewToggles } from '../viewTypes.ts';
import { DISTANCE_DEFAULTS } from '../utils.ts';

/** When the line with the keys shows. */
export type HintLevel = 'change' | 'always' | 'off';

export interface ViewerSettings {
  /** Preset that was chosen last. It stays the base when single values change. */
  preset: Preset;
  graphics: GraphicsSettings;
  view: ViewToggles;
  labels: PlayerLabelToggles;
  /** The key I hides all information about players in the picture. The settings under
   * it stay as they are. */
  infoHidden: boolean;
  eyesNames: EyesNames;
  /** Names and squares show through walls. */
  wallNames: boolean;
  /** The mouse up looks down. */
  invertLook: boolean;
  hintLevel: HintLevel;
  /** Names are readable up to this distance in metres. */
  nameDistance: number;
  /** Players farther away show as a small square up to this distance. */
  dotDistance: number;
  fov: number;
  /** Look speed in percent of the default. */
  sensitivity: number;
  /** Fly speed at the start of a demo. */
  flySpeed: number;
  /** Play the sounds of the installed game and the voice chat. */
  sound: boolean;
  /** Levels in percent: of everything, of the game, and of the voice chat. */
  volume: number;
  gameVolume: number;
  voiceVolume: number;
  /** Wind, waves, and animals. They are part of the game sounds as well. */
  ambientVolume: number;
  /** Show the frame rate. */
  fps: boolean;
  /** Show the frame rate, the camera position, and counters. */
  stats: boolean;
  /** Show times in seconds, as the `demo` commands of Rust count them. */
  seconds: boolean;
  /** Show the other players in one list, without a group for each clan. */
  oneList: boolean;
}

export function defaultSettings(): ViewerSettings {
  return {
    preset: 'high',
    graphics: defaultGraphics(),
    view: {
      clan: true,
      labels: false,
      lookLines: false,
      showWiresPipes: false,
      showPlayers: true,
      showBuildings: true,
      showDoors: true,
      showDeployables: true,
      showPrefabs: true,
      earlyBases: true,
      overlayPlayers: false,
      terrainMesh: true,
      terrainWireframe: false,
      terrainTexture: true,
      realPlayers: true,
      smoothMovement: true,
    },
    labels: { showPlayerLabels: true, playerGear: false, playerBelt: false },
    infoHidden: false,
    eyesNames: 'group',
    wallNames: true,
    invertLook: false,
    hintLevel: 'change',
    nameDistance: DISTANCE_DEFAULTS.full,
    dotDistance: DISTANCE_DEFAULTS.label,
    fov: DEFAULT_CAMERA_FOV,
    sensitivity: 100,
    flySpeed: DEFAULT_CAMERA_SPEED,
    sound: true,
    volume: 50,
    gameVolume: 100,
    voiceVolume: 100,
    ambientVolume: 60,
    fps: false,
    stats: false,
    seconds: false,
    oneList: false,
  };
}
