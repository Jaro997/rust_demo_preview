import type { Vec3 } from '../../replay/types.ts';

// Reader for the files that tell what a prefab of the map consists of.
// docs/game-files.md describes the format.

/** One model of a prefab and the places where it stands. */
export interface SceneGroup {
  /** Name of the model on the asset server. */
  readonly model: string;
  /** Bounding sphere of the model. */
  readonly center: Vec3;
  readonly radius: number;
  /** Its places in `PrefabScene.places`. */
  readonly first: number;
  readonly count: number;
  /** Number of the only biome in which it stands. */
  readonly biome?: number;
  /** Metres beyond which the game hides it. */
  readonly end?: number;
}

/** Limits of the scale that the game gives what it spawns, for each axis. */
export interface Growth {
  readonly least: Vec3;
  readonly most: Vec3;
}

export interface PrefabScene {
  /** Lowercase path of the prefab in the game. */
  readonly path: string;
  /** Bounding sphere of everything, in the frame of the prefab. */
  readonly center: Vec3;
  readonly radius: number;
  /** Model that stands in for all others from far away. */
  readonly shell: string | null;
  /** Scale of the prefab's root, which the places contain. */
  readonly root?: Vec3;
  readonly growth?: Growth;
  /** Looks of an ore after the first one, which players have mined a part of. */
  readonly stages?: readonly Pick<SceneGroup, 'model' | 'center' | 'radius'>[];
  readonly groups: readonly SceneGroup[];
  /** Twelve numbers for each place: the x, y, and z axes and the position. */
  readonly places: Float32Array;
}

/** Numbers of one place. */
export const PLACE_SIZE = 12;

const MAGIC = 0x53504452; // "RDPS"
const VERSION = 1;
const HEAD = 16;

/** The scene of an ore at a stage of the recording. */
export function atStage(scene: PrefabScene, stage: number): PrefabScene {
  const look = scene.stages?.[Math.min(stage, scene.stages.length) - 1];
  return look ? { ...scene, center: look.center, radius: look.radius, groups: [{ ...look, first: 0, count: 1 }] } : scene;
}

/** Read a scene file. The places are a view into `file`. */
export function parsePrefabScene(file: ArrayBuffer): PrefabScene {
  const fail = (): never => { throw new Error('invalid prefab scene'); };
  if (file.byteLength < HEAD) fail();
  const [magic, version, length] = new Uint32Array(file, 0, 4);
  if (magic !== MAGIC || version !== VERSION || length % 4 !== 0 || HEAD + length > file.byteLength) fail();
  const record = JSON.parse(new TextDecoder().decode(new Uint8Array(file, HEAD, length))) as Omit<PrefabScene, 'places'>;
  const places = new Float32Array(file, HEAD + length);
  if (!record.groups.length || record.groups.some(({ first, count }) => (first + count) * PLACE_SIZE > places.length)) fail();
  return { ...record, places };
}
