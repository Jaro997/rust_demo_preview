// Facts for technical readers, sorted into three parts: facts of this demo, notes
// about the file format that are the same for every demo, and real problems.

import type { CoverageGapKind, Manifest } from '../replay/types.ts';
import { timeLabel } from '../utils.ts';

/** Beginnings of the sentences that the converter writes for every demo. A sentence
 * that is not in this list counts as a problem, so a new one is never hidden. */
const FORMAT_NOTES: readonly string[] = [
  'Entity patches merge supplied component fields;',
  'PlayerTick observations are not bound to a player',
  'Removal modes are raw;',
  'Ownership property observations=',
  'Inventory container RPC observations=',
  'Unknown prefab observations=',
  'Vehicle and projectile components decode as full values',
  'Entity messages carry a reserved prefix word;',
  'Unsupported field names exceed ',
  'Coverage remains incomplete: required features are unverified',
  'Header checksum algorithm and map identity are unverified;',
];

/** Notes that explain the terrain of this demo. */
const TERRAIN_NOTES: readonly string[] = ['Approximate terrain:', 'The recording gives the exact place of these monuments'];

/** What the format leaves open. These entries span nearly the whole recording of every
 * demo, so they are no gaps in it. */
const FORMAT_GAPS: ReadonlySet<CoverageGapKind> = new Set<CoverageGapKind>([
  'healthSentinel', 'parentLocalSpace', 'metabolism', 'tickParent', 'positionWithParent', 'ownershipMissing', 'inventoryBinding', 'inventoryConflict',
]);

/** Codes of the scene that tell how it draws every demo. An object that it cannot draw,
 * a file that did not load, and every new code count as problems. */
const DRAWING_NOTES: readonly string[] = [
  'asset-fallback', 'asset-loading', 'asset-match', 'derived-io', 'door-hinge', 'io-reference', 'labels',
  'model-reference', 'placement-derived', 'placement-space', 'rotation-interpretation', 'rotation-unknown',
].map(code => `${code}: `);

export interface TechnicalDetails {
  facts: [name: string, value: string][];
  format: string[];
  problems: string[];
}

const startsWithOne = (text: string, beginnings: readonly string[]): boolean => beginnings.some(beginning => text.startsWith(beginning));

/** Reasons why the scene draws a wire box in place of an object. */
const BOX_REASONS: Readonly<Record<string, string>> = {
  'Unknown prefab metadata.': 'unknown object',
  'Prefab/grade/skin combination is unresolved.': 'no model for this skin or grade',
  'Model rotation is unknown.': 'its rotation is not in the demo',
};

/** Problem in plain words for the page. The copied text keeps the original. */
export function plainProblem(text: string): string {
  const [, signals] = /^(\d+) signal\(s\) dropped because/.exec(text) ?? [];
  if (signals) return `${signals} ${signals === '1' ? 'signal has no object in the demo and is' : 'signals have no object in the demo and are'} left out.`;
  const [, things, limit] = /^(\d+) decor placement\(s\) dropped at the limit of (\d+)/.exec(text) ?? [];
  if (things) return `${things} ${things === '1' ? 'map object is' : 'map objects are'} left out. The limit is ${limit}.`;
  const [, message = '', count = '1'] = /^proxy: (.*?)(?: \((\d+)\))?$/.exec(text) ?? [];
  const reason = BOX_REASONS[message];
  if (!reason) return text;
  return `${count} ${count === '1' ? 'object is' : 'objects are'} shown as a wire box: ${reason}.`;
}

/** Value of a fact that the demo has not told yet. */
const LOADING = 'Still loading';

/** `sceneWarnings` come from the page, for example a model that did not load.
 * They have the form `code: message`. While the demo is `reading`, its facts are not final. */
export function technicalDetails(manifest: Manifest, sceneWarnings: readonly string[], reading: boolean): TechnicalDetails {
  const { coverage, map, producer } = manifest;
  const span = (gap: { fromMs: number; toMs: number }): string => `${timeLabel(gap.fromMs)} to ${timeLabel(gap.toMs)}`;
  const between = (gap: { fromMs: number; toMs: number }): string => `between ${timeLabel(gap.fromMs)} and ${timeLabel(gap.toMs)}`;
  // The times of an entry are its first and its last case, not one long gap.
  const gaps = coverage.gaps.filter(gap => gap.kind === 'decodeFailure');
  const unsure = coverage.gaps.filter(gap => gap.kind !== 'decodeFailure' && !FORMAT_GAPS.has(gap.kind));
  const unknown = coverage.unknownPrefabIds.length;
  const packets = coverage.packets.reduce((sum, packet) => sum + packet.count, 0);
  const unread = coverage.packets.filter(packet => packet.status === 'unknown').length;
  const terrain = coverage.warnings.filter(text => startsWithOne(text, TERRAIN_NOTES));
  return {
    facts: [
      ['Map checksum', map.checksum?.replace(/^unverified:/, '') ?? 'Not in the demo'],
      ['Skipped records', reading ? LOADING : gaps.length === 0 ? 'None' : gaps.map(gap => between(gap)).join(', ')],
      ['Unknown objects', reading ? LOADING : unknown === 0 ? 'None' : `${unknown} (IDs are in Copy all)`],
      ['Made with', `Version ${producer.version}`],
      ...terrain.map((text): [string, string] => ['Terrain', text.replace(/^Approximate terrain: (.)/, (_, first: string) => first.toUpperCase())]),
    ],
    format: [
      ...(packets > 0 ? [`Packets: ${packets.toLocaleString('en-US')} of ${coverage.packets.length} types, ${unread} of them not read.`] : []),
      ...coverage.gaps.filter(gap => FORMAT_GAPS.has(gap.kind)).map(gap => `${gap.detail} (${span(gap)})`),
      ...coverage.warnings.filter(text => startsWithOne(text, FORMAT_NOTES)),
      ...sceneWarnings.filter(text => startsWithOne(text, DRAWING_NOTES)),
      // The long list comes last, so it hides nothing.
      ...(coverage.unsupportedFields.length > 0 ? [`Unread fields: ${coverage.unsupportedFields.join(', ')}`] : []),
    ],
    problems: [
      ...gaps.map(gap => `Some records ${between(gap)} could not be read: ${gap.detail}`),
      ...unsure.map(gap => `${gap.detail} (${span(gap)})`),
      ...(unknown > 0 ? [`${unknown} ${unknown === 1 ? 'kind of object in this demo is' : 'kinds of objects in this demo are'} unknown, without a name and a model.`] : []),
      ...coverage.warnings.filter(text => !startsWithOne(text, FORMAT_NOTES) && !startsWithOne(text, TERRAIN_NOTES)),
      ...sceneWarnings.filter(text => !startsWithOne(text, DRAWING_NOTES)),
    ],
  };
}

/** Everything as plain text, for a bug report. */
export function technicalText(manifest: Manifest, fileName: string, sceneWarnings: readonly string[], reading: boolean): string {
  const { facts, format, problems } = technicalDetails(manifest, sceneWarnings, reading);
  const { map, producer, coverage } = manifest;
  return [
    `File: ${fileName}`,
    `Length: ${timeLabel(manifest.durationMs)}`,
    `Map: ${map.name ?? 'unknown'}, size ${map.sizeMetres ?? 'unknown'}, seed ${map.seed ?? 'unknown'}`,
    ...facts.map(([name, value]) => `${name}: ${value}`),
    `Schema: ${producer.schemaRevision}`,
    `Prefab list: ${producer.prefabCatalogRevision ?? 'none'}`,
    `Item list: ${producer.itemCatalogRevision ?? 'none'}`,
    ...(coverage.unknownPrefabIds.length > 0 ? [`Unknown prefab IDs: ${coverage.unknownPrefabIds.join(', ')}`] : []),
    '', 'Problems:', ...problems, ...(reading ? ['Still loading the demo.'] : problems.length === 0 ? ['No problems found.'] : []),
    '', 'About the format:', ...format,
  ].join('\n');
}
