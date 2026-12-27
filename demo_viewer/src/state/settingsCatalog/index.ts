// All rows of the settings in one table, in the order of the page.

import type { SettingsTab } from '../panels.ts';
import { CONTROLS_ROWS, OTHER_ROWS } from './controls.ts';
import { GRAPHICS_ROWS } from './graphics.ts';
import { SOUND_ROWS } from './sound.ts';
import type { SettingRow } from './types.ts';
import { VIEW_ROWS } from './view.ts';

export type { PageFacts, RowControl, RowValue, SettingRow, SliderControl } from './types.ts';

export const SETTING_ROWS: readonly SettingRow[] = [...VIEW_ROWS, ...GRAPHICS_ROWS, ...SOUND_ROWS, ...CONTROLS_ROWS, ...OTHER_ROWS];

const byId = new Map(SETTING_ROWS.map(row => [row.id, row]));

export function settingRow(id: string): SettingRow {
  const row = byId.get(id);
  if (!row) throw new Error(`No setting has the id ${id}`);
  return row;
}

const QUICK_ROWS = SETTING_ROWS.filter(row => row.quick !== undefined).sort((a, b) => a.quick! - b.quick!);

export const TAB_NAMES: Readonly<Record<SettingsTab, string>> = { quick: 'Quick', view: 'View', graphics: 'Graphics', sound: 'Sound', controls: 'Controls', demo: 'Demo' };

/** The rows of a tab. Quick shows rows of the other tabs. */
export function rowsOf(tab: SettingsTab): readonly SettingRow[] {
  return tab === 'quick' ? QUICK_ROWS : SETTING_ROWS.filter(row => row.tab === tab);
}
