// What a row shows, whether it differs from its standard, and how it goes back.

import type { SettingsTab } from '../panels.ts';
import type { ViewerSettings } from '../settings.ts';
import { rowsOf, SETTING_ROWS, settingRow, TAB_NAMES } from './index.ts';
import { STANDARD } from './make.ts';
import type { PageFacts, RowValue, SettingRow } from './types.ts';

/** Text of a value as the page shows it. */
export function valueText({ control }: SettingRow, value: RowValue): string {
  if (control.kind === 'switch') return value === true ? 'On' : 'Off';
  if (control.kind === 'slider') return control.words?.[Number(value)] ?? `${value}${control.unit}`;
  return control.levels.find(([level]) => level === value)?.[1] ?? 'own mix';
}

/** A stored or typed value in the form of the row, or null when it does not fit. */
export function fitValue({ control }: SettingRow, value: unknown): RowValue | null {
  switch (control.kind) {
    case 'switch': return typeof value === 'boolean' ? value : null;
    case 'slider': return typeof value === 'number' && Number.isFinite(value) ? Math.min(control.max, Math.max(control.min, value)) : null;
    default: return control.levels.some(([level]) => level === value) ? value as string : null;
  }
}

/** The level before or after the present one, or null at the ends. */
export function nextLevel({ control }: SettingRow, value: RowValue, direction: 1 | -1): string | null {
  if (control.kind !== 'levels') return null;
  const at = control.levels.findIndex(([level]) => level === value);
  // An own mix is no level, so the first step goes to the nearest end.
  if (at < 0) return control.levels.at(direction > 0 ? 0 : -1)![0];
  return control.levels[at + direction]?.[0] ?? null;
}

/** The value is not the standard, or for a part of the quality not that of the preset. */
export function differs(row: SettingRow, settings: ViewerSettings): boolean {
  const base = row.base(settings);
  return base !== null && row.get(settings) !== base;
}

/** The value differs, or the row is switched off as a whole. */
export function isChanged(row: SettingRow, settings: ViewerSettings): boolean {
  return differs(row, settings) || (row.off?.get(settings) ?? false);
}

export function changedRows(settings: ViewerSettings, rows: readonly SettingRow[] = SETTING_ROWS): SettingRow[] {
  return rows.filter(row => isChanged(row, settings));
}

export function resetRow(settings: ViewerSettings, row: SettingRow): ViewerSettings {
  const on = row.off?.get(settings) ? row.off.set(settings, false) : settings;
  return differs(row, on) ? row.set(on, row.base(on)!) : on;
}

/** Value that the row goes back to, as text. */
export function backText(row: SettingRow, settings: ViewerSettings): string {
  return valueText(row, row.get(resetRow(settings, row)));
}

/** Why `Reset tab` has nothing to do. The parts of the quality go back to the chosen one. */
export function sameText(tab: SettingsTab, settings: ViewerSettings): string {
  const quality = settingRow('quality');
  return tab === 'graphics' ? `Everything is as in ${valueText(quality, settings.preset)}.` : 'Everything is at its standard.';
}

/** The help of a row. `reason` tells why it has no effect now, and stands in its place. */
interface RowHelp { readonly reason: string | null; readonly help: string; readonly facts: string }

/** `inQuick`: the row stands in Quick, so the help names its own tab as well. */
export function rowHelp(row: SettingRow, settings: ViewerSettings, page: PageFacts, inQuick: boolean): RowHelp {
  const standard = valueText(row, row.base(settings) ?? row.get(STANDARD));
  const facts = [`Standard: ${standard}.`, row.cost && `Cost: ${row.cost}.`, inQuick && row.tab && `Also in ${TAB_NAMES[row.tab]}.`];
  return { reason: row.needs?.(settings, page) ?? null, help: row.help, facts: facts.filter(Boolean).join(' ') };
}

export interface Section { readonly title: string | null; readonly rows: readonly SettingRow[] }

/** The rows of one tab under the titles of their groups. Quick has no groups. */
export function groupSections(tab: SettingsTab): Section[] {
  const rows = rowsOf(tab);
  if (tab === 'quick') return [{ title: null, rows }];
  const sections: { title: string | null; rows: SettingRow[] }[] = [];
  for (const row of rows) {
    if (sections.length === 0 || row.group) sections.push({ title: row.group ?? null, rows: [] });
    sections.at(-1)!.rows.push(row);
  }
  return sections;
}

/** Rows of all tabs under the names of their tabs, the tab of the first row first. */
export function tabSections(rows: readonly SettingRow[]): Section[] {
  const sections = new Map<string, SettingRow[]>();
  for (const row of rows) {
    const title = row.tab ? TAB_NAMES[row.tab] : row.group!;
    const section = sections.get(title);
    if (section) section.push(row); else sections.set(title, [row]);
  }
  return [...sections].map(([title, list]) => ({ title, rows: list }));
}
