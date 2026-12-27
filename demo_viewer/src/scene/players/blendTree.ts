import type { Motion, MotionTree } from './rig.ts';

// How much of each movement of a tree shows. The formulas are those of the game's
// engine (class `BlendTrees` of its animation library), which also ignores the speeds
// that a tree gives its movements.

/** A movement and how much of it shows. */
export interface Leaf { clip: string; weight: number }
type Point = readonly [number, number];

/** Shares of the children of a tree with one parameter, which are sorted by threshold. */
export function lineWeights(thresholds: readonly number[], value: number, out: number[]): number[] {
  const last = thresholds.length - 1;
  out.length = 0;
  for (let i = 0; i <= last; i++) out.push(0);
  if (last < 0) return out;
  if (value <= thresholds[0]) { out[0] = 1; return out; }
  if (value >= thresholds[last]) { out[last] = 1; return out; }
  let next = 1;
  while (thresholds[next] <= value) next++;
  const share = (value - thresholds[next - 1]) / (thresholds[next] - thresholds[next - 1]);
  out[next - 1] = 1 - share;
  out[next] = share;
  return out;
}

const TURN = 2 * Math.PI;
const wrap = (angle: number): number => angle - Math.round(angle / TURN) * TURN;

function nearest(at: readonly Point[], x: number, y: number): number {
  let best = 0, least = Infinity;
  at.forEach(([ax, ay], i) => {
    const away = (ax - x) ** 2 + (ay - y) ** 2;
    if (away < least) { least = away; best = i; }
  });
  return best;
}

/** Children of a tree that lie around a middle, such as steps into all directions. */
export class Directions {
  private readonly at: readonly Point[];
  private readonly length: Float64Array;
  private readonly angle: Float64Array;
  /** What each two children need, which does not change: the mean of their lengths, and how
   * far the second one is from the first in length and in direction, over the square. */
  private readonly mean: Float64Array;
  private readonly along: Float64Array;
  private readonly between: Float64Array;

  constructor(at: readonly Point[]) {
    const count = at.length;
    this.at = at;
    this.length = Float64Array.from(at, ([x, y]) => Math.hypot(x, y));
    this.angle = Float64Array.from(at, ([x, y]) => Math.atan2(y, x));
    this.mean = new Float64Array(count * count);
    this.along = new Float64Array(count * count);
    this.between = new Float64Array(count * count);
    for (let i = 0; i < count; i++) for (let j = 0; j < count; j++) {
      const own = this.length[i], other = this.length[j], mean = (own + other) / 2, k = i * count + j;
      if (i === j || mean === 0) continue;
      const along = (other - own) / mean, between = wrap(this.angle[j] - this.angle[i]), square = along * along + between * between || 1;
      this.mean[k] = mean;
      this.along[k] = along / square;
      this.between[k] = between / square;
    }
  }

  /** Shares of the children: gradient bands between each two of them, over length and
   * direction. */
  weights(x: number, y: number, out: number[]): number[] {
    const { at, length, angle, mean, along, between } = this, count = at.length;
    out.length = 0;
    const away = Math.hypot(x, y), direction = Math.atan2(y, x);
    let sum = 0;
    for (let i = 0; i < count; i++) {
      const own = length[i];
      // How far the point is turned from the child. The middle has no direction.
      const here = away === 0 || own === 0 ? 0 : wrap(direction - angle[i]);
      let weight = 1;
      for (let j = 0, k = i * count; j < count && weight > 0; j++, k++) {
        if (mean[k] === 0) continue;
        const passed = (away - own) / mean[k];
        if (own !== 0 && length[j] !== 0) weight = Math.min(weight, 1 - (passed * along[k] + here * between[k]));
        else {
          // Next to the middle, the direction of the point itself takes the place of the other.
          const step = (length[j] - own) / mean[k], turn = own !== 0 ? here : away === 0 ? 0 : wrap(direction - angle[j]);
          weight = Math.min(weight, 1 - (passed * step + here * turn) / (step * step + turn * turn));
        }
      }
      weight = Math.max(weight, 0);
      out.push(weight);
      sum += weight;
    }
    if (sum > 0) for (let i = 0; i < count; i++) out[i] /= sum;
    else if (count) out[nearest(at, x, y)] = 1;
    return out;
  }
}

/** Shares of the two children on both sides of a direction and of the one in the middle. */
export function wedgeWeights(at: readonly Point[], x: number, y: number, out: number[]): number[] {
  out.length = 0;
  for (let i = 0; i < at.length; i++) out.push(0);
  if (!at.length) return out;
  let middle = -1;
  at.forEach(([ax, ay], i) => { if (ax * ax + ay * ay < 1e-10) middle = i; });
  if (x * x + y * y < 1e-10) { out[middle < 0 ? nearest(at, x, y) : middle] = 1; return out; }
  const direction = Math.atan2(y, x);
  let left = -1, right = -1, toLeft = Infinity, toRight = Infinity;
  at.forEach(([ax, ay], i) => {
    if (i === middle) return;
    const turn = wrap(Math.atan2(ay, ax) - direction);
    if (turn <= 0 && -turn < toLeft) { toLeft = -turn; left = i; }
    if (turn >= 0 && turn < toRight) { toRight = turn; right = i; }
  });
  if (left < 0 || right < 0 || left === right || toLeft + toRight >= Math.PI) {
    const one = right < 0 || (left >= 0 && toLeft <= toRight) ? left : right;
    if (one < 0) { out[nearest(at, x, y)] = 1; return out; }
    const share = middle < 0 ? 1 : Math.min(Math.hypot(x, y) / Math.hypot(...at[one]), 1);
    if (middle >= 0) out[middle] = 1 - share;
    out[one] = share;
    return out;
  }
  const [ax, ay] = at[left], [bx, by] = at[right], area = ax * by - ay * bx;
  if (Math.abs(area) < 1e-12) { out[nearest(at, x, y)] = 1; return out; }
  const a = Math.max((x * by - y * bx) / area, 0), b = Math.max((ax * y - ay * x) / area, 0), sum = a + b;
  const whole = middle < 0 || sum > 1 ? sum : 1;
  out[left] = a / whole;
  out[right] = b / whole;
  if (middle >= 0) out[middle] = Math.max(1 - sum, 0);
  return out;
}

/** Smaller shares do not show. The others take their place. */
const MIN_WEIGHT = 0.001;

/** Shares of the children of a tree. What only depends on the tree is worked out once, and
 * the list belongs to the tree: its next call writes into it. */
type Shares = (x: number, y: number) => number[];
const trees = new WeakMap<MotionTree, Shares>();

function sharesOf(tree: MotionTree): Shares {
  let shares = trees.get(tree);
  if (shares) return shares;
  const { kind, children } = tree, at = children.map(child => child.at), out: number[] = [];
  if (kind === 0) {
    const thresholds = children.map(child => child.threshold);
    shares = x => lineWeights(thresholds, x, out);
  } else if (kind === 1) shares = (x, y) => wedgeWeights(at, x, y, out);
  else {
    const directions = new Directions(at);
    shares = (x, y) => directions.weights(x, y, out);
  }
  trees.set(tree, shares);
  return shares;
}

/** Leaves that no list holds now. A tree gives new ones for each step of each player. */
const spare: Leaf[] = [];

function add(out: Leaf[], clip: string, weight: number): void {
  for (const leaf of out) if (leaf.clip === clip) { leaf.weight += weight; return; }
  const leaf = spare.pop() ?? { clip, weight };
  leaf.clip = clip;
  leaf.weight = weight;
  out.push(leaf);
}

function collect(motion: Motion | null, parameters: ReadonlyMap<string, number>, rename: (clip: string) => string, out: Leaf[], weight: number): void {
  if (!motion || weight < MIN_WEIGHT) return;
  if ('clip' in motion) {
    add(out, rename(motion.clip), weight);
    return;
  }
  const { children } = motion;
  const weights = sharesOf(motion)(parameters.get(motion.x) ?? 0, parameters.get(motion.y) ?? 0);
  for (let i = 0; i < children.length; i++) collect(children[i].motion, parameters, rename, out, weight * weights[i]);
}

/** The movements that a tree shows for these parameters. `out` is a list to fill again. */
export function resolveMotion(motion: Motion | null, parameters: ReadonlyMap<string, number>, rename: (clip: string) => string, out: Leaf[] = []): Leaf[] {
  while (out.length) spare.push(out.pop()!);
  collect(motion, parameters, rename, out, 1);
  let sum = 0;
  for (const { weight } of out) sum += weight;
  if (sum > 0 && sum !== 1) for (const leaf of out) leaf.weight /= sum;
  return out;
}
