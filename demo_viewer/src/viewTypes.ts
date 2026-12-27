import type { Vec3 } from './replay/types.ts';

/** Every render category the asset catalog assigns to a prefab. */
export const RENDER_CATEGORIES = ['building', 'deployable', 'player', 'vehicle', 'projectile', 'excluded', 'unknown'] as const;
export type RenderCategory = (typeof RENDER_CATEGORIES)[number];

/** Renderer-space position and category for a live scene visual. */
export interface SceneVisual {
  entity: string;
  category: RenderCategory | null;
  position: Vec3 | null;
}

/** View toggles shared by the UI store and the scene. */
export interface ViewToggles {
  clan: boolean;
  labels: boolean;
  /** A line from the eyes of each player to what he looks at. */
  lookLines: boolean;
  showWiresPipes: boolean;
  showPlayers: boolean;
  /** Draw players as the game does, with their clothes and movements. Needs the
   * installed game. Off shows plain bodies in the colours of the clans. */
  realPlayers: boolean;
  showBuildings: boolean;
  showDoors: boolean;
  showDeployables: boolean;
  showPrefabs: boolean;
  /** Show bases that stood before the recording from its first moment. */
  earlyBases: boolean;
  overlayPlayers: boolean;
  /** Draw movements between two recorded positions. Off shows each recorded
   * position as soon as it arrives. */
  smoothMovement: boolean;
  terrainMesh: boolean;
  terrainWireframe: boolean;
  terrainTexture: boolean;
}

/** Player label toggles shared by the UI store and the scene. */
export interface PlayerLabelToggles {
  showPlayerLabels: boolean;
  playerGear: boolean;
  playerBelt: boolean;
}

/** Whose names show while the camera looks through the eyes of a player. */
export type EyesNames = 'group' | 'all' | 'none';

/** What the picture tells about players, on top of the single toggles. */
export interface InfoRules {
  /** The key I took all names, squares, and lines away. */
  infoHidden: boolean;
  eyesNames: EyesNames;
  /** Names and squares show through walls. */
  wallNames: boolean;
}
