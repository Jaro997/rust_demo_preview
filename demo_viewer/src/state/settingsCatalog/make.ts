// Short ways to write the rows of the catalog.

import type { GraphicsSettings } from '../../graphics.ts';
import type { ViewToggles } from '../../viewTypes.ts';
import { defaultSettings, type ViewerSettings } from '../settings.ts';
import type { Levels, PageFacts, RowValue, SettingRow } from './types.ts';

export const STANDARD: ViewerSettings = defaultSettings();

/** Where the value of a row is stored, and what it goes back to. */
type Place = Pick<SettingRow, 'stores' | 'get' | 'set' | 'base'>;

/** The page adds how to choose the Rust folder. */
export const NEEDS_RUST = 'Needs Rust on this PC.';
export const needsRust = (_: ViewerSettings, { gameFiles }: PageFacts): string | null => gameFiles ? null : NEEDS_RUST;

/** One button for each level in this order. A name can bring a short one for its button. */
export function levels<T extends string>(order: readonly T[], names: Readonly<Record<T, string | readonly [name: string, short: string]>>): { kind: 'levels'; levels: Levels } {
  return { kind: 'levels', levels: order.map(level => {
    const name: string | readonly [string, string] = names[level];
    return typeof name === 'string' ? [level, name] : [level, ...name];
  }) };
}

/** A value of the settings that one row shows as it is. */
export function own(key: { [K in keyof ViewerSettings]: ViewerSettings[K] extends RowValue ? K : never }[keyof ViewerSettings]): Place {
  return {
    stores: [key],
    get: settings => settings[key],
    set: (settings, value) => ({ ...settings, [key]: value }),
    base: () => STANDARD[key],
  };
}

export function inView(key: keyof ViewToggles): Place {
  return {
    stores: [`view.${key}`],
    get: settings => settings.view[key],
    set: (settings, value) => ({ ...settings, view: { ...settings.view, [key]: value } }),
    base: () => STANDARD.view[key],
  };
}

export function inGraphics(key: keyof GraphicsSettings): Place {
  return {
    stores: [`graphics.${key}`],
    get: settings => settings.graphics[key],
    set: (settings, value) => ({ ...settings, graphics: { ...settings.graphics, [key]: value } }),
    base: () => STANDARD.graphics[key],
  };
}
