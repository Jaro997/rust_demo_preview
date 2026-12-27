// Page storage with a second copy in the launcher. The storage of a page belongs to its
// port, and the app window gets another port when its usual one is taken.
//
// A value is the text of a JSON object with `savedAt`, the time when it was saved.

import { askHost } from './host.ts';

declare global {
  /** Copies of the launcher, by storage key. Only in the app window. */
  var __kept: Readonly<Record<string, string>> | undefined;
}

/** A value without a time counts as the oldest. */
function savedAt(text: string): number {
  try {
    const time = (JSON.parse(text) as { savedAt?: unknown } | null)?.savedAt;
    return typeof time === 'number' ? time : 0;
  } catch { return -1; }
}

/** Newest text of a key, or null. */
export function readKept(key: string): string | null {
  let own: string | null = null;
  try { own = globalThis.localStorage?.getItem(key) ?? null; } catch { /* a blocked storage */ }
  const copy = globalThis.__kept?.[key] ?? null;
  if (own === null || copy === null) return own ?? copy;
  return savedAt(copy) > savedAt(own) ? copy : own;
}

/** Remember a text. A blocked storage only means that it lasts for one visit. */
export function writeKept(key: string, text: string): void {
  try { globalThis.localStorage?.setItem(key, text); } catch { /* not remembered */ }
  askHost(`keep:${key}:${text}`);
}
