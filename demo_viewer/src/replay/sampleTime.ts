// The time at which a player really was at a recorded place. This is an estimate of the
// viewer; the game does not do it. A position has the time at which its packet arrived,
// and that swings by some 30 ms around an even run, so a runner drawn by it speeds up and
// slows down ten times a second. Here every sample of an even run moves a little in time,
// to where a line through its neighbours has it. The places stay as they are recorded.

import { POSE_LOOKAHEAD_MS, POSE_NEIGHBOUR_MS, type PoseSample } from './pose.ts';
import { isKnownVec3 } from '../utils.ts';

/** Longest shift in milliseconds. With 0 every sample keeps its recorded time. */
export const MAX_SHIFT_MS = 40;

/** Samples up to this far (ms) from another one tell its time. */
const REACH_MS = 400;
/** Longest time (ms) between two samples of a run. */
const GAP_MS = 250;
/** Slowest run, in metres per millisecond. */
const SLOW = 0.001;
/** Steeper than this, up or down, is a jump or a fall. */
const STEEP = 0.7;
/** Shift of a step: all of it up to the first difference in direction, none from the
 * second (cosines of 25 and 50 degrees). */
const STRAIGHT = 0.906, BENT = 0.643;
/** The same for the difference between the speeds before and after a sample. */
const EVEN = 0.35, UNEVEN = 0.8;
/** A shot of the player this near (ms) leaves a sample at its time, so that the place and
 * the aim agree. From the second distance on the shift is whole. */
const SHOT_MS = 80, QUIET_MS = 330;
/** Two samples keep this share of their distance in time. */
const APART = 0.3;
/** Data after a moment (ms) that its movements need. */
export const POSE_READ_MS = POSE_LOOKAHEAD_MS + POSE_NEIGHBOUR_MS + GAP_MS + REACH_MS;

export interface Timed { readonly sample: PoseSample | null; shift?: number }

interface Step { readonly x: number; readonly z: number; readonly way: number; readonly ms: number }

/** The step of a run between two samples, or null for anything else. */
function stepOf(from: PoseSample | null | undefined, to: PoseSample | null | undefined): Step | null {
  if (!from || !to || to.transform.discontinuity || from.transform.segment !== to.transform.segment || from.transform.space !== to.transform.space) return null;
  const a = from.transform.position, b = to.transform.position, ms = to.tMs - from.tMs;
  if (!isKnownVec3(a) || !isKnownVec3(b) || ms <= 0 || ms > GAP_MS) return null;
  const x = b[0] - a[0], z = b[2] - a[2], way = Math.hypot(x, z);
  return way < SLOW * ms || Math.abs(b[1] - a[1]) > STEEP * way ? null : { x, z, way, ms };
}

/** 1 up to `full`, 0 from `none`, and a line between them. */
const share = (value: number, full: number, none: number): number => Math.min(Math.max((none - value) / (none - full), 0), 1);

/** What the line through the neighbours says about one sample, without the limits. */
function wanted(track: readonly Timed[], at: number): number {
  const middle = track[at]?.sample;
  if (!middle) return 0;
  let count = 1, sumT = 0, sumS = 0, sumTT = 0, sumTS = 0, straight = 1;
  const pace = [0, 0];
  const first = [stepOf(track[at - 1]?.sample, middle), stepOf(middle, track[at + 1]?.sample)];
  if (!first[0] || !first[1]) return 0;
  for (const side of [0, 1]) {
    let way = 0, ms = 0, last = first[1 - side]!;
    for (let i = at; ; i += side * 2 - 1) {
      const step = side ? stepOf(track[i].sample, track[i + 1]?.sample) : stepOf(track[i - 1]?.sample, track[i].sample);
      if (ms > 0 && ms + (step?.ms ?? 0) > REACH_MS) break;
      // A run that ends or begins this near is not even.
      if (!step) return 0;
      straight = Math.min(straight, share(-(step.x * last.x + step.z * last.z) / (step.way * last.way), -STRAIGHT, -BENT));
      last = step;
      way += step.way;
      ms += step.ms;
      const t = side ? ms : -ms, s = side ? way : -way;
      count++; sumT += t; sumS += s; sumTT += t * t; sumTS += t * s;
    }
    pace[side] = way / ms;
  }
  const speed = (count * sumTS - sumT * sumS) / (count * sumTT - sumT * sumT);
  const uneven = Math.abs(pace[1] - pace[0]) / Math.max(speed, SLOW);
  return speed > SLOW ? (sumT / count - sumS / count / speed) * straight * share(uneven, EVEN, UNEVEN) : 0;
}

/** How far a sample moves in time, in milliseconds. It depends on the samples around it
 * and the times of the shots of the player alone. Their order never changes. */
export function shiftOf(track: readonly Timed[], at: number, shots: readonly number[] = []): number {
  const own = track[at];
  if (!own.sample) return 0;
  if (own.shift !== undefined) return own.shift;
  const limited = (i: number): number => {
    const tMs = track[i].sample?.tMs ?? 0, away = shots.reduce((least, shot) => Math.min(least, Math.abs(shot - tMs)), Infinity);
    return away <= SHOT_MS ? 0 : Math.min(Math.max(wanted(track, i), -MAX_SHIFT_MS), MAX_SHIFT_MS) * share(-away, -QUIET_MS, -SHOT_MS);
  };
  let shift = limited(at);
  if (shift !== 0) {
    // Both samples of a pair give way by the same share when they would come too close.
    const [other, gap, room] = shift > 0
      ? [Math.max(-limited(at + 1), 0), track[at + 1].sample!.tMs - own.sample.tMs, shift]
      : [Math.max(limited(at - 1), 0), own.sample.tMs - track[at - 1].sample!.tMs, -shift];
    shift *= Math.min(1, gap * (1 - APART) / (room + other));
  }
  return own.shift = shift || 0;
}
