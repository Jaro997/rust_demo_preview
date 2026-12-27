// Movements at the playhead. The samples of every entity around it are kept, so one
// step reads only the events that come into view and not the whole look-ahead. They
// come from the events alone: a seek finds the same movements as playback.

import type { PoseEndpoint, ReplayEvent, ReplayState } from './types.ts';
import type { ReplaySource } from './source.ts';
import { POSE_LOOKAHEAD_MS, poseEndpoint, repeats, withTurn, type Angles, type CalmSteps, type PoseSample } from './pose.ts';
import { calmLook } from './calmLook.ts';
import { paceAt } from './pace.ts';
import { POSE_READ_MS, shiftOf } from './sampleTime.ts';
import { invalidatesTransform } from './reducer.ts';
import { yieldControl } from './yield.ts';

/** Events read between cooperative yields. */
const YIELD_EVENTS = 2048;
/** Signal of a player who fires or strikes. */
const ATTACK = 0;

/** A sample of an entity, or the end of its movement (`sample` null). */
interface Entry { readonly seq: number; readonly tMs: number; sample: PoseSample | null; shift?: number; calm?: Angles | null }
interface Held { readonly seq: number; readonly from: object; readonly endpoint: PoseEndpoint | null }

export class PoseWindow {
  private readonly archive: Pick<ReplaySource, 'manifest' | 'events'>;
  private readonly tracks = new Map<string, Entry[]>();
  /** Times at which each player fired. */
  private readonly shots = new Map<string, number[]>();
  private readonly held = new Map<string, Held>();
  private startSeq = -1;
  private scannedSeq = -1;

  constructor(archive: Pick<ReplaySource, 'manifest' | 'events'>) { this.archive = archive; }

  /** Movements that are under way at `target`. An unchanged one keeps its object. */
  async at(state: ReplayState, target: number, signal: AbortSignal): Promise<PoseEndpoint[]> {
    if (state.afterSeq < this.startSeq || state.afterSeq > this.scannedSeq) {
      this.tracks.clear();
      this.held.clear();
      this.shots.clear();
      this.scannedSeq = -1;
    }
    this.startSeq = state.afterSeq;
    await this.read(target - POSE_READ_MS, target + POSE_READ_MS, signal);
    for (const [player, times] of this.shots) {
      while (times.length && times[0] < target - POSE_READ_MS) times.shift();
      if (!times.length) this.shots.delete(player);
    }
    const result: PoseEndpoint[] = [];
    for (const [entity, track] of this.tracks) {
      let old = 0;
      while (old < track.length && track[old].tMs < target - POSE_READ_MS) old++;
      if (old) track.splice(0, old);
      if (!track.length) {
        this.tracks.delete(entity);
        this.held.delete(entity);
        continue;
      }
      const endpoint = this.movement(state, target, entity, track);
      if (endpoint && endpoint.fromMs <= target) result.push(endpoint);
    }
    return result;
  }

  /** The movement that leads to the next sample. */
  private movement(state: ReplayState, target: number, entity: string, track: readonly Entry[]): PoseEndpoint | null {
    let at = 0;
    while (at < track.length && track[at].seq <= state.afterSeq) at++;
    const { player, parent } = state.entities.get(entity)?.components ?? {};
    const shots = player ? this.shots.get(entity) : undefined;
    // What stands on something else must keep its time, or it would slide on it.
    const shift = (i: number): number => player && !parent?.entity ? shiftOf(track, i, shots) : 0;
    const timed = (i: number): PoseSample | undefined => {
      const sample = track.at(i)?.sample, moved = i >= 0 && sample ? shift(i) : 0;
      return i < 0 || !sample ? undefined : moved === 0 ? sample : { ...sample, tMs: sample.tMs + moved };
    };
    // A sample can come a little before or after its record.
    if (at > 0 && track[at]?.sample && (timed(at)?.tMs ?? Infinity) < target) at++;
    else if (at > 1 && (timed(at - 1)?.tMs ?? 0) > target) at--;
    const next = track.at(at);
    // The samples after a later one may not be read yet, and they shape its movement.
    if (at === track.length || !next?.sample || next.tMs > target + POSE_LOOKAHEAD_MS) return null;
    // An entity that has been still for long has only its state.
    const from = at > 0 ? track[at - 1].sample : null, transform = from?.transform ?? state.entities.get(entity)?.components.transform;
    if (!transform || (at > 0 && !from)) return null;
    let held = this.held.get(entity);
    if (held?.seq !== next.seq || held.from !== transform) {
      const endpoint = poseEndpoint(entity, transform, timed(at - 1)?.tMs ?? state.sampleTimes.get(entity), timed(at)!, timed(at - 2), timed(at + 1), shots && calmAround(track, at, shots));
      if (endpoint && at > 0 && player) endpoint.pace = [paceAt(track, at - 1) * 1000, paceAt(track, at) * 1000];
      held = { seq: next.seq, from: transform, endpoint };
      this.held.set(entity, held);
    }
    return held.endpoint;
  }

  private async read(since: number, until: number, signal: AbortSignal): Promise<void> {
    const { events } = this.archive.manifest;
    let low = 0, high = events.length, sinceYield = 0;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (events[mid].lastSeq <= this.scannedSeq || events[mid].lastTMs < since) low = mid + 1;
      else high = mid;
    }
    for (let position = low; position < events.length && events[position].firstTMs <= until; position++) {
      const rows = await this.archive.events(events[position], signal);
      // Sequence numbers have no gaps, so the first unread row is known.
      for (let row = Math.max(0, this.scannedSeq + 1 - events[position].firstSeq); row < rows.length; row++) {
        const event = rows[row];
        if (event.tMs > until) return;
        if (event.tMs >= since) this.add(event);
        this.scannedSeq = event.seq;
        if (++sinceYield >= YIELD_EVENTS) {
          sinceYield = 0;
          signal.throwIfAborted();
          await yieldControl();
          signal.throwIfAborted();
        }
      }
    }
  }

  private add(event: ReplayEvent): void {
    if (event.kind === 'signal.event' && event.signal === ATTACK && event.player !== null) {
      const times = this.shots.get(event.player);
      if (times) times.push(event.tMs);
      else this.shots.set(event.player, [event.tMs]);
    }
    if (event.kind !== 'entity.patch' && event.kind !== 'entity.spawn' && event.kind !== 'entity.remove') return;
    const transform = event.kind === 'entity.patch' ? event.set.transform : event.kind === 'entity.spawn' ? event.components.transform : undefined;
    const ends = invalidatesTransform(event);
    if (!ends && !transform) return;
    const { seq, tMs } = event;
    let track = this.tracks.get(event.entity);
    if (!track) this.tracks.set(event.entity, track = []);
    const last = ends ? undefined : track.at(-1);
    if (last?.sample && transform) {
      if (repeats(last.sample, tMs, transform)) return;
      const turned = withTurn(last.sample, tMs, transform);
      if (turned) { last.sample = turned; return; }
      // Two samples of one moment are one.
      if (last.tMs === tMs) track.pop();
    }
    if (ends) track.push({ seq, tMs, sample: null });
    if (transform) track.push({ seq, tMs, sample: { tMs, transform } });
  }
}

/** How the view around the movement to sample `at` changes without the kicks of the gun.
 * Undefined where it stays as it is recorded. */
function calmAround(track: readonly Entry[], at: number, shots: readonly number[]): CalmSteps | undefined {
  const calm = (i: number): Angles | null => {
    const entry = i < 0 ? undefined : track.at(i);
    if (!entry) return null;
    if (entry.calm === undefined) entry.calm = calmLook(track, i, shots);
    return entry.calm;
  };
  const from = calm(at - 1), to = calm(at);
  return from || to ? [calm(at - 2), from, to, calm(at + 1)] : undefined;
}
