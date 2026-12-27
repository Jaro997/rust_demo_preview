/** The skeleton that all players share, and readers for the files of the launcher that
 * belong to it. docs/game-files.md describes them. */

import * as THREE from 'three';
import type { Look, TextureUse } from '../localFiles.ts';

export interface Bone {
  readonly name: string;
  /** Always an earlier bone, or null for the root. */
  readonly parent: number | null;
  readonly position: readonly [number, number, number];
  readonly rotation: readonly [number, number, number, number];
}

export interface Condition {
  readonly parameter: string;
  /** 1 true, 2 false, 3 greater, 4 less, 6 equal, 7 not equal. */
  readonly mode: number;
  readonly value: number;
}

export interface Transition {
  readonly state: number | null;
  readonly machine: number | null;
  readonly exit: boolean;
  readonly duration: number;
  /** The duration counts seconds, not shares of the state. */
  readonly fixed: boolean;
  readonly offset: number;
  /** Share of the state that must have passed. */
  readonly after: number | null;
  readonly toSelf: boolean;
  /** Whose transitions may cut this one short: 0 none, 1 those of the state it leaves, 2 of
   * the one it enters, 3 and 4 of both. */
  readonly cutBy: number;
  readonly conditions: readonly Condition[];
}

export interface MotionTree {
  /** 0 by one parameter, 1 to 3 by two. */
  readonly kind: number;
  readonly x: string;
  readonly y: string;
  readonly children: readonly { readonly at: readonly [number, number]; readonly threshold: number; readonly motion: Motion | null }[];
}
export type Motion = { readonly clip: string } | MotionTree;

/** How a state sets a parameter while it plays: by values at even steps over its length, or
 * towards a target by so much in a second. */
export type Drive = { readonly parameter: string } & ({ readonly line: readonly number[] } | { readonly target: number; readonly rate: number });

export interface State {
  readonly name: string;
  readonly machine: number;
  readonly speed: number;
  readonly speedBy: string | null;
  readonly timeBy: string | null;
  readonly motion: Motion | null;
  readonly transitions: readonly Transition[];
  readonly drives?: readonly Drive[];
}

export interface Machine {
  readonly name: string;
  readonly start: number | null;
  readonly states: readonly number[];
  readonly machines: readonly number[];
  readonly any: readonly Transition[];
}

export interface Layer { readonly name: string; readonly mask: readonly number[] | null; readonly machine: number }

export interface Controller {
  /** Kinds: 1 number, 3 integer, 4 switch, 9 trigger. */
  readonly parameters: readonly { readonly name: string; readonly kind: number; readonly value: number }[];
  readonly layers: readonly Layer[];
  readonly machines: Readonly<Record<string, Machine>>;
  readonly states: Readonly<Record<string, State>>;
}

/** Movements that replace others, by the name of the replaced one. */
export type Overrides = Readonly<Record<string, string>>;

/** Something that players do on purpose, such as a wave. */
export interface Gesture {
  /** The state of its layer with which it begins. */
  readonly state: string;
  /** It moves the whole body, not only the upper one. */
  readonly full: boolean;
  /** It goes on until the game cancels it. */
  readonly looped: boolean;
  /** Length of a gesture that does not go on. */
  readonly seconds: number;
  readonly hidesHeld: boolean;
  /** The upper body still turns to the view. */
  readonly turns: boolean;
}

export interface Rig {
  readonly bones: readonly Bone[];
  readonly controller: Controller;
  readonly unarmed: Overrides;
  readonly sleeping: Overrides;
  readonly wounded: Overrides;
  /** By the number of the game. */
  readonly gestures: Readonly<Record<string, Gesture>>;
}

export interface Track {
  readonly bone: number;
  /** Four numbers per key and a rotation, or three and a position. */
  readonly rotation: boolean;
  readonly keys: number;
  readonly first: number;
}

/** A sampled movement. */
export interface Clip {
  readonly duration: number;
  readonly frames: number;
  readonly looped: boolean;
  /** Share of the length at which a foot comes down, and whether it is the right one. */
  readonly steps: readonly (readonly [at: number, right: boolean])[];
  readonly tracks: readonly Track[];
  readonly values: Float32Array;
}

/** What a character paints instead of the material in a file. */
export type Own = 'head' | 'eyes' | 'skin';
export interface Paint { readonly own?: Own; /** GUID, by which a skin replaces it. */ readonly material?: string; readonly look: Look }

interface PieceRecord {
  readonly material: number;
  readonly vertices: number;
  readonly position: number;
  readonly normal: number;
  readonly uv: number;
  readonly uv1: number | null;
  readonly uv2: number | null;
  readonly color: number | null;
  readonly bones: number;
  readonly weights: number;
  readonly index: number;
  readonly corners: number;
}

/** One material of a mesh that moves with the skeleton, as views into the file. */
export interface Piece {
  readonly material: number;
  readonly position: Float32Array;
  readonly normal: Int16Array;
  readonly uv: Float32Array;
  readonly uv1?: Float32Array;
  readonly uv2?: Float32Array;
  readonly color?: Uint8Array;
  readonly bones: Uint8Array;
  readonly weights: Uint8Array;
  readonly index: Uint32Array;
}

export interface PartFile {
  readonly materials: readonly Paint[];
  /** Finest first. */
  readonly levels: readonly (readonly Piece[])[];
}

export interface Cap { readonly map: TextureUse; readonly color: readonly [number, number, number, number] }

/** A surface with the game's skin shader. */
export interface SkinLook {
  readonly name: string;
  readonly map: TextureUse | null;
  readonly normalMap: TextureUse | null;
  readonly surfaceMap: TextureUse | null;
  readonly scatterMap: TextureUse | null;
  readonly detailMap: TextureUse | null;
  readonly detailScale: number;
  readonly detailAmount: number;
  readonly brightness: number;
  readonly tint: readonly [number, number, number];
  readonly specular: readonly [number, number];
  readonly roughness: number;
  /** Painted hair of the head and of the face. */
  readonly caps: readonly [Cap | null, Cap | null];
}

export interface Hair { readonly part: string; readonly shapes: string | null; readonly look: Look | null }

export interface Character {
  readonly name: string;
  readonly female: boolean;
  /** Head, torso, legs, feet, and hands. */
  readonly body: readonly (string | null)[];
  /** Head, eyebrows, and face. */
  readonly hair: readonly (Hair | null)[];
  readonly head: SkinLook;
  readonly skin: SkinLook;
  readonly eyes: SkinLook;
}

export interface Mount { readonly bone: string; readonly position: readonly [number, number, number]; readonly rotation: readonly [number, number, number, number] }

type Position = readonly [number, number, number];
type Rotation = readonly [number, number, number, number];

/** How clothes move what hangs at one place of the body. The highest priority wins. */
export interface Shift { readonly slot: number; readonly priority: number; readonly position: Position; readonly rotation: Rotation; /** On the right side of a backpack. */ readonly right: readonly [Position, Rotation] }

export interface Wear {
  readonly male: string | null;
  readonly female: string | null;
  /** Flags: 1 torso, 2 feet, 4 hands, 8 legs, 16 head. */
  readonly hidesSkin: number;
  /** Flags: 1 head, 2 eyebrows, 4 face. */
  readonly hidesHair: number;
  readonly hairShape: number;
  readonly backpack: boolean;
  /** What it shows on the arms in the first person. `whole` ones replace the hands. */
  readonly gloves: { readonly part: string; readonly whole: boolean } | null;
  readonly shifts: readonly Shift[];
}

/** Movements of the arms that a thing in the hands brings, on top of all others. */
export interface Arms {
  readonly controller: Controller;
  readonly clips: Overrides;
  /** Bones that follow the parameter `RightArmLayerWeight`. */
  readonly bones: readonly number[];
  /** Bones that follow the parameter `BothArmsLayerWeight`. */
  readonly both: readonly number[] | null;
  /** Bones that hold at any speed. */
  readonly firm: readonly number[] | null;
  /** A pose of the hand that holds at any speed. */
  readonly grip: { readonly clip: string; readonly bones: readonly number[] } | null;
  readonly fadeIn: number;
  readonly fadeOut: number;
  /** It gives way to emotes. */
  readonly yields: boolean;
  /** Its share by the speed, at even steps up to `cap` metres per second. */
  readonly bySpeed: readonly number[];
  readonly cap: number;
  /** Slower than this, the upper body turns to the view. */
  readonly lookSpeed: number | null;
  /** The signal of the game that fires a trigger. */
  readonly trigger: { readonly signal: number; readonly parameter: string } | null;
}

/** The pose of an arm in a fast run. */
export interface Sprint {
  readonly clip: string;
  readonly bones: readonly number[];
  /** Its share by the speed, at even steps up to `speed` metres per second. */
  readonly line: readonly number[];
  readonly speed: number;
  readonly rate: number;
}

/** The first three rows of a transform, one after the other. */
export type Rows = readonly number[];
export const matrixOf = (rows: Rows): THREE.Matrix4 => new THREE.Matrix4().set(
  rows[0], rows[1], rows[2], rows[3], rows[4], rows[5], rows[6], rows[7], rows[8], rows[9], rows[10], rows[11], 0, 0, 0, 1);

/** A place on a model for the first person, in its rest pose. Without a bone it stands still. */
export interface ViewPlace { readonly bone: number | null; readonly at: Rows }

/** How a sight comes to the eye of a player who aims. */
export interface ViewAim<P> {
  readonly eye: P;
  /** What the eye looks at. */
  readonly target: P;
  readonly zoom: number;
  /** Shares of the way in a second, up and down again. */
  readonly up: number;
  readonly down: number;
}

/** What a player sees of their own hands with a thing in them. It has its own skeleton. */
export interface ViewRecord {
  readonly bones: readonly Bone[];
  readonly controller: Controller;
  readonly clips: Overrides;
  /** From the frame of the bones into that of the eyes, which look along z. */
  readonly root: Rows;
  readonly sockets: Readonly<Record<string, ViewPlace>>;
  /** The game puts hands on this skeleton. */
  readonly hands: boolean;
  readonly aim: ViewAim<ViewPlace> | null;
  readonly muzzle: ViewPlace | null;
}

/** A part of a weapon as its owner sees it. */
export interface ViewMod {
  readonly model: string;
  readonly aim: ViewAim<Rows> | null;
  /** The picture that covers the screen while a player looks through it. */
  readonly scope: TextureUse | null;
}

export interface Held {
  readonly model: string;
  readonly bone: string;
  readonly clips: Overrides;
  readonly arms: Arms | null;
  readonly sprint: Sprint | null;
  readonly holster: Mount | null;
  readonly backpackHolster: Mount | null;
  /** 0 back, 1 right thigh, 2 left thigh, 3 shield. */
  readonly slot: number;
  /** It hangs on the right side of a backpack. */
  readonly right: boolean;
  readonly muzzle: { readonly position: readonly [number, number, number]; readonly direction: readonly [number, number, number] } | null;
  /** Where parts sit on it, by the number that a recording has for the name. */
  readonly sockets: Readonly<Record<string, Rows>>;
  readonly repeat: number;
}

export interface Item { readonly name: string; readonly wear: Wear | null; readonly held: Held | null }

const CLIP_MAGIC = 0x43504452; // "RDPC"
const PART_MAGIC = 0x53504452; // "RDPS"
const HEAD = 16;

function check(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(`invalid player ${what}`);
}

function record(file: ArrayBuffer, expected: number, what: string): { json: unknown; start: number } {
  check(file.byteLength >= HEAD, what);
  const [magic, version, length] = new Uint32Array(file, 0, 4);
  check(magic === expected && version === 1 && length % 4 === 0 && HEAD + length <= file.byteLength, what);
  return { json: JSON.parse(new TextDecoder().decode(new Uint8Array(file, HEAD, length))), start: HEAD + length };
}

export function parseJson<T>(file: ArrayBuffer): T { return JSON.parse(new TextDecoder().decode(file)) as T; }

export function parseClip(file: ArrayBuffer): Clip {
  const { json, start } = record(file, CLIP_MAGIC, 'movement');
  const clip = json as Omit<Clip, 'values'>;
  const values = new Float32Array(file, start, (file.byteLength - start) >> 2);
  for (const { rotation, keys, first } of clip.tracks) check((keys === 1 || keys === clip.frames) && first + keys * (rotation ? 4 : 3) <= values.length, 'movement');
  return { ...clip, values };
}

export function parsePart(file: ArrayBuffer): PartFile {
  const { json, start } = record(file, PART_MAGIC, 'mesh');
  const { materials, levels } = json as { materials: Paint[]; levels: PieceRecord[][] };
  check(levels.length > 0, 'mesh');
  return {
    materials,
    levels: levels.map(pieces => pieces.map((piece): Piece => {
      const { vertices } = piece;
      check(piece.material < materials.length, 'mesh');
      // The constructors reject a range outside the file.
      const pair = (offset: number): Float32Array => new Float32Array(file, start + offset, vertices * 2);
      const bytes = (offset: number): Uint8Array => new Uint8Array(file, start + offset, vertices * 4);
      return {
        material: piece.material,
        position: new Float32Array(file, start + piece.position, vertices * 3),
        normal: new Int16Array(file, start + piece.normal, vertices * 4),
        uv: pair(piece.uv),
        ...(piece.uv1 !== null && { uv1: pair(piece.uv1) }),
        ...(piece.uv2 !== null && { uv2: pair(piece.uv2) }),
        ...(piece.color !== null && { color: bytes(piece.color) }),
        bones: bytes(piece.bones),
        weights: bytes(piece.weights),
        index: new Uint32Array(file, start + piece.index, piece.corners),
      };
    })),
  };
}
