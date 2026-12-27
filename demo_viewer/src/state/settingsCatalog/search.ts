// Finds settings by their names, their help, and words that people know from elsewhere.

import { SETTING_ROWS, TAB_NAMES } from './index.ts';
import type { SettingRow } from './types.ts';

/** Words that say nothing about a setting. */
const FILL_WORDS: ReadonlySet<string> = new Set(['a', 'and', 'in', 'of', 'the', 'to', 'up']);

const wordsOf = (text: string): string[] => text.toLowerCase().split(/[\s,;:()"/]+/).filter(word => word !== '');

interface Entry {
  readonly row: SettingRow;
  readonly label: string;
  /** Other names of the row, whole. */
  readonly names: readonly string[];
  readonly fields: readonly (readonly string[])[];
}

/** Fields from the best to the least place for a word. */
const ENTRIES: readonly Entry[] = SETTING_ROWS.map(row => {
  const levels = row.control.kind === 'levels' ? row.control.levels.map(([, name]) => name).join(' ') : '';
  return {
    row, label: row.label.toLowerCase(), names: (row.words ?? '').split(', '),
    fields: [row.label, row.words ?? '', levels, row.help, row.tab === null ? '' : TAB_NAMES[row.tab]].map(wordsOf),
  };
});

/** How well a word fits: the place of the field, and less for a word that only starts so. */
function wordScore(fields: Entry['fields'], word: string): number | null {
  for (const [place, field] of fields.entries()) {
    if (field.includes(word)) return place * 2;
    if (field.some(one => one.startsWith(word))) return place * 2 + 1;
  }
  return fields[0]!.some(one => one.includes(word)) ? fields.length * 2 : null;
}

/** Every word must fit. The best rows come first. */
export function searchSettings(query: string): SettingRow[] {
  const typed = query.trim().toLowerCase(), all = wordsOf(query);
  const useful = all.filter(word => !FILL_WORDS.has(word));
  const words = useful.length > 0 ? useful : all;
  if (words.length === 0) return [];
  const found: { row: SettingRow; score: number }[] = [];
  for (const { row, label, names, fields } of ENTRIES) {
    const scores = words.map(word => wordScore(fields, word));
    if (scores.includes(null)) continue;
    const start = label === typed ? -3 : names.includes(typed) ? -2 : label.startsWith(typed) ? -1 : 0;
    found.push({ row, score: start * 20 + Math.max(...scores as number[]) });
  }
  return found.sort((a, b) => a.score - b.score).map(({ row }) => row);
}
