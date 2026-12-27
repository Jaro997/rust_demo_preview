// Animation signals of the game: an attack, a reload, a gesture. They are no
// state, so the engine sends the page those of the time that a step crossed.

import type { SignalEvent } from './types.ts';

/** A seek gives the signals of this long before its time, so that the page can
 * continue a reload that has started. */
export const SIGNAL_LOOKBACK_MS = 5_000;
/** Most signals in one reply. Normal playback stays far below it. */
export const MAX_SIGNALS = 256;

/** Keep a long list small: the newest signal of each entity and kind, and of
 * these the newest ones. The order stays. */
export function limitSignals(signals: SignalEvent[]): SignalEvent[] {
  if (signals.length <= MAX_SIGNALS) return signals;
  const seen = new Set<string>(), kept: SignalEvent[] = [];
  for (let i = signals.length - 1; i >= 0 && kept.length < MAX_SIGNALS; i--) {
    const key = `${signals[i].entity}/${signals[i].signal}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(signals[i]);
  }
  return kept.reverse();
}
