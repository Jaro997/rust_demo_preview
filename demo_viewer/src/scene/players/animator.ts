import { resolveMotion, type Leaf } from './blendTree.ts';
import type { Pose } from './pose.ts';
import type { Clip, Condition, Controller, Layer, Overrides, State, Transition } from './rig.ts';

/** Gives a movement, or undefined while it loads. */
export type ClipSource = (name: string) => Clip | undefined;

const TRIGGER = 9;
/** States that fade out at the same time. */
const MAX_FADES = 4;
/** Transitions without time between them. A loop in the machine ends here. */
const MAX_STEPS = 4;
/** Seconds after which a trigger goes that no transition took. In the game it waits
 * without end, but there no trigger comes from a moment that the viewer skips. */
const TRIGGER_TIME = 0.5;

/** A value of a line with even steps from 0 to 1. */
export function lineAt(line: readonly number[], at: number): number {
  const place = Math.min(Math.max(at, 0), 1) * (line.length - 1), from = Math.floor(place);
  return line[from] + ((line[from + 1] ?? line[from]) - line[from]) * (place - from);
}

/** One state that shows. */
interface Playing {
  readonly id: number;
  readonly state: State;
  /** Share of the state that has passed. It grows beyond one in a loop. */
  time: number;
  /** The same before the last update. */
  moved: number;
  /** Up to where `steps` has told of the feet. */
  told: number;
  /** Seconds since it came, and seconds until it shows alone. */
  since: number;
  readonly fade: number;
  /** The transition that led here, while it lasts. */
  readonly by: Transition | null;
  /** Length of one round in seconds. */
  length: number;
  readonly leaves: Leaf[];
  /** How much of it shows, for one sample. */
  share: number;
}

/** Parameters of the state machine. A trigger holds until a transition takes it. */
export class Parameters {
  readonly values = new Map<string, number>();
  private readonly kinds = new Map<string, number>();
  /** Seconds since each waiting trigger was fired. */
  private readonly waiting = new Map<string, number>();

  constructor(controller: Controller) {
    for (const { name, kind, value } of controller.parameters) {
      this.values.set(name, kind === TRIGGER ? 0 : value);
      this.kinds.set(name, kind);
    }
  }

  get(name: string): number { return this.values.get(name) ?? 0; }
  set(name: string, value: number | boolean): void { this.values.set(name, Number(value)); }
  fire(name: string): void {
    if (this.kinds.get(name) !== TRIGGER) return;
    this.values.set(name, 1);
    this.waiting.set(name, 0);
  }
  /** Time goes on. Old triggers go. */
  pass(seconds: number): void {
    for (const [name, age] of this.waiting) {
      if (age + seconds < TRIGGER_TIME) this.waiting.set(name, age + seconds);
      else this.drop(name);
    }
  }
  clearTriggers(): void { for (const name of this.waiting.keys()) this.drop(name); }
  private drop(name: string): void {
    this.values.set(name, 0);
    this.waiting.delete(name);
  }

  holds({ parameter, mode, value }: Condition): boolean {
    const now = this.get(parameter);
    switch (mode) {
      case 1: return now !== 0;
      case 2: return now === 0;
      case 3: return now > value;
      case 4: return now < value;
      case 6: return now === value;
      case 7: return now !== value;
      default: return false;
    }
  }

  hold(conditions: readonly Condition[]): boolean {
    for (const condition of conditions) if (!this.holds(condition)) return false;
    return true;
  }

  /** Take the triggers of a transition. */
  use(conditions: readonly Condition[]): void {
    for (const { parameter } of conditions) if (this.kinds.get(parameter) === TRIGGER) this.drop(parameter);
  }
}

/** Follows one layer of the state machine. */
export class LayerPlayer {
  private readonly controller: Controller;
  private readonly layer: Layer;
  private readonly clips: ClipSource;
  private readonly parents = new Map<number, number>();
  /** The bones that the layer moves, or null for all. */
  readonly only: Uint8Array | null;
  private playing: Playing[] = [];
  overrides: Overrides = {};
  private readonly rename = (clip: string): string => this.overrides[clip] ?? clip;

  constructor(controller: Controller, layer: Layer, bones: number, clips: ClipSource) {
    this.controller = controller;
    this.layer = layer;
    this.clips = clips;
    this.only = layer.mask && new Uint8Array(bones);
    for (const bone of layer.mask ?? []) this.only![bone] = 1;
    for (const [id, machine] of Object.entries(controller.machines)) for (const child of machine.machines) this.parents.set(child, Number(id));
    this.reset();
  }

  /** Name of the newest state. */
  get state(): string { return this.playing.at(-1)?.state.name ?? ''; }

  /** Seconds until the newest state has passed once. */
  get left(): number {
    const top = this.playing.at(-1);
    return top ? Math.max(1 - top.time, 0) * top.length : 0;
  }

  /** Begin again at the start of the machine. */
  reset(): void {
    this.playing = [];
    const start = this.startOf(this.layer.machine);
    if (start !== null) this.enter(start, 0, 0, null);
  }

  /** Go to a state that no transition leads to, such as a gesture. */
  show(name: string, fade: number): boolean {
    const found = Object.entries(this.controller.states).find(([, state]) => state.name === name && this.owns(state.machine));
    if (!found) return false;
    this.enter(Number(found[0]), fade, 0, null);
    return true;
  }

  private owns(machine: number): boolean {
    for (let at: number | undefined = machine; at !== undefined; at = this.parents.get(at)) if (at === this.layer.machine) return true;
    return false;
  }

  private startOf(machine: number): number | null {
    const found = this.controller.machines[machine] as { start: number | null } | undefined;
    return found?.start ?? null;
  }

  private enter(id: number, fade: number, offset: number, by: Transition | null): void {
    const state = this.controller.states[id];
    if (fade <= 0) this.playing = [];
    this.playing.push({ id, state, time: offset, moved: offset, told: offset, since: 0, fade, by, length: 1, leaves: [], share: 0 });
    if (this.playing.length > MAX_FADES) this.playing.shift();
  }

  private target({ state, machine, exit }: Transition, from: State): number | null {
    if (state !== null) return state;
    if (machine !== null) return this.startOf(machine);
    if (!exit) return null;
    const above = from.machine === this.layer.machine ? this.layer.machine : this.parents.get(from.machine) ?? this.layer.machine;
    return this.startOf(above);
  }

  /** Take one transition when its conditions hold. While one lasts, others wait, unless it
   * says whose transitions may cut it short. Of the list that it comes from itself, only
   * those before it may. */
  private step(parameters: Parameters): boolean {
    const now = this.playing.at(-1);
    if (!now) return false;
    const running = now.since < now.fade ? now.by : null;
    if (running?.cutBy === 0) return false;
    const { machines } = this.controller;
    for (let at: number | undefined = now.state.machine; at !== undefined; at = this.parents.get(at)) {
      const found = this.leave(machines[at].any, now, now, running, parameters);
      if (found) return found > 0;
    }
    const before = this.playing.at(-2), cutBy = running?.cutBy ?? 2;
    const first = cutBy === 1 || cutBy === 3 ? before : now, second = cutBy === 1 || cutBy === 2 ? undefined : cutBy === 3 ? now : before;
    const found = first ? this.leave(first.state.transitions, first, null, running, parameters) : 0;
    if (found || !second) return found > 0;
    return this.leave(second.state.transitions, second, null, running, parameters) > 0;
  }

  /** Take the first transition of the list that may lead away from `state`: 1 for taken, 0 for
   * none, and -1 when no others may follow. A list for any state does not lead to `now` again. */
  private leave(list: readonly Transition[], state: Playing, now: Playing | null, running: Transition | null, parameters: Parameters): number {
    for (const transition of list) {
      if (transition === running) return -1;
      const { after, conditions } = transition;
      if (after === null ? !conditions.length : state.time < after) continue;
      if (!parameters.hold(conditions)) continue;
      const target = this.target(transition, state.state);
      if (target === null || (now && !transition.toSelf && target === now.id)) continue;
      parameters.use(conditions);
      this.enter(target, transition.duration * (transition.fixed ? 1 : state.length), transition.offset, transition);
      return 1;
    }
    return 0;
  }

  /** Let the states set the parameters that they drive. A new one takes over with its fade. */
  private drive(seconds: number, parameters: Parameters): void {
    for (let i = 0; i < this.playing.length; i++) {
      const { state: { drives }, time, since, fade } = this.playing[i];
      if (drives) for (const drive of drives) {
        const now = parameters.get(drive.parameter);
        const goal = 'line' in drive ? lineAt(drive.line, time) : drive.target;
        const step = 'line' in drive ? Math.abs(goal - now) * (i === 0 || fade <= 0 ? 1 : Math.min(since / fade, 1)) : drive.rate * seconds;
        parameters.set(drive.parameter, now + Math.min(Math.max(goal - now, -step), step));
      }
    }
  }

  private prepare(playing: Playing, parameters: Parameters): void {
    resolveMotion(playing.state.motion, parameters.values, this.rename, playing.leaves);
    let length = 0, weight = 0;
    for (const leaf of playing.leaves) {
      const clip = this.clips(leaf.clip);
      if (!clip) continue;
      length += leaf.weight * clip.duration;
      weight += leaf.weight;
    }
    playing.length = weight > 0 ? Math.max(length / weight, 1e-3) : 1;
  }

  /** The feet that came down in the last update, told `ahead` seconds early, and how many
   * seconds ago. The movement that shows most speaks for a blend. */
  steps(ahead: number, found: (right: boolean, ago: number) => void): void {
    const top = this.playing.at(-1);
    if (!top?.leaves.length) return;
    // The length of a blend changes with the speed. Nothing may come twice or get lost.
    const to = top.time + ahead / top.length, from = Math.max(top.told, top.moved);
    if (to <= from) return;
    top.told = to;
    let [leaf] = top.leaves;
    for (const one of top.leaves) if (one.weight > leaf.weight) leaf = one;
    const steps = this.clips(leaf.clip)?.steps;
    if (steps) for (const [at, right] of steps) {
      const last = Math.floor(to - at) + at;
      if (last > from) found(right, (to - last) * top.length);
    }
  }

  update(seconds: number, parameters: Parameters): void {
    for (let steps = 0; steps < MAX_STEPS && this.step(parameters); steps++);
    for (const playing of this.playing) {
      this.prepare(playing, parameters);
      const { speed, speedBy, timeBy } = playing.state;
      playing.since += seconds;
      playing.moved = playing.time;
      if (timeBy) playing.time = parameters.get(timeBy);
      else playing.time += seconds * speed * (speedBy ? parameters.get(speedBy) : 1) / playing.length;
    }
    this.drive(seconds, parameters);
    const top = this.playing.at(-1);
    if (top && top.since >= top.fade && this.playing.length > 1) { this.playing[0] = top; this.playing.length = 1; }
  }

  /** Put the pose of the layer into `out`. Bones outside of `only` take their place from
   * `rest`. False when no movement is there yet, or the state has none. */
  sample(out: Pose, rest: Pose, only = this.only): boolean {
    // Every newer state covers the older ones by its share.
    let covered = 1;
    for (let i = this.playing.length - 1; i >= 0; i--) {
      const playing = this.playing[i], { since, fade } = playing;
      const share = i === 0 || fade <= 0 ? 1 : Math.min(since / fade, 1);
      playing.share = covered * share;
      covered *= 1 - share;
    }
    out.clear();
    let any = false;
    for (const { leaves, time, share } of this.playing) {
      if (share <= 0) continue;
      for (const { clip: name, weight } of leaves) {
        const clip = this.clips(name);
        if (!clip) continue;
        const round = clip.looped ? time - Math.floor(time) : Math.min(Math.max(time, 0), 1);
        out.add(clip, round, weight * share, only);
        any = true;
      }
    }
    if (any) out.finish(rest);
    return any;
  }
}
