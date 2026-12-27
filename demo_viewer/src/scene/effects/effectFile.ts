// The effect files of the launcher. docs/game-files.md describes them. Lengths,
// directions, and turns have the axes of the game; colours are linear.

import type { Vec3 } from '../../replay/types.ts';
import type { TextureUse } from '../localFiles.ts';

/** Values at even steps of a time from 0 to 1. */
export type Line = readonly number[];
/** A fixed number, a random one between two, one that changes, or a random one
 * between two that change. */
export type Curve = number | readonly [low: number, high: number] | { readonly line: Line; readonly other?: Line };
type Color = readonly [number, number, number, number];
/** Colours at even steps. With `other` a random one between both lines; `pick`
 * takes a random step in place of the time. */
export interface Colors { readonly line: readonly Color[]; readonly other?: readonly Color[]; readonly pick?: boolean }

/** How a particle is painted. */
export interface ParticleLook {
  readonly name: string;
  readonly shader: string;
  readonly map?: TextureUse;
  readonly glowMap?: TextureUse;
  readonly lightMaps?: readonly [TextureUse, TextureUse];
  readonly color: Color;
  readonly tint: Color;
  readonly glow: Vec3;
  readonly strength: number;
  readonly glowScale: number;
  readonly highlight: number;
  readonly soft: number;
  readonly cutoff: number;
  /** A mesh with this look covers what is behind it, whatever its picture says. */
  readonly whole?: boolean;
  readonly mask?: Color;
}

export interface Burst { readonly time: number; readonly count: Curve; readonly cycles: number; readonly interval: number; readonly chance: number }

export interface Shape {
  readonly kind: number;
  readonly angle: number;
  readonly length: number;
  readonly radius: number;
  readonly thickness: number;
  readonly ring: number;
  readonly arc: number;
  readonly arcMode: number;
  readonly radiusMode: number;
  readonly position: Vec3;
  readonly rotation: Vec3;
  readonly scale: Vec3;
  readonly randomDirection: number;
  readonly outward: number;
  readonly randomPosition: number;
}

interface Motion { readonly axes: readonly Curve[]; readonly world?: boolean; readonly radial?: Curve; readonly factor?: Curve; readonly orbit?: readonly Curve[] }

export interface ParticleSystem {
  readonly path: string;
  readonly active: boolean;
  readonly look: number | null;
  readonly meshes?: readonly number[];
  readonly position: Vec3;
  readonly axes: readonly number[];
  readonly shapeScale: Vec3;
  readonly scale: Vec3;
  readonly duration: number;
  readonly loop: boolean;
  readonly prewarm?: boolean;
  readonly auto: boolean;
  readonly delay: Curve;
  readonly speed: number;
  readonly world: boolean;
  readonly max: number;
  readonly life: Curve;
  readonly startSpeed: Curve;
  readonly size: readonly Curve[];
  readonly rotation: readonly Curve[];
  readonly turnBack: number;
  readonly color: Colors;
  readonly gravity: Curve;
  readonly rate: Curve;
  readonly rateDistance: Curve;
  readonly bursts: readonly Burst[];
  readonly shape?: Shape;
  readonly velocity?: Motion;
  readonly force?: Motion;
  readonly limit?: { readonly speed: readonly Curve[]; readonly world?: boolean; readonly dampen: number; readonly drag: Curve; readonly bySize: boolean; readonly bySpeed: boolean };
  readonly inherit?: Curve;
  readonly sizeLife?: readonly Curve[];
  readonly spin?: readonly Curve[];
  readonly colorLife?: Colors;
  readonly noise?: { readonly strength: readonly Curve[]; readonly frequency: number; readonly scroll: Curve; readonly octaves: number };
  readonly sheet?: { readonly columns: number; readonly rows: number; readonly byRow?: boolean; readonly row?: number; readonly frame: Curve; readonly start: Curve; readonly cycles: number; readonly fps?: number };
  readonly collision?: { readonly bounce: Curve; readonly dampen: Curve; readonly loss: Curve; readonly radius: number };
  readonly children?: readonly { readonly when: number; readonly system: number; readonly chance: number; readonly inherit: number }[];
  readonly lamp?: { readonly share: number; readonly intensity: Curve; readonly range: Curve; readonly particleColor: boolean; readonly particleSize: boolean; readonly color: Vec3; readonly strength: number; readonly reach: number };
  readonly glow?: Curve;
  readonly distance?: number;
  readonly draw: {
    readonly mode: number;
    readonly align: number;
    readonly length: number;
    readonly speedLength: number;
    readonly pivot: Vec3;
    readonly flip: Vec3;
    readonly maxSize: number;
    readonly order: number;
    readonly depth: number;
    readonly facing: number;
  };
}

/** A mesh with three numbers for each position and normal. */
export interface Solid { readonly positions: readonly number[]; readonly normals: readonly number[]; readonly uvs: readonly number[]; readonly corners: readonly number[] }

export interface Lamp {
  readonly path: string;
  readonly active: boolean;
  readonly position: Vec3;
  readonly color: Vec3;
  readonly intensity: number;
  readonly range: number;
  /** It shines in one direction only. */
  readonly spot?: boolean;
  /** Replaces the intensity: values, how many seconds they take, and whether they
   * start again. */
  readonly course?: readonly [Curve, number, boolean];
}

export interface Streak { readonly path: string; readonly look: number | null; readonly position: Vec3; readonly time: number; readonly width: number; readonly taper: Curve; readonly colors: Colors }

/** Parts that show while the entity has `flag`, or a bit of it with `any`, and no bit of
 * `without`. The parts in `hides` show while it is not so. */
export interface Switch { readonly flag: number; readonly any?: boolean; readonly without?: number; readonly shows: readonly string[]; readonly hides: readonly string[] }

/** What a prefab plays. */
export interface EffectFile {
  /** Lowercase path of the prefab. */
  readonly path?: string;
  readonly systems: readonly ParticleSystem[];
  readonly looks: readonly ParticleLook[];
  readonly solids: readonly Solid[];
  readonly lamps: readonly Lamp[];
  readonly streaks: readonly Streak[];
  readonly bodies: readonly { readonly path: string; readonly look: number | null; readonly mesh: number; readonly position: Vec3; readonly axes: readonly number[]; readonly scale: Vec3 }[];
  readonly mark?: { readonly look: number; readonly size: Vec3 };
  readonly flight?: { readonly drag: number; readonly gravity: number; readonly start: number };
  readonly growth?: { readonly near: number; readonly far: number; readonly min: number; readonly max: number };
  /** Prefabs that the scripts of the prefab name, by field. */
  readonly links?: Readonly<Record<string, string>>;
  /** Where the shots of a weapon leave it; the last axis is the barrel. */
  readonly muzzle?: { readonly position: Vec3; readonly axes: readonly number[] };
  readonly life?: number;
  readonly distance?: number;
  readonly switches?: readonly Switch[];
  /** Objects that are off in the prefab until something shows them. */
  readonly off?: readonly string[];
  /** Health of a new entity. */
  readonly health?: number;
}

/** Parts that are off in the prefab until the oven that they belong to burns. */
const SWITCHED = /_instant_stop\//;

/** Read an effect file and check that its parts fit together. */
export function parseEffectFile(text: string): EffectFile {
  const file = JSON.parse(text) as EffectFile;
  const { systems, looks, solids, lamps, streaks, bodies, mark } = file;
  const lists = [systems, looks, solids, lamps, streaks, bodies];
  const known = (index: number | null | undefined, list: readonly unknown[]): boolean => index === null || index === undefined || (index >= 0 && index < list.length);
  if (!lists.every(Array.isArray) || !known(mark?.look, looks) ||
      ![...systems, ...streaks, ...bodies].every(part => known(part.look, looks)) ||
      !systems.every(system => (system.meshes ?? []).every(mesh => known(mesh, solids)) && (system.children ?? []).every(child => known(child.system, systems))) ||
      !bodies.every(body => known(body.mesh, solids))) throw new Error('invalid effect file');
  return { ...file, systems: systems.map(system => system.active || !SWITCHED.test(system.path) ? system : { ...system, active: true }) };
}
