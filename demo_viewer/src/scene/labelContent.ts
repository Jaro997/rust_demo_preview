import { labelIconRow, labelText, playerLabelMode, truncatePlayerName } from './labels.ts';
import type { LabelIcon, LabelSettings, PlayerLabelMode } from './labels.ts';
import type { EntityVisual } from './entityVisual.ts';
import type { RenderCategory } from '../viewTypes.ts';
import { clanColorCss } from '../utils.ts';
import type { EntityState } from '../replay/types.ts';

/** Annotation labels longer than this (in code points) are cut with an ellipsis. */
const LABEL_ANNOTATION_MAX = 80;

/** Colour of everything that marks a label. */
export const LABEL_MARK = '#efece3';

/** What holds for the label of one player at this moment. */
export interface LabelSign {
  /** The most that it may show. */
  most: PlayerLabelMode;
  /** The player is under the pointer or under the crosshair. */
  aimed: boolean;
  /** The player fired a moment ago. */
  shoots: boolean;
  /** `out`: dead, asleep, or offline, so he takes no part in a fight. */
  state: 'downed' | 'out' | null;
}

/** A label without marks. */
export const PLAIN: LabelSign = { most: 'full', aimed: false, shoots: false, state: null };

export interface LabelContent {
  kind: 'annot' | 'full' | 'distant';
  text: string;
  swatch: string | null;
  rows: LabelIcon[][];
  selected: boolean;
  aimed: boolean;
  shoots: boolean;
  state: LabelSign['state'];
}

/** The inputs that decide a label's content, kept to detect a change cheaply. */
export interface LabelContentInputs {
  name: string;
  clanId: string | null;
  selected: boolean;
  aimed: boolean;
  shoots: boolean;
  state: LabelSign['state'];
  proxy: boolean;
  referenceProxy: boolean;
  rawModel: string | null;
  placement: EntityVisual['placement'];
  category: RenderCategory;
  row: EntityState | undefined;
  gear: boolean;
  belt: boolean;
  annotations: boolean;
  /** Distance band; a player label changes kind across a band boundary. */
  mode: PlayerLabelMode | null;
  full: number;
  label: number;
}

export interface ContentMemory {
  inputs: LabelContentInputs;
  next: LabelContentInputs;
  content: LabelContent | null;
  signature: string;
}

/** Cut a label to the annotation limit without splitting a surrogate pair. */
function cutAnnotation(text: string): string {
  const points = Array.from(text);
  return points.length > LABEL_ANNOTATION_MAX ? `${points.slice(0, LABEL_ANNOTATION_MAX - 1).join('')}…` : text;
}

/** True when a cached label may keep its content for the new inputs. */
export function sameLabelInputs(a: LabelContentInputs, b: LabelContentInputs): boolean {
  return a.name === b.name && a.clanId === b.clanId && a.selected === b.selected && a.aimed === b.aimed && a.shoots === b.shoots && a.state === b.state && a.proxy === b.proxy &&
    a.referenceProxy === b.referenceProxy && a.rawModel === b.rawModel && a.placement === b.placement &&
    a.category === b.category && a.row === b.row && a.gear === b.gear && a.belt === b.belt &&
    a.annotations === b.annotations && a.mode === b.mode && a.full === b.full && a.label === b.label;
}

/** Cache inputs for one label at a camera distance. */
export function labelContentInputs(row: EntityVisual, distance: number, annotations: boolean, state: EntityState | undefined, settings: LabelSettings, sign = PLAIN): LabelContentInputs {
  return fillLabelInputs({} as LabelContentInputs, row, distance, annotations, state, settings, sign);
}

/** Write the current label inputs into a reusable object. */
export function fillLabelInputs(inputs: LabelContentInputs, row: EntityVisual, distance: number, annotations: boolean, state: EntityState | undefined, settings: LabelSettings, sign: LabelSign): LabelContentInputs {
  inputs.name = row.name;
  inputs.clanId = row.clanId;
  inputs.selected = row.selected;
  inputs.aimed = sign.aimed;
  inputs.shoots = sign.shoots;
  inputs.state = sign.state;
  inputs.proxy = row.proxy;
  inputs.referenceProxy = row.referenceProxy;
  inputs.rawModel = row.rawModel;
  inputs.placement = row.placement;
  inputs.category = row.category;
  inputs.row = state;
  inputs.gear = settings.playerGearVisible;
  inputs.belt = settings.playerBeltVisible;
  inputs.annotations = annotations;
  inputs.mode = labelMode(row, distance, settings, sign.most);
  inputs.full = settings.playerFullLabelDistance;
  inputs.label = settings.playerLabelDistance;
  return inputs;
}

/** Distance band of a row, or null when the row is not a player. */
export function labelMode(row: EntityVisual, distance: number, settings: LabelSettings, most: PlayerLabelMode): PlayerLabelMode | null {
  if (row.category !== 'player') return null;
  const mode = playerLabelMode(distance, settings.playerFullLabelDistance, settings.playerLabelDistance);
  return most === 'none' || (most === 'distant' && mode === 'full') ? most : mode;
}

/** Assemble one label's drawable content. */
export function buildContent(row: EntityVisual, mode: PlayerLabelMode | null, annotations: boolean, state: EntityState | undefined, settings: LabelSettings, { aimed, shoots, state: condition }: Omit<LabelSign, 'most'> = PLAIN): LabelContent | null {
  if (row.category !== 'player') {
    return { kind: 'annot', text: cutAnnotation(labelText(row, annotations)), swatch: null, rows: [], selected: row.selected, aimed: false, shoots: false, state: null };
  }
  if (mode === 'none') return null;
  const swatch = clanColorCss(row.clanId), marks = { selected: row.selected, aimed, shoots, state: condition };
  if (mode === 'distant') return { kind: 'distant', text: '', swatch, rows: [], ...marks };
  const inventory = state?.components.inventory;
  const heldUid = state?.components.heldItem?.itemUid ?? state?.components.heldEntity?.itemUid ?? null;
  const rows: LabelIcon[][] = [];
  // Gear above belt; belt keeps all 6 squares.
  if (settings.playerGearVisible) {
    const gear = labelIconRow(inventory?.wear ?? null, 8, null);
    if (gear.length) rows.push(gear);
  }
  if (settings.playerBeltVisible) {
    rows.push(labelIconRow(inventory?.belt ?? null, 6, heldUid, true));
  }
  return { kind: 'full', text: truncatePlayerName(row.name), swatch, rows, ...marks };
}

/** Label content for a row at a camera distance. The same distance band keys the
 * renderer's content cache. */
export function labelContentAt(row: EntityVisual, distance: number, annotations: boolean, state: EntityState | undefined, settings: LabelSettings, sign = PLAIN): LabelContent | null {
  return buildContent(row, labelMode(row, distance, settings, sign.most), annotations, state, settings, sign);
}

/** Repaint key covering the drawn content. */
export function labelSignature(content: LabelContent): string {
  let key = `${content.kind}|${content.selected ? 1 : 0}${content.aimed ? 1 : 0}${content.shoots ? 1 : 0}${content.state ?? ''}|${content.text}|${content.swatch ?? ''}`;
  for (const row of content.rows) {
    key += '|';
    for (const icon of row) key += `${icon.shortname ?? ''}:${icon.displayName ?? ''}:${icon.held ? 1 : 0},`;
  }
  return key;
}
