// What the launcher says about the sounds of the installed game; docs/sounds.md
// describes the requests.

import type { DecorPlacement, EntityState, Vec3 } from '../replay/types.ts';

/** A point of a curve: place, value, and the slopes before and after it. A slope is
 * null where the curve makes a step. */
export type CurveKey = readonly [at: number, value: number, before: number | null, after: number | null];
export type Curve = readonly CurveKey[];

/** Identity and weight of a recording. */
export type WeightedClip = readonly [clip: string, weight: number];

/** How a sound gets quieter and wider. The curves run over distance / `max`. */
export interface SourceShape {
  readonly min: number;
  readonly max: number;
  readonly volume: number;
  readonly rolloff: Curve | null;
  /** 1 is a sound at a place, 0 one that is the same everywhere. */
  readonly blend: Curve | null;
  readonly spread: Curve | null;
  /** Width over the share of the recording that has played. */
  readonly widen?: Curve;
  /** How strongly movement changes the pitch: 1 is as in nature. */
  readonly doppler?: number;
}

export interface SoundClass {
  readonly name: string;
  /** Groups of the mixer, for others, for the own player, and behind a wall. */
  readonly output: string | null;
  readonly firstPerson: string | null;
  readonly occluded: string | null;
  readonly canOcclude: boolean;
  readonly playsOccluded: boolean;
  readonly occlusionGain: number;
}

export interface VoiceLimits {
  readonly unlimited: boolean;
  /** Most voices in the world, and most within `range` metres of each other. */
  readonly total: number;
  readonly near: number;
  readonly range: number;
  /** Seconds in which a voice ends that is one too many. */
  readonly fadeOut: number;
  /** Shortest time in seconds between two voices near each other. */
  readonly gap: number;
}

export interface SoundDefinition {
  readonly name: string;
  readonly clips: readonly WeightedClip[];
  readonly far: readonly { readonly distance: number; readonly clips: readonly WeightedClip[] }[];
  readonly sources: readonly [SourceShape | null, SourceShape | null];
  readonly class: SoundClass | null;
  readonly loop: boolean;
  readonly randomStart: boolean;
  readonly volume: number;
  readonly volumeVariation: number;
  readonly pitch: number;
  readonly pitchVariation: number;
  readonly voices: VoiceLimits;
  /** Always sounds as if a wall was in the way. */
  readonly forcedOcclusion?: boolean;
  /** Strength of the change of pitch by movement, and how fast it follows. */
  readonly doppler?: readonly [amount: number, rate: number] | null;
}

export interface SoundPlayer {
  readonly definition: string;
  readonly active: boolean;
  /** It plays when its object is switched on. Otherwise a flag, the distance, or the code
   * of the game starts it. */
  readonly immediate: boolean;
  readonly delay: readonly [number, number];
  readonly offset: Readonly<Vec3>;
  /** Metres from the listener within which the object is there. */
  readonly within?: number;
}

export interface SwitchStep {
  readonly player: number;
  readonly run: 'show' | 'hide' | 'play' | 'stop' | 'fadeIn' | 'fadeOut';
}

export interface FlagSwitch {
  readonly flag: number;
  /** Flags that must be off. */
  readonly not: number;
  readonly on: readonly SwitchStep[];
  readonly off: readonly SwitchStep[];
}

export interface EngineLoop {
  readonly definition: string;
  /** Turns per minute of the recording. */
  readonly rate: number;
  /** Turns per minute at which it starts, is loud, gets quieter, and ends. */
  readonly start: number;
  readonly full: number;
  readonly fade: number;
  readonly stop: number;
}

export interface Engine {
  readonly range: readonly [number, number];
  readonly loops: readonly EngineLoop[];
}

export interface Action {
  readonly duration: number;
  readonly moments: readonly { readonly time: number; readonly name: string; readonly number: number }[];
}

export type StepForce = 'light' | 'medium' | 'hard';

export interface PrefabSounds {
  readonly definitions: Readonly<Record<string, SoundDefinition>>;
  readonly players: readonly SoundPlayer[];
  readonly switches: readonly FlagSwitch[];
  readonly steps: Readonly<Record<StepForce, string | null>> | null;
  readonly fields: Readonly<Record<string, readonly string[]>>;
  readonly effects: Readonly<Record<string, readonly string[]>>;
  readonly engines: readonly Engine[];
  readonly actions: Readonly<Record<string, Action>>;
  readonly door: Readonly<Record<string, number>>;
  /** What its colliders are made of, the most frequent first. */
  readonly materials: readonly string[];
  readonly reach?: number;
  readonly silencer: boolean;
  readonly brake: boolean;
  readonly voice?: { readonly source: SourceShape; readonly output: string | null };
}

export interface MixerFilter {
  readonly kind: string;
  readonly values: readonly (readonly [string, number])[];
  readonly level?: number;
}

export interface MixerGroup {
  readonly id: string;
  readonly name: string;
  readonly parent: number | null;
  /** In decibels. */
  readonly level: number;
  readonly filters: readonly MixerFilter[];
}

/** How a room echoes. Levels are in hundredths of a decibel, times in seconds, and
 * frequencies in hertz. */
export interface Echo {
  readonly room: number;
  readonly roomHF: number;
  readonly roomLF: number;
  readonly decayTime: number;
  readonly decayHFRatio: number;
  readonly reflections: number;
  readonly reflectionsDelay: number;
  readonly reverb: number;
  readonly reverbDelay: number;
  readonly HFReference: number;
  readonly LFReference: number;
}

export type ZoneShape =
  | { readonly kind: 'box'; readonly center: Readonly<Vec3>; readonly size: Readonly<Vec3> }
  | { readonly kind: 'sphere'; readonly center: Readonly<Vec3>; readonly radius: number }
  | { readonly kind: 'capsule'; readonly center: Readonly<Vec3>; readonly radius: number; readonly height: number; readonly axis: number };

/** A place in a prefab that echoes, in the frame of the prefab as the viewer sees it. */
export interface EchoZone {
  readonly at: Readonly<Vec3>;
  /** Metres from `at` up to which the echo is full, and from which on it is gone. */
  readonly min: number;
  readonly max: number;
  /** Axes and origin of the frame of `shape`. */
  readonly place: readonly number[];
  readonly shape: ZoneShape;
  readonly echo: string;
}

export interface PrefabEchoes {
  readonly echoes: Readonly<Record<string, Echo>>;
  readonly zones: readonly EchoZone[];
}

/** A loop or a single sound of the world, and when it plays. */
export interface AmbientEntry {
  readonly sounds: readonly string[];
  /** Least and most seconds between two single sounds. */
  readonly pause: readonly [number, number];
  /** Bits of the biomes and of the kinds of ground. */
  readonly biomes: number;
  readonly ground: number;
  /** Bits of the surroundings that it needs. */
  readonly place?: number;
  /** Rank over the hours of a day. */
  readonly hours: Curve;
  readonly rain: readonly [number, number];
  readonly wind: readonly [number, number];
  readonly snow: readonly [number, number];
  readonly waves: readonly [number, number];
}

export interface AmbientEmitter {
  readonly count: number;
  readonly distance: number;
  /** Seconds in which one loop gives way to another. */
  readonly fade: number;
  readonly underwater: boolean;
  readonly above: boolean;
  readonly loops: readonly AmbientEntry[];
  readonly stings: readonly AmbientEntry[];
}

export interface AmbientSounds {
  readonly definitions: Readonly<Record<string, SoundDefinition>>;
  readonly emitters: Readonly<Record<string, AmbientEmitter>>;
  readonly waves: readonly { readonly definition: string; readonly gain: Curve }[];
}

/** What the gestures of players sound like. */
export interface GestureSounds {
  readonly definitions: Readonly<Record<string, SoundDefinition>>;
  /** By the number of the gesture: the seconds after which it is over, or null when it
   * goes on, and the sounds with their seconds from its start. */
  readonly gestures: Readonly<Record<string, { readonly end: number | null; readonly calls: readonly { readonly time: number; readonly sound: string }[] }>>;
}

/** What the sounds read of the drawn world. Places are in renderer space, where x
 * runs against the x of the game. */
export interface SoundWorld {
  /** Column-major world matrix of the camera. */
  readonly view: ArrayLike<number>;
  /** The player whose eyes the camera uses. */
  readonly eyesOf: string | null;
  readonly players: Iterable<{ readonly entity: string; readonly position: Vec3 | null }>;
  /** How a player goes over what it stands on, in metres per second, when that is known
   * better than from the places. */
  run?(entity: string): Readonly<Vec3> | null;
  row(entity: string): EntityState | undefined;
  /** Nothing is drawn yet, so no row can be found. */
  readonly empty?: boolean;
  /** All rows of this moment. */
  rows(): readonly EntityState[];
  /** Where an entity is drawn now, or null. The caller must not keep the list. */
  place(entity: string): Readonly<Vec3> | null;
  /** Angle of an entity around the up axis: 0 looks along +z, a quarter turn along +x. */
  heading(entity: string): number;
  /** Short name of a prefab, for example `wall.doorway`. */
  prefabName(prefabId: number): string | null;
  /** Height of the ground, or null outside the map. */
  groundAt(x: number, z: number): number | null;
  /** The prefabs of the map. The list is another one when the map changes. */
  readonly landmarks: readonly DecorPlacement[];
  /** Column-major matrix of a prefab of the map. */
  landmark(placement: DecorPlacement): ArrayLike<number>;
}
