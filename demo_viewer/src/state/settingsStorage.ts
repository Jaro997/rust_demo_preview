// Loads and saves the settings. The file holds only what differs from the standards, so
// a better standard reaches everybody who has not chosen a value.

import { readKept, writeKept } from './keptStorage.ts';
import { fromOldSettings } from './oldSettings.ts';
import { defaultSettings, type ViewerSettings } from './settings.ts';
import { SETTING_ROWS, settingRow } from './settingsCatalog/index.ts';
import { differs, fitValue } from './settingsCatalog/rows.ts';
import type { RowValue } from './settingsCatalog/types.ts';

const KEY = 'rust-demo-preview.viewer.2';
/** Older versions of the app still read this one, so it stays as it is. */
const OLD_KEY = 'rust-demo-preview.viewer';

interface StoredSettings {
  readonly v: 2;
  readonly savedAt: number;
  readonly preset: string;
  /** Values that differ, by the ID of their row. */
  readonly set: Readonly<Record<string, RowValue>>;
  /** Rows that are switched off as a whole. */
  readonly off?: readonly string[];
}

export function storedText(settings: ViewerSettings, savedAt: number): string {
  const off = SETTING_ROWS.filter(row => row.off?.get(settings)).map(({ id }) => id);
  const stored: StoredSettings = {
    v: 2, savedAt, preset: settings.preset,
    set: Object.fromEntries(SETTING_ROWS.filter(row => differs(row, settings)).map(row => [row.id, row.get(settings)])),
    ...(off.length > 0 && { off }),
  };
  return JSON.stringify(stored);
}

/** Settings from the present format. Unknown rows and bad values are skipped. Null when
 * the text is something else. */
export function parseSettings(text: string | null): ViewerSettings | null {
  let stored: Partial<Record<keyof StoredSettings, unknown>> | null;
  try { stored = JSON.parse(text ?? 'null') as typeof stored; } catch { return null; }
  if (stored?.v !== 2) return null;
  const quality = settingRow('quality'), preset = fitValue(quality, stored.preset);
  let settings = defaultSettings();
  if (preset !== null) settings = quality.set(settings, preset);
  const values = (typeof stored.set === 'object' ? stored.set : null) as Record<string, unknown> | null;
  for (const row of SETTING_ROWS) {
    const value = fitValue(row, values?.[row.id]);
    if (value !== null && row.base(settings) !== null) settings = row.set(settings, value);
  }
  for (const row of SETTING_ROWS) {
    if (row.off && Array.isArray(stored.off) && stored.off.includes(row.id)) settings = row.off.set(settings, true);
  }
  return settings;
}

/** Settings from a file of the versions before, or the standards. */
export function parseOldSettings(text: string | null): ViewerSettings {
  try {
    const stored: unknown = JSON.parse(text ?? 'null');
    // The way through the present format checks every value.
    return (stored !== null && parseSettings(storedText(fromOldSettings(stored), 0))) || defaultSettings();
  } catch { return defaultSettings(); }
}

/** A blocked storage only means that the settings last for one visit. */
export function loadSettings(): ViewerSettings {
  try {
    return parseSettings(readKept(KEY)) ?? parseOldSettings(globalThis.localStorage?.getItem(OLD_KEY) ?? null);
  } catch { return defaultSettings(); }
}

export function saveSettings(settings: ViewerSettings): void {
  writeKept(KEY, storedText(settings, Date.now()));
}
