// Where a player who shoots looks, without the kicks of the gun. The recording has the
// view with every kick, so a line along it jumps about. What a kick does is known only
// after it: the view goes up and comes back within a fifth of a second. A replay knows
// what comes next, so nothing here lags behind.

import { compatible, STEADY_GAP_MS, START_MIN_MS, viewStep, type Angles, type PoseSample } from './pose.ts';

/** The view at a time counts as calm in the middle of this many ms before and after it. A
 * way that comes back in less than this time vanishes, and a turn stays as it was. */
const REACH_MS = 250;
/** The small zigzag of a spray that is left spreads over this time (ms) to both sides. */
const SOFT_MS = 90;
/** Step (ms) in which the way of the view is read, and the one between two middles. */
const GRID_MS = 25, SOFT_STEP_MS = 45;
/** Most degrees that the zigzag may take away. */
const MOST_SOFT = 0.8;
/** Most degrees between the calm view and the recorded one: a kick goes up, so there is
 * more room down. The rest is a turn of the player. */
const MOST_DOWN = 10, MOST_UP = 2, MOST_ASIDE = 2;
/** A shot moves the view from a little before its record to this long (ms) after it. */
const BEFORE_MS = 100, AFTER_MS = 400;
/** The calm view comes and goes within these times (ms) before and after that. */
const COMING_MS = 200, GOING_MS = 300;

/** A place on the way of the view: a time from the middle sample on, and the angles from
 * its view on. */
interface Step { readonly tMs: number; readonly view: Angles }
interface Entry { readonly sample: PoseSample | null }

const clamp = (value: number, least: number, most: number): number => Math.min(most, Math.max(least, value));

/** How much a shot nearby moves the view at a time, from 0 to 1. */
export function shotShare(tMs: number, shots: readonly number[]): number {
  let share = 0;
  for (const shot of shots) {
    const after = tMs - shot;
    if (after < -BEFORE_MS - COMING_MS) break;
    share = Math.max(share, Math.min(1, (after + BEFORE_MS + COMING_MS) / COMING_MS, (AFTER_MS + GOING_MS - after) / GOING_MS));
  }
  return share;
}

/** The way of the view from sample `at` to one side, as it is drawn: a view that rests
 * moves only shortly before its next sample. `whole` says that it does not break off. */
function wayTo(side: 1 | -1, track: readonly Entry[], at: number): { steps: Step[]; whole: boolean } {
  const steps: Step[] = [], middle = track[at].sample!;
  let near = middle, view: Angles = [0, 0];
  for (let i = at + side; ; i += side) {
    if (i < 0 || i >= track.length) return { steps, whole: true };
    const other = track[i].sample;
    const [first, second] = side > 0 ? [near, other] : [other, near];
    if (!first || !second) return { steps, whole: false };
    const gap = second.tMs - first.tMs, step = viewStep(first.transform, second.transform);
    // A pause of any length is a rest.
    if (!step || !compatible(first.transform, second.transform, Math.min(gap, STEADY_GAP_MS))) return { steps, whole: false };
    const next: Angles = [view[0] + step[0] * side, view[1] + step[1] * side];
    if (gap > STEADY_GAP_MS) steps.push({ tMs: second.tMs - START_MIN_MS - middle.tMs, view: side > 0 ? view : next });
    near = side > 0 ? second : first;
    view = next;
    steps.push({ tMs: near.tMs - middle.tMs, view });
    if (Math.abs(near.tMs - middle.tMs) > REACH_MS + SOFT_MS) return { steps, whole: true };
  }
}

/** Value of one axis in the middle of the time around `tMs`: half of the time the view is
 * above it, and half below. */
function middleOf(at: (tMs: number) => number, tMs: number, reach: number): number {
  const count = Math.floor(reach / GRID_MS), values = new Float64Array(count * 2 + 1);
  for (let i = -count; i <= count; i++) values[i + count] = at(tMs + (count ? i * reach / count : 0));
  return values.sort()[count];
}

/** Pitch and yaw in degrees from the recorded view at sample `at` to the calm one, or null
 * where both are the same. `shots` are the times at which the player fired, in order. */
export function calmLook(track: readonly Entry[], at: number, shots: readonly number[]): Angles | null {
  const middle = track[at]?.sample;
  if (!middle) return null;
  const share = shotShare(middle.tMs, shots);
  const later = track[at + 1]?.sample;
  // A view that rests shows as it is recorded.
  if (share <= 0 || !later || later.tMs - middle.tMs > STEADY_GAP_MS) return null;
  const left = wayTo(-1, track, at), right = wayTo(1, track, at);
  const steps = [...left.steps.reverse(), { tMs: 0, view: [0, 0] as Angles }, ...right.steps];
  // Both sides have the same length: the middle of a turn then stays where it is.
  const room = Math.min(left.whole ? Infinity : -steps[0].tMs, right.whole ? Infinity : steps.at(-1)!.tMs);
  const calm = ([0, 1] as const).map(axis => {
    const value = (tMs: number): number => {
      const next = steps.findIndex(step => step.tMs >= tMs);
      if (next <= 0) return steps.at(next)!.view[axis];
      const a = steps[next - 1], b = steps[next];
      return a.view[axis] + (b.view[axis] - a.view[axis]) * (tMs - a.tMs) / (b.tMs - a.tMs);
    };
    const own = middleOf(value, 0, Math.min(REACH_MS, room));
    let sum = 0, weight = 0;
    for (let tMs = -SOFT_MS; tMs <= SOFT_MS; tMs += SOFT_STEP_MS) {
      const reach = room - Math.abs(tMs);
      if (reach < 0) continue;
      const part = 1 - Math.abs(tMs) / (SOFT_MS + SOFT_STEP_MS);
      sum += part * middleOf(value, tMs, Math.min(REACH_MS, reach));
      weight += part;
    }
    return own + clamp(sum / weight - own, -MOST_SOFT, MOST_SOFT);
  });
  // A positive pitch looks down.
  return [clamp(calm[0], -MOST_UP, MOST_DOWN) * share, clamp(calm[1], -MOST_ASIDE, MOST_ASIDE) * share];
}
