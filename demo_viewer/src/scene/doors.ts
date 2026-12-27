import * as THREE from 'three';
import { splitSkin, skinnedModel } from './skins.ts';

// A door at rest is one model: the closed one, or its open variant. While it swings, each
// moving part is a model of its own that follows the movement of the game.
// docs/game-files.md, "Doors", tells what the launcher says about them.

/** Bit of an open door in the flags of an entity. */
export const OPEN = 8;
/** Bits that change how a lock looks: locked, and blocked by a raid. */
const LOCK_LOOKS = 16 | 524288;

/** Three rows of a transform in the axes of the viewer. */
type Rows = readonly number[];
interface Swing { readonly seconds: number; /** For each frame, the move of every part. */ readonly frames: readonly (readonly Rows[])[] }

/** What the launcher says about the parts of a prefab. */
export interface DoorMotion {
  /** Places that other entities hang on, by the number of the bone. */
  readonly bones: Readonly<Record<string, { readonly at: Rows; readonly part?: number }>>;
  /** Moving parts with a model. */
  readonly parts: number;
  /** A model of what stays in its place goes with the parts. */
  readonly frame: boolean;
  readonly open?: Swing;
  readonly close?: Swing;
  /** The feet of a player who sits on it, and the eyes. */
  readonly seat?: { readonly at: Rows; readonly eyes?: Rows };
}

const isRows = (value: unknown): value is Rows => Array.isArray(value) && value.length === 12 && value.every(Number.isFinite);
const isSwing = (value: unknown): value is Swing | undefined => {
  if (value === undefined) return true;
  const swing = value as Partial<Swing> | null;
  return typeof swing?.seconds === 'number' && Array.isArray(swing.frames) && swing.frames.length > 0 && swing.frames.every(frame => Array.isArray(frame) && frame.every(isRows));
};

export function parseMotion(file: Uint8Array): DoorMotion {
  const motion = JSON.parse(new TextDecoder().decode(file)) as DoorMotion;
  if (!Number.isInteger(motion.parts) || typeof motion.bones !== 'object' || !Object.values(motion.bones).every(bone => isRows(bone.at)) ||
      !isSwing(motion.open) || !isSwing(motion.close) ||
      (motion.seat && !(isRows(motion.seat.at) && (motion.seat.eyes === undefined || isRows(motion.seat.eyes))))) throw new Error('invalid local door');
  return motion;
}

const matrixOf = (rows: Rows): THREE.Matrix4 => new THREE.Matrix4().set(
  rows[0], rows[1], rows[2], rows[3], rows[4], rows[5], rows[6], rows[7], rows[8], rows[9], rows[10], rows[11], 0, 0, 0, 1);

/** Where the parts of a door are, some seconds after it began to open or close. Null at
 * rest in the closed door, where nothing has moved. */
export function partsAt(motion: DoorMotion, open: boolean, seconds: number): readonly THREE.Matrix4[] | null {
  const swing = open ? motion.open : motion.close;
  const last = swing ? swing.frames.length - 1 : 0;
  if (!swing || (!open && seconds >= swing.seconds)) return null;
  const at = Math.min(Math.max(seconds / swing.seconds, 0), 1) * last;
  const before = Math.min(Math.floor(at), Math.max(last - 1, 0)), after = Math.min(before + 1, last), share = at - before;
  // The frames are close together, so the straight way between them is good enough.
  return swing.frames[before].map((from, part) => matrixOf(from.map((value, k) => value + (swing.frames[after][part][k] - value) * share)));
}

/** What the doors need from the library of models. */
export interface DoorModels {
  /** Hold a model in memory. It resolves when the model can be drawn at once. */
  keep(model: string): Promise<void>;
  /** Undefined without the installed game. */
  motion(path: string): Promise<DoorMotion> | undefined;
  /** Name of a model in the installed game, without a skin, or undefined. */
  localName(model: string): string | undefined;
}

/** How a door is drawn now. */
export interface DoorLook {
  /** One model at the place of the door, or null while the parts move. */
  readonly model: string | null;
  readonly parts: readonly { readonly name: string; readonly model: string; /** Null for the place of the door. */ readonly matrix: THREE.Matrix4 | null }[];
}

interface Door {
  readonly path: string;
  open: boolean;
  /** Replay time at which it began to swing, or null at rest. */
  since: number | null;
  /** The last model that was drawn at rest. */
  shown: string | null;
}

/** The variant of a model that the installed game has. */
const variant = (path: string, model: string, name: string): string => {
  const { skinId } = splitSkin(model), key = `game:${path}~${name}`;
  return skinId ? skinnedModel(key, skinId) : key;
};

/** Which doors are open, and which swing right now. */
export class Doors {
  private readonly models: DoorModels;
  /** Look at this entity again. */
  private readonly stir: (entity: string) => void;
  /** Something has loaded, so the stirred entities can change without a step of the replay. */
  private readonly changed: () => void;
  private readonly doors = new Map<string, Door>();
  private readonly swinging = new Set<string>();
  /** Null for a prefab without any, undefined while it loads. */
  private readonly motions = new Map<string, DoorMotion | null | undefined>();
  private readonly loads = new Map<string, 'loading' | 'ready' | 'failed'>();
  /** Entities that wait for a file. */
  private readonly waiting = new Map<string, Set<string>>();
  private now = 0;
  private still = true;
  private disposed = false;

  constructor(models: DoorModels, stir: (entity: string) => void, changed: () => void) {
    this.models = models;
    this.stir = stir;
    this.changed = changed;
  }

  get moving(): boolean { return this.swinging.size > 0; }

  /** Set the replay time of the next looks. After a jump doors are where they belong at
   * once, so nothing swings with `still`. */
  advance(now: number, still = false): void {
    if (still || now < this.now) {
      for (const key of this.swinging) this.doors.get(key)!.since = null;
    }
    this.now = now;
    this.still = still;
    for (const key of [...this.swinging]) {
      this.stir(key);
      const door = this.doors.get(key)!, motion = this.motions.get(door.path);
      const swing = door.open ? motion?.open : motion?.close;
      if (door.since === null || !swing || now - door.since >= swing.seconds * 1000) {
        door.since = null;
        this.swinging.delete(key);
      }
    }
  }

  forget(entity: string): void {
    this.doors.delete(entity);
    this.swinging.delete(entity);
  }

  clear(): void {
    this.doors.clear();
    this.swinging.clear();
    this.waiting.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
  }

  /** How to draw a door with this model for its closed state. */
  look(entity: string, model: string, flags: number): DoorLook {
    const path = this.models.localName(model);
    if (path === undefined) return { model, parts: [] };
    const door = this.follow(entity, path, flags);
    const motion = this.motionOf(path, entity);
    const opened = variant(path, model, 'open');
    if (motion !== null) {
      // Whatever it does next must not leave a hole while a file loads.
      this.ready(opened, entity);
      this.ready(model, entity);
    }
    const parts: { name: string; model: string; matrix: THREE.Matrix4 | null }[] = [];
    let ready = !!motion;
    for (let i = 0; motion && i < motion.parts; i++) parts.push({ name: `part${i}`, model: variant(path, model, `part${i}`), matrix: null });
    if (motion?.frame) parts.push({ name: 'static', model: variant(path, model, 'static'), matrix: null });
    for (const part of parts) ready = this.ready(part.model, entity) && ready;
    if (door.since !== null && motion && ready) {
      const places = partsAt(motion, door.open, (this.now - door.since) / 1000);
      if (places) return { model: null, parts: parts.map((part, i) => ({ ...part, matrix: i < motion.parts ? places[i] : null })) };
    }
    const goal = door.open && motion !== null && this.loads.get(opened) !== 'failed' ? opened : model;
    // The model from before stays until the other one is there.
    const last = door.shown;
    if (goal !== last && last !== null && (last === opened || last === model) && !this.ready(goal, entity)) return { model: last, parts: [] };
    door.shown = goal;
    return { model: goal, parts: [] };
  }

  /** The look of a lock with these flags. */
  lock(model: string, flags: number): string {
    const path = this.models.localName(model);
    return path === undefined ? model : variant(path, model, `flags${flags & LOCK_LOOKS}`);
  }

  /** Where a bone of a host is now, in its own frame. Undefined when nobody knows, or
   * not yet; `entity` is looked at again then. */
  socket(entity: string, host: string, model: string, isDoor: boolean, flags: number, bone: number): THREE.Matrix4 | undefined {
    const path = this.models.localName(model);
    if (path === undefined) return undefined;
    const door = isDoor ? this.follow(host, path, flags) : undefined;
    const motion = this.motionOf(path, entity);
    const socket = motion?.bones[bone];
    if (!socket) return undefined;
    const at = matrixOf(socket.at);
    if (!door || socket.part === undefined) return at;
    const seconds = door.since === null ? Infinity : (this.now - door.since) / 1000;
    const moved = partsAt(motion, door.open, seconds)?.[socket.part];
    return moved ? at.premultiply(moved) : at;
  }

  /** Where a player sits in the frame of a seat, with the eyes. Undefined when nobody
   * knows, or not yet; `player` is looked at again then. */
  seat(player: string, path: string): { at: THREE.Matrix4; eyes: THREE.Matrix4 | null } | undefined {
    const seat = this.motionOf(path, player)?.seat;
    return seat && { at: matrixOf(seat.at), eyes: seat.eyes ? matrixOf(seat.eyes) : null };
  }

  /** Note the state of a door, and begin to swing it when that has changed. */
  private follow(entity: string, path: string, flags: number): Door {
    const open = (flags & OPEN) !== 0;
    let door = this.doors.get(entity);
    if (door?.path !== path) this.doors.set(entity, door = { path, open, since: null, shown: null });
    if (door.open === open) return door;
    door.open = open;
    if (this.still) { door.since = null; this.swinging.delete(entity); return door; }
    door.since = this.now;
    this.swinging.add(entity);
    return door;
  }

  private motionOf(path: string, entity: string): DoorMotion | null | undefined {
    if (!this.motions.has(path)) {
      this.motions.set(path, undefined);
      const load = this.models.motion(path);
      if (!load) this.motions.set(path, null);
      else load.then(motion => { this.motions.set(path, motion); }, () => { this.motions.set(path, null); }).finally(() => { this.loaded(path); });
    }
    const motion = this.motions.get(path);
    if (motion === undefined) this.wait(path, entity);
    return motion;
  }

  /** True when a model can be drawn at once. The first call begins to load it. */
  private ready(model: string, entity: string): boolean {
    const known = this.loads.get(model);
    if (known === undefined) {
      this.loads.set(model, 'loading');
      this.models.keep(model).then(() => { this.loads.set(model, 'ready'); }, () => { this.loads.set(model, 'failed'); }).finally(() => { this.loaded(model); });
    }
    if (known === undefined || known === 'loading') this.wait(model, entity);
    return known === 'ready';
  }

  private wait(file: string, entity: string): void {
    let entities = this.waiting.get(file);
    if (!entities) this.waiting.set(file, entities = new Set());
    entities.add(entity);
  }

  private loaded(file: string): void {
    const entities = this.waiting.get(file);
    this.waiting.delete(file);
    if (this.disposed || !entities?.size) return;
    for (const entity of entities) this.stir(entity);
    this.changed();
  }
}
