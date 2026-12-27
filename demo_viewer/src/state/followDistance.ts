// Remembers on this PC how far the follow camera stays away from the player.

const STORAGE_KEY = 'rust-demo-preview.follow-distance';
/** The wheel must rest this long, so that a turn of it is one change (ms). */
const REST_MS = 500;

/** The distance of the last visit in metres, or null. */
export function storedDistance(): number | null {
  try {
    const stored = Number.parseFloat(globalThis.localStorage?.getItem(STORAGE_KEY) ?? '');
    return Number.isFinite(stored) ? stored : null;
  } catch { return null; }
}

/** Stores a distance once it has rested. */
export class DistanceMemory {
  private value: number;
  private changedAt: number | null = null;

  constructor(value: number) { this.value = value; }

  /** Call often with the present distance. */
  watch(distance: number, now: number): void {
    if (distance !== this.value) { this.value = distance; this.changedAt = now; return; }
    if (this.changedAt === null || now - this.changedAt < REST_MS) return;
    this.changedAt = null;
    try { globalThis.localStorage?.setItem(STORAGE_KEY, distance.toFixed(2)); } catch { /* not remembered */ }
  }
}
