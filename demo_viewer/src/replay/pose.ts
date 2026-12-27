import type { EntityState, PoseEndpoint, Transform, Vec3, ViewCurve } from './types.ts';
import { isKnownVec3 } from '../utils.ts';

/** Longest pause (ms) between two samples that one movement can cross. A server
 * that lags leaves pauses of up to 0.8 s in the middle of a run. */
export const POSE_LOOKAHEAD_MS = 1000;
/** Samples further apart than this (ms) do not shape each other's speed. */
export const POSE_NEIGHBOUR_MS = 500;
/** Samples of a moving entity normally come closer together than this (ms). */
export const STEADY_GAP_MS = 250;
/** An entity that stood still sends nothing, so its next sample is a start and
 * not a slow drift. The start is shown in the last moments before the sample. */
export const START_MIN_MS = 100;
/** Running speed of a player in metres per millisecond. */
const RUN_SPEED = 0.0055;
/** A longer and faster step than these is a jump (respawn, teleport). */
const JUMP_METRES = 2, JUMP_SPEED = 0.2, START_JUMP_SPEED = 0.03;

/** Two samples of one place within this time (ms) are one. */
const SAME_MS = 30;
/** The view of the recording player comes at most this much (ms) after the place. */
const VIEW_MS = 50;

/** Pitch and yaw in degrees. */
export type Angles = readonly [number, number];

/** One recorded position with its time. */
export interface PoseSample { readonly tMs: number; readonly transform: Transform; /** The view of a tick has come. */ readonly turned?: boolean }

/** The first position packet after a spawn. The converter marks it as a new
 * segment, because it comes from another packet type, but nothing jumped. */
function firstUpdate(from: Transform, to: Transform): boolean {
  return from.positionSource === 'base-entity' && to.positionSource === 'entity-position' && to.segment === from.segment + 1;
}

/** True when two transforms belong to one movement across a gap of `gap` ms.
 * Both use the same coordinate space, so the space itself may be unverified. The
 * rotation may come from another packet: it is the same one of the entity. */
export function compatible(from: Transform, to: Transform, gap: number): boolean {
  if (gap <= 0 || gap > POSE_LOOKAHEAD_MS || from.space !== to.space) return false;
  return firstUpdate(from, to) || (!to.discontinuity && from.segment === to.segment && from.positionSource === to.positionSource);
}

const distance = (a: Vec3, b: Vec3): number => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
const sameVector = (a: Transform['rotation'], b: Transform['rotation']): boolean => a === b || (!!a && !!b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);

/** Difference in degrees that comes from rounding alone. */
const ROUNDING = 1e-3;
const near = (a: Transform['rotation'], b: Transform['rotation']): boolean => isKnownVec3(a) && isKnownVec3(b) && a.every((value, axis) => Math.abs(value - (b as Vec3)[axis]) < ROUNDING);
const samePlace = (a: Transform, b: Transform): boolean => a.positionSource === b.positionSource && a.segment === b.segment && !b.discontinuity && sameVector(a.position, b.position);

/** True for a transform that tells nothing new. A packet with the whole entity, which
 * comes with every change of its state, says the last position and rotation again. As
 * a sample it would stop a player in the middle of a run. */
export function repeats(last: PoseSample, tMs: number, to: Transform): boolean {
  const from = last.transform;
  if (!samePlace(from, to)) return false;
  return (to.rotationSource === 'base-entity' && from.rotationSource === 'entity-position' && near(from.rotation, to.rotation)) || (tMs - last.tMs <= SAME_MS && sameVector(from.rotation, to.rotation));
}

/** A tick of the recording player tells the place, and the next packet the view that
 * belongs to it. Returns the sample with both, or null when `to` is no such packet. */
export function withTurn(last: PoseSample, tMs: number, to: Transform): PoseSample | null {
  if (to.positionSource !== 'player-tick' || last.turned || tMs - last.tMs > VIEW_MS || !samePlace(last.transform, to)) return null;
  return { tMs: last.tMs, transform: { ...last.transform, rotation: to.rotation, rotationSource: to.rotationSource }, turned: true };
}

/** Nobody goes this far in this time: a mount changes the space of a position without a mark. */
export const jumps = (metres: number, ms: number): boolean => metres > JUMP_METRES && metres / ms > JUMP_SPEED;

/** The position of `other`, when it is close enough in time to shape the speed at `at`. */
function neighbour(other: PoseSample | undefined, at: PoseSample): Transform | null {
  if (!other || !isKnownVec3(other.transform.position)) return null;
  const [first, second] = other.tMs < at.tMs ? [other, at] : [at, other];
  const gap = second.tMs - first.tMs;
  if (gap > POSE_NEIGHBOUR_MS || !compatible(first.transform, second.transform, gap)) return null;
  return jumps(distance(other.transform.position, at.transform.position as Vec3), gap) ? null : other.transform;
}

/** Speed at a sample between two steps, one axis at a time. The curve then never
 * leaves the range between two recorded positions (monotone cubic). */
function speedBetween(before: number, after: number, beforeMs: number, afterMs: number): number {
  if (before * after <= 0) return 0;
  const a = 2 * afterMs + beforeMs, b = afterMs + 2 * beforeMs;
  return (a + b) / (a / before + b / after);
}

/** From the recorded view to the one without kicks, at the sample before a movement, at
 * both of its ends, and at the one after it. Null where both are the same. */
export type CalmSteps = readonly [Angles | null, Angles | null, Angles | null, Angles | null];
const NO_TURN: Angles = [0, 0];

/** The movement from the current sample to the next one, or null for a jump and
 * for a change that does not move the entity. `before` and `after` are the samples
 * around the two; they only shape the speed at the recorded positions. */
export function poseEndpoint(entity: string, from: Transform, fromMs: number | undefined, to: PoseSample, before?: PoseSample, after?: PoseSample, calm?: CalmSteps): PoseEndpoint | null {
  const a = from.position, b = to.transform.position;
  // A position without a time can be in the space of an earlier parent.
  if (fromMs === undefined || !isKnownVec3(a) || !isKnownVec3(b)) return null;
  const known = to.tMs - fromMs <= POSE_LOOKAHEAD_MS;
  const gap = known ? to.tMs - fromMs : POSE_LOOKAHEAD_MS;
  if (!compatible(from, to.transform, gap)) return null;
  const step = distance(a, b);
  if (step === 0 && sameVector(from.rotation, to.transform.rotation) && !calm) return null;
  const current: PoseSample | null = known ? { tMs: fromMs, transform: from } : null;
  const previous = current && neighbour(before, current);
  let steady = known && gap <= STEADY_GAP_MS;
  // A pause in the middle of a run keeps the speed of the run.
  if (!steady && previous && current) steady = step / gap >= distance(previous.position as Vec3, a) / (current.tMs - before!.tMs) / 2 && step > 0;
  const duration = steady ? gap : Math.min(gap, STEADY_GAP_MS, Math.max(START_MIN_MS, step / RUN_SPEED));
  if (step > JUMP_METRES && step / duration > (steady ? JUMP_SPEED : START_JUMP_SPEED)) return null;
  const next = neighbour(after, to);
  const beforeMs = previous ? fromMs - before!.tMs : 0, afterMs = next ? after!.tMs - to.tMs : 0;
  /** Speeds at both ends of one value, from its steps before, in, and after the movement. */
  const speeds = (first: number, middle: number, last: number): [number, number] => {
    const speed = middle / duration;
    return [!steady ? 0 : previous ? speedBetween(first / beforeMs, speed, beforeMs, duration) : speed, next ? speedBetween(speed, last / afterMs, duration, afterMs) : 0];
  };
  const fromVelocity: Vec3 = [0, 0, 0], toVelocity: Vec3 = [0, 0, 0];
  for (let axis = 0; axis < 3; axis++) {
    const first = previous ? a[axis] - previous.position![axis]! : 0, last = next ? next.position![axis]! - b[axis] : 0;
    [fromVelocity[axis], toVelocity[axis]] = speeds(first, b[axis] - a[axis], last);
  }
  const endpoint: PoseEndpoint = { entity, fromMs: to.tMs - duration, toMs: to.tMs, from, to: to.transform, fromVelocity, toVelocity };
  const turn = viewStep(from, to.transform);
  if (turn) {
    const first = viewStep(previous, from) ?? NO_TURN, last = viewStep(to.transform, next) ?? NO_TURN;
    const curveOf = (one: Angles, two: Angles, three: Angles): ViewCurve => {
      const pitch = speeds(one[0], two[0], three[0]), yaw = speeds(one[1], two[1], three[1]);
      return { step: two, from: [pitch[0], yaw[0]], to: [pitch[1], yaw[1]] };
    };
    endpoint.turn = curveOf(first, turn, last);
    if (calm) {
      const [one, two, three, four] = calm.map(angles => angles ?? NO_TURN);
      const between = (way: Angles, a: Angles, b: Angles): Angles => [way[0] + b[0] - a[0], way[1] + b[1] - a[1]];
      endpoint.calm = { start: two, ...curveOf(between(first, one, two), between(turn, two, three), between(last, three, four)) };
    }
  }
  return endpoint;
}

/** How a player goes over the ground at `tMs`, in metres per second: along the curve,
 * with the steady speed of the run. Null when nothing tells it. */
export function endpointRun(endpoint: PoseEndpoint, tMs: number): Vec3 | null {
  const { pace, fromMs, toMs, fromVelocity, toVelocity } = endpoint, a = endpoint.from.position as Vec3, b = endpoint.to.position as Vec3;
  if (!pace || !fromVelocity || !toVelocity || tMs < fromMs) return null;
  const duration = toMs - fromMs, u = Math.min(1, (tMs - fromMs) / duration);
  const at = (axis: number): number => (b[axis] - a[axis]) / duration * 6 * (u - u * u) + fromVelocity[axis] * (1 - 4 * u + 3 * u * u) + toVelocity[axis] * (3 * u * u - 2 * u);
  let x = at(0), z = at(2);
  // The curve rests at its ends, but the direction is known.
  if (Math.hypot(x, z) < 1e-5) { x = b[0] - a[0]; z = b[2] - a[2]; }
  const length = Math.hypot(x, z), speed = pace[0] + (pace[1] - pace[0]) * u;
  return length === 0 ? null : [x / length * speed, at(1) * 1000, z / length * speed];
}

/** Pitch and yaw in degrees from one upright rotation to another, the short way round.
 * Null for a thing that leans to a side: its angles do not turn it evenly. */
export function viewStep(from: Transform | null, to: Transform | null): Angles | null {
  const a = from?.rotation, b = to?.rotation;
  if (!isKnownVec3(a) || !isKnownVec3(b) || Math.abs(a[2]) > ROUNDING || Math.abs(b[2]) > ROUNDING) return null;
  const short = (angle: number): number => angle - Math.round(angle / 360) * 360;
  return [short(b[0] - a[0]), short(b[1] - a[1])];
}

/** Cubic curve over a step from 0 to `step`, with the speeds at both ends. */
function curve(step: number, from: number, to: number, duration: number, u: number): number {
  const u2 = u * u, u3 = u2 * u;
  return step * (3 * u2 - 2 * u3) + from * (u3 - 2 * u2 + u) * duration + to * (u3 - u2) * duration;
}

/** Rotation of a movement at `tMs` for things that stay upright, or null. */
export function endpointRotation(endpoint: PoseEndpoint, tMs: number): Vec3 | null { return viewAt(endpoint, endpoint.turn, NO_TURN, tMs); }

/** The same without the kicks of a gun. Null where that is the recorded rotation. */
export function endpointCalm(endpoint: PoseEndpoint, tMs: number): Vec3 | null { return viewAt(endpoint, endpoint.calm, endpoint.calm?.start, tMs); }

function viewAt({ fromMs, toMs, from }: PoseEndpoint, way: ViewCurve | undefined, start: Angles = NO_TURN, tMs: number): Vec3 | null {
  if (!way || !isKnownVec3(from.rotation)) return null;
  const duration = toMs - fromMs, u = Math.max(0, Math.min(1, (tMs - fromMs) / duration));
  const at = (axis: 0 | 1): number => start[axis] + curve(way.step[axis], way.from[axis], way.to[axis], duration, u);
  return [from.rotation[0] + at(0), from.rotation[1] + at(1), 0];
}

/** Position of a movement at `tMs`. It meets both recorded positions exactly. */
export function endpointPosition(endpoint: PoseEndpoint, tMs: number): Vec3 {
  const { fromVelocity, toVelocity } = endpoint, a = endpoint.from.position as Vec3, b = endpoint.to.position as Vec3;
  const duration = endpoint.toMs - endpoint.fromMs, u = Math.max(0, Math.min(1, (tMs - endpoint.fromMs) / duration));
  if (!fromVelocity || !toVelocity) return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
  const at = (axis: number): number => a[axis] + curve(b[axis] - a[axis], fromVelocity[axis], toVelocity[axis], duration, u);
  return [at(0), at(1), at(2)];
}

/** True for a player who stands on something, such as a boat, that is not in the
 * world at the moment. Only the position on that thing is known then, so the player
 * has no place on the map. The recording writes "no parent" as the ID 0. */
export function lostParent(row: EntityState, isHere: (entity: string) => boolean): boolean {
  const { player, parent } = row.components;
  if (!player || !parent || parent.networkId === null || parent.networkId === '0') return false;
  return parent.entity === null || !isHere(parent.entity);
}
