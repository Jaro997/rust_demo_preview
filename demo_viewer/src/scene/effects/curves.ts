import type { Colors, Curve, Line } from './effectFile.ts';

/** A number from 0 up to 1 that depends only on its arguments, so an effect looks
 * the same each time it plays. */
export function chance(seed: number, salt: number): number {
  let bits = Math.imul(seed ^ Math.imul(salt + 1, 0x9e3779b1), 0x85ebca6b);
  bits = Math.imul(bits ^ bits >>> 13, 0xc2b2ae35);
  return ((bits ^ bits >>> 16) >>> 0) / 4294967296;
}

/** A row of such numbers. */
export class Dice {
  private state: number;
  constructor(seed: number) { this.state = seed | 0; }
  next(): number {
    this.state = this.state + 0x6d2b79f5 | 0;
    let bits = Math.imul(this.state ^ this.state >>> 15, 1 | this.state);
    bits = bits + Math.imul(bits ^ bits >>> 7, 61 | bits) ^ bits;
    return ((bits ^ bits >>> 14) >>> 0) / 4294967296;
  }
}

function along(line: Line, time: number): number {
  const at = Math.max(0, Math.min(time, 1)) * (line.length - 1), step = Math.floor(at);
  const from = line[step];
  return step + 1 < line.length ? from + (line[step + 1] - from) * (at - step) : from;
}

/** Value of a curve. `random` chooses between two limits. */
export function valueAt(curve: Curve, time: number, random: number): number {
  if (typeof curve === 'number') return curve;
  if (!('line' in curve)) return curve[0] + (curve[1] - curve[0]) * random;
  const value = along(curve.line, time);
  return curve.other ? value + (along(curve.other, time) - value) * random : value;
}

/** Value of a curve for a particle, whose seed chooses between two limits. */
export function valueFor(curve: Curve, time: number, seed: number, salt: number): number {
  if (typeof curve === 'number') return curve;
  return 'line' in curve && !curve.other ? along(curve.line, time) : valueAt(curve, time, chance(seed, salt));
}

/** Largest value that a curve can have. */
export function highest(curve: Curve): number {
  if (typeof curve === 'number') return curve;
  if (!('line' in curve)) return Math.max(curve[0], curve[1]);
  return Math.max(...curve.line, ...curve.other ?? []);
}

/** True when a curve is zero everywhere. */
export function isZero(curve: Curve | undefined): boolean {
  if (curve === undefined || curve === 0) return true;
  if (typeof curve === 'number') return false;
  return 'line' in curve ? curve.line.every(value => value === 0) && (curve.other ?? []).every(value => value === 0) : curve[0] === 0 && curve[1] === 0;
}

const channel = (line: Colors['line'], step: number, share: number, index: number): number => {
  const from = line[step][index];
  return share > 0 ? from + (line[step + 1][index] - from) * share : from;
};

/** Multiply four numbers of `out` by a colour. */
export function tintBy(out: Float32Array, at: number, { line, other, pick }: Colors, time: number, random: number): void {
  const moment = Math.max(0, Math.min(pick ? random : time, 1)) * (line.length - 1), step = Math.floor(moment), share = moment - step;
  let otherStep = 0, otherShare = 0;
  if (other) {
    const place = Math.max(0, Math.min(time, 1)) * (other.length - 1);
    otherStep = Math.floor(place);
    otherShare = place - otherStep;
  }
  for (let i = 0; i < 4; i++) {
    const value = channel(line, step, share, i);
    out[at + i] *= other ? value + (channel(other, otherStep, otherShare, i) - value) * random : value;
  }
}
