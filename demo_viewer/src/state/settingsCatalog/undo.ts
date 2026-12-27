// Takes back changes of the settings, one at a time.

import { leafStore } from '../leafStore.ts';
import type { ViewerSettings } from '../settings.ts';

const MAX_STEPS = 20;
/** Steps of the arrow keys on one slider count as one when they come this fast (ms). */
const JOIN_MS = 1000;

export interface UndoStep {
  /** What changed, for example `Quality Ultra`. */
  readonly what: string;
  readonly before: ViewerSettings;
  readonly after: ViewerSettings;
  /** Slider that a key moved, and when. */
  readonly keyed?: { readonly id: string; readonly atMs: number };
}

/** The last changes, the newest at the end. They stay as long as the page is open. */
export const undo = leafStore<{ steps: readonly UndoStep[] }>({ steps: [] });

/** The steps with a new one at the end. */
export function addStep(steps: readonly UndoStep[], step: UndoStep): readonly UndoStep[] {
  const last = steps.at(-1);
  const joined = last?.keyed && step.keyed && last.keyed.id === step.keyed.id && step.keyed.atMs - last.keyed.atMs < JOIN_MS;
  return joined ? [...steps.slice(0, -1), { ...step, before: last.before }] : [...steps, step].slice(-MAX_STEPS);
}

/** Put back the values that differ between `before` and `after`. All others stay, for
 * example a volume that the play bar changed since then. */
function restore<T extends object>(now: T, before: T, after: T): T {
  const next = { ...now };
  for (const key of Object.keys(before) as (keyof T)[]) {
    const was = before[key];
    if (was === after[key]) continue;
    next[key] = typeof was === 'object' && was !== null ? restore(now[key] as T[keyof T] & object, was, after[key] as T[keyof T] & object) : was;
  }
  return next;
}

export function takeBack(now: ViewerSettings, step: UndoStep): ViewerSettings {
  return restore(now, step.before, step.after);
}
