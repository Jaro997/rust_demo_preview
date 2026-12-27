// The moments of a demo that are worth a look. The keys N and B go from one to the next.

import { clockLabel } from '../utils.ts';
import { beforeDeath, playerDeaths } from './deathMarks.ts';
import { markTimes } from './marks.ts';
import type { DemoOverview } from './overview.ts';
import type { ReplayUI } from './replayUi.ts';
import { getSnapshot, type UiState } from './store.ts';

export interface Moment {
  readonly tMs: number;
  /** Where the jump lands. */
  readonly landMs: number;
  readonly message: string;
}

/** A step with fewer explosions is no moment, and neither is one with less than this share
 * of the largest step of the demo. */
const LEAST = 5, LEAST_SHARE = 0.25;
/** No larger step is this near (ms). */
const AROUND_MS = 60_000;

/** The steps in which a fight was at its highest. Of equal steps the first one counts. */
export function explosionMoments({ stepMs, raidTimeline }: DemoOverview): { tMs: number; count: number }[] {
  const least = Math.max(LEAST, Math.max(...raidTimeline) * LEAST_SHARE), around = Math.floor(AROUND_MS / stepMs);
  const isHighest = (count: number, step: number): boolean =>
    raidTimeline.slice(Math.max(0, step - around), step).every(other => other < count)
    && raidTimeline.slice(step + 1, step + 1 + around).every(other => other <= count);
  return raidTimeline.flatMap((count, step) => count >= least && isHighest(count, step) ? [{ tMs: step * stepMs, count }] : []);
}

/** Moments with less time between them count as one (ms). It is longer than the time that a
 * jump lands before its moment, so the way back never ends at the same one. */
const APART_MS = 8000;

/** Leave out what is near a moment that stands before it in the list, and sort by time. */
function apart(moments: readonly Moment[]): Moment[] {
  const kept: Moment[] = [];
  for (const moment of moments) if (kept.every(other => Math.abs(other.tMs - moment.tMs) > APART_MS)) kept.push(moment);
  return kept.sort((a, b) => a.tMs - b.tMs);
}

/** A moment that one sees coming. */
const withLead = (tMs: number, message: string): Moment => ({ tMs, landMs: beforeDeath(tMs), message });

/** All moments of the demo by time. The most important kind stands first in the list. */
export function momentsOf(s: Pick<UiState, 'activity' | 'overview' | 'targetSteamId' | 'recorderId' | 'settings'>): Moment[] {
  const watched = s.targetSteamId ?? s.recorderId, time = (tMs: number): string => clockLabel(tMs, s.settings.seconds);
  const deaths = playerDeaths(s.activity).filter(row => row.steamId === watched);
  return apart([
    ...markTimes().map(tMs => ({ tMs, landMs: tMs, message: `Mark at ${time(tMs)}.` })),
    ...deaths.map(row => withLead(row.tMs, `${row.name ?? row.steamId} died at ${time(row.tMs)}. Starting 5 s before.`)),
    ...(s.overview ? explosionMoments(s.overview) : []).map(({ tMs, count }) => withLead(tMs, `${count} explosions at ${time(tMs)}.`)),
  ]);
}

/** A moment that began this recently is the present one, so back means the one before it.
 * Later, back starts it again (ms). */
const PRESENT_MS = 5000;

/** The moment after or before `nowMs`, or null. */
export function momentFrom(moments: readonly Moment[], nowMs: number, step: 1 | -1): Moment | null {
  const last = moments.filter(moment => moment.landMs <= nowMs).length - 1;
  if (step > 0) return moments[last + 1] ?? null;
  const isPresent = last >= 0 && nowMs - moments[last]!.landMs <= PRESENT_MS;
  return moments[isPresent ? last - 1 : last] ?? null;
}

export function goToMoment(ui: ReplayUI, step: 1 | -1): void {
  const s = getSnapshot(), moment = momentFrom(momentsOf(s), s.targetMs ?? s.currentMs, step);
  if (moment) ui.jump({ tMs: moment.landMs, message: moment.message });
  else ui.say(step > 0 ? 'No later moment.' : 'No earlier moment.');
}
