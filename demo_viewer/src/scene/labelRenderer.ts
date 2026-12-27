import * as THREE from 'three';
import {
  LabelSlotPool, labelShown, MAX_SCENE_LABELS, visibleLabels,
  PLAYER_FULL_LABEL_DISTANCE, PLAYER_LABEL_DISTANCE,
} from './labels.ts';
import type { LabelIcon, LabelSettings } from './labels.ts';
import type { EntityVisual } from './entityVisual.ts';
import { labelHeight, type LabelRows } from './labelRows.ts';
import { labelGeometry, labelMaterial, LabelSheet, type Cell, type KeptPicture } from './labelSheet.ts';
import { buildContent, fillLabelInputs, LABEL_MARK, labelContentInputs, labelMode, labelSignature, PLAIN, sameLabelInputs } from './labelContent.ts';
import type { ContentMemory, LabelContent, LabelSign } from './labelContent.ts';
import { clanColorCss, itemImageUrl } from '../utils.ts';
import type { EntityState } from '../replay/types.ts';

const _labelPoint = new THREE.Vector3();
const _labelDepthView = new THREE.Vector3();

// Canvas uses a fixed ratio so text/icons do not stretch.
const LABEL_BASE_H = 48;
const LABEL_ICON_SIZE = 48;
const LABEL_ICON_GAP = 4;
const LABEL_ROW_H = LABEL_ICON_SIZE + LABEL_ICON_GAP;
const LABEL_DISTANT_SIZE = 10;     // distant clan square, 8 screen px inside its edge
const LABEL_DISTANT_EDGE = 1;
/** Edge of a square and rim of a colour bar while the player shoots. */
const LABEL_SHOT_EDGE = 3, LABEL_SHOT_RIM = 4;
/** A square of somebody who is dead, asleep, or offline. */
const LABEL_OUT_ALPHA = 0.5;
const LABEL_EDGE_COLOR = '#17191b'; // shows the square on snow and clouds

const LABEL_SCREEN_RATIO = 220 / 512;
const LABEL_LEFT = 8;      // left padding before swatch/name/icon rows
const LABEL_SWATCH = 14;   // clan swatch width
const LABEL_SWATCH_TOP = 10;
const LABEL_SWATCH_HEIGHT = 28;
const LABEL_TEXT_GAP = 6;  // gap between swatch and name text
const LABEL_RIGHT = 12;    // right padding behind name/icon rows
const LABEL_NAME_MIN_CHARS = 3;
/** The same fonts as in the page. */
const LABEL_TEXT_FONT = '28px Inter, ui-sans-serif, system-ui, "Segoe UI", sans-serif, "Segoe UI Emoji"';
/** Measured texts to remember. */
const MAX_NAME_WIDTHS = 2000;
const LABEL_TEXT_BASELINE_Y = 34;
const LABEL_TEXT_COLOR = '#ffffff';
/** Behind the name of a player who is down, in the colour that this state has everywhere. */
const LABEL_DOWNED = ' downed', LABEL_DOWNED_COLOR = '#d2ab6d';
const LABEL_BACKGROUND = '#17191bdd';
const LABEL_ICON_FONT = '24px monospace';
const LABEL_ICON_LETTER_COLOR = '#a09b91';
const LABEL_ICON_BACKING = '#090b0e';
const LABEL_ICON_PADDING = 4;
const LABEL_ICON_EMPTY_FILL = 'rgba(255, 255, 255, 0.04)';
const LABEL_ICON_HELD_FILL = 'rgba(239, 236, 227, 0.09)';
const LABEL_ICON_EMPTY_BORDER = 'rgba(255, 255, 255, 0.08)';
const LABEL_ICON_BORDER = '#5a5e66';
const LABEL_ICON_BORDER_HELD = '#efece3';

const LABEL_NAME_MIN_MEASURE = 'M'.repeat(LABEL_NAME_MIN_CHARS);
/** The frame of the player under the pointer, and the line under the name of the player of
 * the open card. The picture of a name is drawn at less than half its size, that of a
 * square is not. */
const LABEL_FRAME = 3, LABEL_LINE = 5, LABEL_DISTANT_LINE = 2;

// Fit name width or widest icon row.
function labelCanvasWidth(content: { swatch: boolean; rows: readonly (readonly LabelIcon[])[] }, nameTextWidth: number, minNameTextWidth: number): number {
  const textWidth = (content.swatch ? LABEL_LEFT + LABEL_SWATCH + LABEL_TEXT_GAP : LABEL_LEFT) + Math.max(nameTextWidth, minNameTextWidth) + LABEL_RIGHT;
  let iconWidth = 0;
  for (const row of content.rows) {
    const w = LABEL_LEFT + row.length * (LABEL_ICON_SIZE + LABEL_ICON_GAP) - LABEL_ICON_GAP + LABEL_RIGHT;
    if (w > iconWidth) iconWidth = w;
  }
  return Math.ceil(Math.max(textWidth, iconWidth));
}

function get2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  // The pixels go to the graphics card right after they are painted.
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('2d canvas context unavailable');
  return context;
}

// Camera-space depth in metres; 0 on/behind the near plane.
function labelDepth(camera: THREE.PerspectiveCamera, point: THREE.Vector3): number {
  _labelDepthView.copy(point).applyMatrix4(camera.matrixWorldInverse);
  return _labelDepthView.z < 0 ? -_labelDepthView.z : 0;
}

// World units per screen pixel at a depth.
function worldPerPixel(camera: THREE.PerspectiveCamera, depth: number, canvasHeight: number): number {
  return depth > 0 ? 2 * Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV() / 2)) * depth / Math.max(1, canvasHeight) : 0;
}

interface LabelSlot {
  /** Where its picture is. */
  cell: Cell | null;
  readonly position: THREE.Vector3;
  /** The place in the picture before. */
  readonly before: THREE.Vector3;
  /** Pixels on the screen. */
  width: number;
  height: number;
  signature: string;
  dirty: boolean;
  entity: string | null;
  /** It shows the name, not only the square of a distant player. */
  named: boolean;
}

/** The player of a label. */
export interface LabelHit { readonly entity: string; readonly named: boolean }
interface IconEntry { img: HTMLImageElement | ImageBitmap | null; settled: boolean }

/** A label to prepare the shader of the labels with. */
export const labelSample = (): THREE.Mesh => new THREE.Mesh(labelGeometry(1), labelMaterial(null));

/** The labels above players and objects: stable slots, painting in pixels of the screen, a
 * cache of icons, and picking. */
export class LabelRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly sheet: LabelSheet;
  /** All labels are painted here. */
  private readonly brush = get2d(document.createElement('canvas'));
  /** The labels in the picture, the nearest one first. */
  private readonly shown: LabelSlot[] = [];
  private readonly camera: THREE.PerspectiveCamera;
  private readonly entities: (annotations: boolean) => readonly LabelRows[];
  private readonly hidden: (row: EntityVisual) => boolean;
  private readonly sign: (row: EntityVisual) => LabelSign;
  private readonly snapshotRow: (entity: string) => EntityState | undefined;
  private readonly invalidate: () => void;
  private readonly labelSlots: LabelSlot[] = [];
  private readonly labelSlotPool = new LabelSlotPool<LabelSlot>(() => this.createLabelSlot(), slot => this.destroyLabelSlot(slot));
  private readonly activeLabels = new Set<string>();
  // Assembled content per entity, rebuilt only when its inputs change.
  private readonly contentCache = new Map<string, ContentMemory>();
  /** Pixels that a text takes. */
  private readonly nameWidths = new Map<string, number>();
  // Item-icon cache keyed by shortname (crossOrigin set before src for WebGL upload).
  private readonly iconCache = new Map<string, IconEntry>();
  private readonly iconWaiters = new Map<string, Set<LabelSlot>>();
  private settings: LabelSettings = {
    annotations: false, playerLabelsVisible: true,
    playerFullLabelDistance: PLAYER_FULL_LABEL_DISTANCE, playerLabelDistance: PLAYER_LABEL_DISTANCE,
    playerGearVisible: false, playerBeltVisible: false,
  };

  overflow = false;

  constructor(options: {
    /** Holds the labels. */
    scene: THREE.Object3D;
    renderer: THREE.WebGLRenderer;
    canvas: HTMLCanvasElement;
    camera: THREE.PerspectiveCamera;
    /** Label candidates: every entity with annotations, otherwise the players. */
    entities: (annotations: boolean) => readonly LabelRows[];
    hidden: (row: EntityVisual) => boolean;
    /** Read at once, so it can be the same object each time. */
    sign?: (row: EntityVisual) => LabelSign;
    snapshotRow: (entity: string) => EntityState | undefined;
    /** A label must repaint although neither the view nor the replay changed. */
    invalidate?: () => void;
  }) {
    this.canvas = options.canvas; this.camera = options.camera;
    this.entities = options.entities; this.hidden = options.hidden; this.sign = options.sign ?? (() => PLAIN); this.snapshotRow = options.snapshotRow;
    this.invalidate = options.invalidate ?? (() => {});
    this.sheet = new LabelSheet(options.renderer, MAX_SCENE_LABELS);
    options.scene.add(this.sheet.mesh);
    this.canvas.addEventListener('webglcontextrestored', this.repaint);
  }

  /** The graphics card has lost all pictures. */
  private readonly repaint = (): void => { for (const slot of this.labelSlots) slot.signature = ''; };

  set throughWalls(on: boolean) { this.sheet.throughWalls = on; }

  /** The name of the player is in the picture. */
  names(entity: string): boolean { return this.shown.some(slot => slot.named && slot.entity === entity); }

  /** The player whose label is at a point of the page, or at most `slack` pixels beside it.
   * `counts` can leave players out. */
  pick(clientX: number, clientY: number, slack: { readonly name: number; readonly square: number }, counts: (entity: string) => boolean): LabelHit | null {
    const bounds = this.canvas.getBoundingClientRect();
    let best: LabelHit | null = null;
    let bestMiss = Infinity;
    for (const { entity, named, position, width, height } of this.shown) {
      if (entity === null) continue;
      _labelPoint.copy(position).project(this.camera);
      if (_labelPoint.z >= 1) continue;
      const x = Math.abs(bounds.left + (_labelPoint.x + 1) / 2 * bounds.width - clientX), y = Math.abs(bounds.top + (1 - _labelPoint.y) / 2 * bounds.height - clientY);
      const miss = Math.hypot(Math.max(0, x - width / 2), Math.max(0, y - height / 2));
      if (miss > (named ? slack.name : slack.square) || miss >= bestMiss || !counts(entity)) continue;
      best = { entity, named };
      // The nearest one covers the others.
      if (miss === 0) return best;
      bestMiss = miss;
    }
    return best;
  }

  /** Content and repaint signature for one label. The cached input object is
   * updated in place and compared field by field, so a steady frame allocates
   * nothing per label. */
  private contentFor(row: EntityVisual, distance: number, annotations: boolean): ContentMemory {
    const state = row.category === 'player' ? this.snapshotRow(row.entity) : undefined;
    const sign = this.sign(row);
    let cached = this.contentCache.get(row.entity);
    if (!cached) {
      const inputs = labelContentInputs(row, distance, annotations, state, this.settings, sign);
      cached = { inputs, next: { ...inputs }, content: null, signature: '' };
      this.contentCache.set(row.entity, cached);
      this.rebuildContent(cached, row, state, annotations);
    } else {
      fillLabelInputs(cached.next, row, distance, annotations, state, this.settings, sign);
      if (!sameLabelInputs(cached.inputs, cached.next)) {
        cached.inputs = cached.next;
        cached.next = { ...cached.inputs };
        this.rebuildContent(cached, row, state, annotations);
      }
    }
    return cached;
  }

  private rebuildContent(memory: ContentMemory, row: EntityVisual, state: EntityState | undefined, annotations: boolean): void {
    memory.content = buildContent(row, memory.inputs.mode, annotations, state, this.settings, memory.inputs);
    memory.signature = memory.content ? labelSignature(memory.content) : '';
  }

  /** False when the sheet has no room for the picture. */
  private paintLabel(slot: LabelSlot, content: LabelContent): boolean {
    const { brush: context, sheet } = this, { canvas } = context;
    const { width: w, height: h } = this.labelDimensions(content);
    if (slot.cell?.width !== w || slot.cell.height !== h) {
      if (slot.cell) sheet.shelves.give(slot.cell);
      slot.cell = sheet.shelves.take(w, h) ?? null;
      if (!slot.cell) return false;
    }
    if (canvas.width < w) canvas.width = w;
    if (canvas.height < h) canvas.height = h;
    context.clearRect(0, 0, w, h);
    if (content.kind === 'distant') {
      const edge = content.shoots ? LABEL_SHOT_EDGE : LABEL_DISTANT_EDGE;
      context.globalAlpha = content.state === 'out' && !content.aimed ? LABEL_OUT_ALPHA : 1;
      context.fillStyle = content.aimed || content.shoots ? LABEL_MARK : LABEL_EDGE_COLOR;
      context.fillRect(0, 0, w, h);
      context.fillStyle = content.swatch ?? clanColorCss(null);
      context.fillRect(edge, edge, w - 2 * edge, h - 2 * edge);
      context.globalAlpha = 1;
    } else {
      context.fillStyle = LABEL_BACKGROUND;
      context.fillRect(0, 0, w, h);
      if (content.swatch) {
        if (content.shoots) {
          context.fillStyle = LABEL_MARK;
          context.fillRect(LABEL_LEFT - LABEL_SHOT_RIM, LABEL_SWATCH_TOP - LABEL_SHOT_RIM, LABEL_SWATCH + 2 * LABEL_SHOT_RIM, LABEL_SWATCH_HEIGHT + 2 * LABEL_SHOT_RIM);
        }
        context.fillStyle = content.swatch;
        context.fillRect(LABEL_LEFT, LABEL_SWATCH_TOP, LABEL_SWATCH, LABEL_SWATCH_HEIGHT);
      }
      context.fillStyle = LABEL_TEXT_COLOR;
      context.font = LABEL_TEXT_FONT;
      const left = content.swatch ? LABEL_LEFT + LABEL_SWATCH + LABEL_TEXT_GAP : LABEL_LEFT;
      context.fillText(content.text, left, LABEL_TEXT_BASELINE_Y);
      if (content.state === 'downed') {
        context.fillStyle = LABEL_DOWNED_COLOR;
        context.fillText(LABEL_DOWNED, left + this.measureNameWidth(content.text), LABEL_TEXT_BASELINE_Y);
      }
      let y = LABEL_BASE_H;
      for (const row of content.rows) {
        let x = LABEL_LEFT;
        for (const icon of row) {
          this.paintIcon(slot, x, y, icon);
          x += LABEL_ICON_SIZE + LABEL_ICON_GAP;
        }
        y += LABEL_ROW_H;
      }
    }
    if (content.selected) {
      const line = content.kind === 'distant' ? LABEL_DISTANT_LINE : LABEL_LINE;
      context.fillStyle = LABEL_MARK;
      context.fillRect(0, Math.min(h, LABEL_BASE_H) - line, w, line);
    }
    if (content.aimed && content.kind !== 'distant') {
      context.strokeStyle = LABEL_MARK;
      context.lineWidth = LABEL_FRAME;
      context.strokeRect(LABEL_FRAME / 2, LABEL_FRAME / 2, w - LABEL_FRAME, h - LABEL_FRAME);
    }
    sheet.paint(slot.cell, canvas);
    return true;
  }

  // Load and cache one item icon; late loads mark waiting slots dirty.
  private requestIcon(shortname: string, slot: LabelSlot): IconEntry['img'] {
    let entry = this.iconCache.get(shortname);
    if (!entry) {
      entry = { img: null, settled: false };
      this.iconCache.set(shortname, entry);
      this.waitIcon(shortname, slot);
      const img = new Image();
      img.crossOrigin = 'anonymous';
      const captured = entry;
      const ready = (picture: HTMLImageElement | ImageBitmap): void => { captured.img = picture; captured.settled = true; this.flushIconWaiters(shortname); };
      const size = LABEL_ICON_SIZE - LABEL_ICON_PADDING * 2;
      // To make it small once is cheaper than for each picture of a label.
      img.onload = () => { createImageBitmap(img, { resizeWidth: size, resizeHeight: size, resizeQuality: 'high' }).then(ready, () => ready(img)); };
      img.onerror = () => { captured.settled = true; this.flushIconWaiters(shortname); };
      img.src = itemImageUrl(shortname);
    } else if (!entry.settled) {
      this.waitIcon(shortname, slot);
    }
    return entry.img;
  }

  private waitIcon(shortname: string, slot: LabelSlot): void {
    let waiters = this.iconWaiters.get(shortname);
    if (!waiters) { waiters = new Set(); this.iconWaiters.set(shortname, waiters); }
    waiters.add(slot);
  }

  private flushIconWaiters(shortname: string): void {
    const waiters = this.iconWaiters.get(shortname);
    if (!waiters) return;
    this.iconWaiters.delete(shortname);
    for (const slot of waiters) slot.dirty = true;
    this.invalidate();
  }

  // Drop pending icon waiters for a recycled slot.
  private dropIconWaiters(slot: LabelSlot): void {
    for (const waiters of this.iconWaiters.values()) waiters.delete(slot);
  }

  // One square icon cell matching the inspector slot.
  private paintIcon(slot: LabelSlot, x: number, y: number, icon: LabelIcon): void {
    const { brush: context } = this;
    const empty = icon.shortname === null && icon.displayName === null;
    context.fillStyle = (!empty && icon.held) ? LABEL_ICON_HELD_FILL : LABEL_ICON_EMPTY_FILL;
    context.fillRect(x, y, LABEL_ICON_SIZE, LABEL_ICON_SIZE);
    if (!empty) {
      const letter = (icon.displayName ?? icon.shortname ?? '?').charAt(0).toUpperCase();
      context.fillStyle = LABEL_ICON_LETTER_COLOR;
      context.font = LABEL_ICON_FONT;
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText(letter, x + LABEL_ICON_SIZE / 2, y + LABEL_ICON_SIZE / 2);
      context.textAlign = 'left';
      context.textBaseline = 'alphabetic';
      if (icon.shortname) {
        const img = this.requestIcon(icon.shortname, slot);
        if (img) {
          // Opaque backing hides the placeholder letter.
          context.fillStyle = LABEL_ICON_BACKING;
          context.fillRect(x + LABEL_ICON_PADDING, y + LABEL_ICON_PADDING, LABEL_ICON_SIZE - LABEL_ICON_PADDING * 2, LABEL_ICON_SIZE - LABEL_ICON_PADDING * 2);
          context.drawImage(img, x + LABEL_ICON_PADDING, y + LABEL_ICON_PADDING, LABEL_ICON_SIZE - LABEL_ICON_PADDING * 2, LABEL_ICON_SIZE - LABEL_ICON_PADDING * 2);
        }
      }
    }
    context.strokeStyle = empty ? LABEL_ICON_EMPTY_BORDER : (icon.held ? LABEL_ICON_BORDER_HELD : LABEL_ICON_BORDER);
    context.lineWidth = 1;
    context.strokeRect(x + 0.5, y + 0.5, LABEL_ICON_SIZE - 1, LABEL_ICON_SIZE - 1);
  }

  private measureNameWidth(text: string): number {
    const { brush: context } = this;
    let width = this.nameWidths.get(text);
    if (width !== undefined) return width;
    context.font = LABEL_TEXT_FONT;
    if (this.nameWidths.size >= MAX_NAME_WIDTHS) this.nameWidths.clear();
    this.nameWidths.set(text, width = context.measureText(text).width);
    return width;
  }

  // Canvas pixel dimensions for a label.
  private labelDimensions(content: LabelContent): { width: number; height: number } {
    if (content.kind === 'distant') {
      const size = LABEL_DISTANT_SIZE + (content.shoots ? 2 * (LABEL_SHOT_EDGE - LABEL_DISTANT_EDGE) : 0);
      return { width: size, height: size };
    }
    const textWidth = this.measureNameWidth(content.text) + (content.state === 'downed' ? this.measureNameWidth(LABEL_DOWNED) : 0);
    const minWidth = this.measureNameWidth(LABEL_NAME_MIN_MEASURE);
    const width = labelCanvasWidth({ swatch: !!content.swatch, rows: content.rows }, textWidth, minWidth);
    return { width, height: content.kind === 'full' ? LABEL_BASE_H + content.rows.length * LABEL_ROW_H : LABEL_BASE_H };
  }

  private createLabelSlot(): LabelSlot {
    const slot: LabelSlot = { cell: null, position: new THREE.Vector3(), before: new THREE.Vector3(), width: 0, height: 0, signature: '', dirty: false, entity: null, named: false };
    this.labelSlots.push(slot);
    return slot;
  }

  // Release one slot that the pool dropped after a peak.
  private destroyLabelSlot(slot: LabelSlot): void {
    this.dropIconWaiters(slot);
    if (slot.cell) this.sheet.shelves.give(slot.cell);
    const index = this.labelSlots.indexOf(slot);
    if (index >= 0) this.labelSlots.splice(index, 1);
  }

  draw(settings: LabelSettings): void {
    this.choose(settings, this.camera);
    this.stand(this.camera, 1);
  }

  /** Put the chosen labels into the picture. A smaller `share` than one is a moment between
   * the picture before and this one. With `kept` they go on top of that picture. */
  stand(camera: THREE.PerspectiveCamera, share: number, kept: KeptPicture | null = null): void {
    const { shown, sheet } = this;
    sheet.over(kept);
    // The nearest one covers the others.
    shown.forEach(({ position, before, width, height, cell }, i) => {
      const place = share === 1 ? position : _labelPoint.lerpVectors(before, position, share), perPixel = worldPerPixel(camera, labelDepth(camera, place), this.canvas.clientHeight);
      sheet.show(shown.length - 1 - i, place, width * perPixel, height * perPixel, cell!);
    });
    sheet.finish(shown.length);
  }

  /** Repaint visible labels; unchanged signatures skip paint. */
  choose(settings: LabelSettings, camera: THREE.PerspectiveCamera): void {
    this.settings = settings;
    camera.updateMatrixWorld();
    const annotations = settings.annotations;
    // Gate before the cap: only labels that actually draw count toward overflow.
    const keep = (row: EntityVisual, distance: number): boolean => {
      if (!labelShown(row, annotations) || this.hidden(row)) return false;
      if (row.category === 'player') {
        if (!this.settings.playerLabelsVisible) return false;
        if (labelMode(row, distance, this.settings, this.sign(row).most) === 'none') return false;
      }
      return true;
    };
    const { labels, overflow } = visibleLabels(this.entities(annotations), camera, keep);
    this.overflow = overflow;
    this.activeLabels.clear();
    for (const { row } of labels) this.activeLabels.add(row.entity);
    this.labelSlotPool.beginFrame(this.activeLabels);
    for (const key of this.contentCache.keys()) if (!this.activeLabels.has(key)) this.contentCache.delete(key);

    if (!this.place(labels, annotations)) {
      // Everything moves into a new sheet, twice as large if possible.
      for (const slot of this.labelSlots) { slot.cell = null; slot.signature = ''; }
      this.sheet.restart();
      if (!this.place(labels, annotations)) this.overflow = true;
    }
  }

  /** Choose what shows, and paint what is new. False when the sheet has no room for some. */
  private place(labels: ReturnType<typeof visibleLabels>['labels'], annotations: boolean): boolean {
    const { shown } = this;
    let room = true;
    shown.length = 0;
    for (const { row, distance } of labels) {
      const firstSeen = !this.labelSlotPool.owns(row.entity);
      const slot = this.labelSlotPool.get(row.entity);
      // Fresh slots drop stale icon waiters and force a repaint for the new owner.
      if (firstSeen) {
        this.dropIconWaiters(slot);
        slot.signature = '';
      }
      const { content, signature } = this.contentFor(row, distance, annotations);
      const { position } = row;
      if (!content || !position) continue;
      slot.entity = row.category === 'player' ? row.entity : null;
      slot.named = content.kind === 'full';
      if (slot.signature !== signature || slot.dirty) {
        slot.dirty = false;
        if (!this.paintLabel(slot, content)) { slot.signature = ''; room = false; continue; }
        slot.signature = signature;
      }
      const { width, height } = slot.cell!, ratio = content.kind === 'distant' ? 1 : LABEL_SCREEN_RATIO;
      slot.width = width * ratio;
      slot.height = height * ratio;
      slot.before.copy(slot.position);
      slot.position.set(position[0], position[1] + labelHeight(row.category), position[2]);
      if (firstSeen) slot.before.copy(slot.position);
      shown.push(slot);
    }
    return room;
  }

  // Release every label, icon, and icon waiter.
  remove(): void {
    for (const { cell } of this.labelSlots) if (cell) this.sheet.shelves.give(cell);
    this.shown.length = 0;
    this.sheet.finish(0);
    this.iconCache.clear();
    this.iconWaiters.clear();
    this.contentCache.clear();
    this.labelSlots.length = 0;
    this.overflow = false;
    this.labelSlotPool.clear();
    this.activeLabels.clear();
  }

  dispose(): void {
    this.remove();
    this.canvas.removeEventListener('webglcontextrestored', this.repaint);
    this.sheet.mesh.removeFromParent();
    this.sheet.dispose();
  }
}
