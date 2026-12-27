// How fast a player runs. The recording has the time at which a position arrived, and
// that swings by some 30 ms around an even run. The speed from one sample to the next
// therefore swings between half and twice the true one, while many samples tell it well.

import { jumps, type PoseSample } from './pose.ts';
import { isKnownVec3 } from '../utils.ts';

/** Samples up to this far (ms) from another one belong to its speed. */
const REACH_MS = 300;
/** Slower than this (metres per ms) is standing. */
const STILL = 0.0005;
/** A longer gap (ms) between two samples is a rest, unless the way is as long as in a run. */
const GAP_MS = 250, LONG_GAP_MS = 500, RUNNING = 0.0027;
/** After a late packet the next ones come within a few ms. Their way took at least this long. */
const SHORT_MS = 100;

/** Way over the ground from one sample to the next, or null when the player rested or
 * was moved between them. */
function stride(from: PoseSample | null | undefined, to: PoseSample | null | undefined): readonly [number, number] | null {
  if (!from || !to || to.transform.discontinuity || from.transform.segment !== to.transform.segment) return null;
  const a = from.transform.position, b = to.transform.position, gap = to.tMs - from.tMs;
  if (!isKnownVec3(a) || !isKnownVec3(b) || gap <= 0 || gap > LONG_GAP_MS) return null;
  const x = b[0] - a[0], z = b[2] - a[2], way = Math.hypot(x, z);
  return way < (gap > GAP_MS ? RUNNING : STILL) * gap || jumps(way, gap) ? null : [x, z];
}

/** Speed over the ground at sample `at`, in metres per ms: the line that fits the way
 * over the time best. */
export function paceAt(samples: readonly { readonly sample: PoseSample | null }[], at: number): number {
  const middle = samples[at]?.sample;
  if (!middle) return 0;
  let count = 1, sumT = 0, sumS = 0, sumTT = 0, sumTS = 0, span = 0, total = 0;
  for (const side of [-1, 1]) {
    let way = 0, reach = 0, last: readonly [number, number] | null = null;
    for (let i = at + side; ; i += side) {
      const near = samples[i - side].sample!, other = samples[i]?.sample;
      const step = side < 0 ? stride(other, near) : stride(near, other);
      if (!step || !other) break;
      const time = other.tMs - middle.tMs;
      // Someone who turns back slows down before.
      if (Math.abs(time) > REACH_MS || (last && step[0] * last[0] + step[1] * last[1] < 0)) break;
      last = step;
      reach = time;
      way += Math.hypot(...step) * side;
      count++; sumT += time; sumS += way; sumTT += time * time; sumTS += time * way;
    }
    span += reach * side;
    total += way * side;
  }
  return span < SHORT_MS ? total / SHORT_MS : Math.max((count * sumTS - sumT * sumS) / (count * sumTT - sumT * sumT), 0);
}
