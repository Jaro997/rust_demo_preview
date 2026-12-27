// How often a hint was shown on this PC. A hint that everybody knows by now stays away.

const STORAGE_KEY = 'rust-demo-preview.shown';

let counts: Record<string, number> | null = null;
let round = 0;

function load(): Record<string, number> {
  if (counts) return counts;
  counts = {};
  try {
    const stored: unknown = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? '{}');
    if (typeof stored === 'object' && stored !== null) {
      for (const [id, count] of Object.entries(stored)) if (typeof count === 'number' && Number.isFinite(count)) counts[id] = count;
    }
  } catch { /* A damaged or blocked storage starts from zero. */ }
  return counts;
}

function save(): void {
  try { globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(load())); } catch { /* not remembered */ }
}

export function shownTimes(id: string): number { return load()[id] ?? 0; }

export function countShown(id: string): void {
  load()[id] = shownTimes(id) + 1;
  save();
}

/** True for the first `limit` calls on this PC. Each true counts as shown. */
export function showAgain(id: string, limit: number): boolean {
  if (shownTimes(id) >= limit) return false;
  countShown(id);
  return true;
}

/** Start all hints and first steps from the beginning. */
export function forgetShown(): void {
  counts = {};
  round++;
  save();
}

/** Another number after each `forgetShown`, for those who remember something themselves. */
export function shownRound(): number { return round; }
