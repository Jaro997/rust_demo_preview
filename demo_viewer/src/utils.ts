import type { InventoryContainer, InventoryItem, Vec3 } from './replay/types.ts';
import { MAX_COLLECTION } from './replay/limits.ts';
import { clanColor } from './clanColors.ts';
import { realClanId } from './clans.ts';

export { NO_CLAN_ID, realClanId } from './clans.ts';

/** True when every component is a finite number; null components are unknown. */
export function isKnownVec3(value: readonly (number | null)[] | null | undefined): value is Vec3 {
  return Array.isArray(value) && value.length === 3 && value.every(component => typeof component === 'number' && Number.isFinite(component));
}

/** M:SS without a milliseconds part (e.g. 501000 → "8:21"). */
export function timeLabel(ms: number): string {
  return `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
}

/** Time as "12:34", or as plain seconds when the page counts in seconds. `exact` adds the
 * milliseconds: "0:27.433". */
export function clockLabel(ms: number, seconds: boolean, exact = false): string {
  const rest = exact ? `.${String(Math.floor(ms) % 1000).padStart(3, '0')}` : '';
  return seconds ? `${Math.floor(ms / 1000)}${rest}s` : `${timeLabel(ms)}${rest}`;
}

/** Time of day in the game: "16:26". Two digits for the hour, so it does not look like a
 * time of the demo. */
export function dayLabel(dayMs: number): string {
  const minutes = Math.floor(dayMs / 60_000) % 1440;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Drawn pictures per second, and with made pictures between them also those on the screen. */
export function fpsText({ fps, shownFps }: { fps: number; shownFps: number }): string {
  const shown = Math.round(shownFps), drawn = Math.round(fps);
  return shown > drawn ? `${drawn} FPS (${shown} shown)` : `${drawn} FPS`;
}

/** Position as the game counts it, with one decimal. The renderer turns X around. */
export function positionTexts([x, y, z]: readonly [number, number, number]): [string, string, string] {
  const text = (value: number): string => value.toFixed(1).replace(/^-(0\.0)$/, '$1');
  return [text(-x), text(y), text(z)];
}

/** Read a typed position: three numbers with spaces, commas, or the letters
 * x, y, and z between them. Null when it is no position. */
export function parsePosition(text: string): [number, number, number] | null {
  const parts = text.split(/[\sxyz,;·:=()]+/i).filter(part => part !== '').map(Number);
  return parts.length === 3 && parts.every(Number.isFinite) ? [parts[0]!, parts[1]!, parts[2]!] : null;
}

/** Read a typed time: "12:34" or plain seconds, both also with milliseconds such as
 * "0:27.433". Null when it is no time. */
export function parseTime(text: string): number | null {
  const match = /^\s*(?:(\d{1,4}):)?(\d{1,5})(?:[.,](\d{1,3}))?\s*s?\s*$/.exec(text);
  if (!match) return null;
  return (Number(match[1] ?? 0) * 60 + Number(match[2])) * 1000 + Number((match[3] ?? '').padEnd(3, '0'));
}

export interface DownloadHost {
  download(name: string, data: Blob): void;
  revoke(): void;
}

export function createDownloadHost(): DownloadHost {
  let url: string | undefined;
  let timer = 0;
  const revoke = (): void => {
    if (url !== undefined) URL.revokeObjectURL(url);
    url = undefined;
  };
  const clearTimer = (): void => {
    if (timer !== 0) {
      window.clearTimeout(timer);
      timer = 0;
    }
  };
  return {
    download(name: string, data: Blob): void {
      clearTimer();
      revoke();
      const objectUrl = URL.createObjectURL(data);
      url = objectUrl;
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = name;
      anchor.click();
      timer = window.setTimeout(() => { clearTimer(); revoke(); }, 10_000);
    },
    revoke(): void { clearTimer(); revoke(); },
  };
}

export const NO_CLAN_COLOR = 0x9aa0a6;

/** Distance-control defaults and shared ceiling, in metres. */
export const DISTANCE_DEFAULTS: { full: number; label: number; decor: number; max: number } = { full: 100, label: 500, decor: 800, max: 2000 };

export function clanColorHex(clanId: string | null): number {
  const id = realClanId(clanId);
  return id === null ? NO_CLAN_COLOR : clanColor(id);
}

export function clanColorCss(clanId: string | null): string {
  return `#${clanColorHex(clanId).toString(16).padStart(6, '0')}`;
}

/** Dark panel behind the marks of the timeline, and the least contrast of a mark. */
const MARK_BACKGROUND = 0x0d0f12, MARK_CONTRAST = 3;

/** Relative luminance of a colour (WCAG). */
function luminance(color: number): number {
  const channel = (shift: number): number => {
    const value = (color >> shift & 255) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0);
}

/** Contrast of a mark with the panel behind it. */
export function markContrast(color: number): number { return (luminance(color) + 0.05) / (luminance(MARK_BACKGROUND) + 0.05); }

/** Clan colour of a thin mark. Dark colours get lighter and keep their hue. */
export function clanMarkColor(clanId: string | null): number {
  const color = clanColorHex(clanId);
  const lighter = (share: number): number => [16, 8, 0].reduce((sum, shift) => {
    const value = color >> shift & 255;
    return sum | Math.round(value + (255 - value) * share) << shift;
  }, 0);
  let share = 0;
  while (markContrast(lighter(share)) < MARK_CONTRAST) share += 0.05;
  return lighter(share);
}

/** Slot ordering for icon grids: recorded slot first, overflow fills gaps. */
export function orderedItems(box: InventoryContainer | null, size: number): (InventoryItem | null)[] {
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_COLLECTION) throw new RangeError('Invalid inventory slot count');
  const placed: (InventoryItem | null)[] = new Array<InventoryItem | null>(size).fill(null);
  const used = new Set<number>();
  const seen = new Set<InventoryItem>();
  for (const item of box?.items ?? []) {
    const slot = item.slot ?? -1;
    if (slot >= 0 && slot < size && !used.has(slot)) {
      placed[slot] = item;
      used.add(slot);
      seen.add(item);
    }
  }
  for (const item of box?.items ?? []) {
    if (seen.has(item)) continue;
    const index = placed.findIndex(entry => entry === null);
    if (index === -1) break;
    placed[index] = item;
    seen.add(item);
  }
  return placed;
}

/** Content key of one item. A JSON array keeps free-text names from colliding
 * with the separators a joined string would use. */
export function itemKey(item: InventoryItem): string {
  return JSON.stringify([item.uid, item.itemId, item.slot, item.amount, item.skinId, item.shortname, item.displayName]);
}

export function containerKey(box: InventoryContainer | null): string {
  if (!box) return 'absent';
  return JSON.stringify([box.uid, box.slots, box.items.map(itemKey)]);
}

const ITEM_IMAGE_BASE = 'https://cdn.carbonmod.gg/items/';

export function itemImageUrl(shortname: string): string {
  return `${ITEM_IMAGE_BASE}${encodeURIComponent(shortname)}.png`;
}

export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameValue(a[i], b[i])) return false;
    return true;
  }
  // A seek compares every row, so count the keys instead of listing them.
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  let extra = 0;
  for (const key in left) {
    const value = right[key];
    if (!sameValue(left[key], value) || (value === undefined && !Object.hasOwn(right, key))) return false;
    extra--;
  }
  for (const _ in right) extra++;
  return extra === 0;
}
