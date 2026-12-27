import type { SettingsTab } from '../panels.ts';
import type { ViewerSettings } from '../settings.ts';

/** Value that a row shows. */
export type RowValue = boolean | number | string;

/** The levels of a row, in their order on the page. `short` stands on a button that has no
 * room for the whole name. */
export type Levels = readonly (readonly [value: string, name: string, short?: string])[];

export interface SliderControl {
  readonly kind: 'slider';
  readonly min: number;
  readonly max: number;
  /** With the space that belongs before it: `°`, ` %`, ` m`. */
  readonly unit: string;
  /** `metres` gives small distances more room. `steps` stops only at the given values. */
  readonly scale: 'linear' | 'metres' | 'steps';
  /** Distance of two values of a linear slider. */
  readonly step?: number;
  readonly steps?: readonly number[];
  /** Values that a word stands for, such as `Off`. */
  readonly words?: Readonly<Record<number, string>>;
}

export type RowControl =
  | { readonly kind: 'switch' }
  | SliderControl
  /** One button for each level. `wide`: they stand below the label, over the whole width. */
  | { readonly kind: 'levels'; readonly levels: Levels; readonly wide?: true };

/** What the page knows and the settings do not. */
export interface PageFacts {
  /** The files of the installed game are there. */
  readonly gameFiles: boolean;
}

/** One row of the settings. Tabs, Quick, the searches, the list of changes, and the
 * storage read it. */
export interface SettingRow {
  /** Never changes, because stored settings use it. */
  readonly id: string;
  /** Null for a value that has its place beside the thing it changes. */
  readonly tab: Exclude<SettingsTab, 'quick' | 'demo'> | null;
  /** Small title above this row, the first of its group. */
  readonly group?: string;
  readonly label: string;
  /** At most 110 characters. */
  readonly help: string;
  /** More words that find the row, also those of the console of Rust. */
  readonly words?: string;
  /** Place in Quick, from 1. */
  readonly quick?: number;
  /** Dragging the slider clears the picture. */
  readonly preview?: boolean;
  /** Command with a key for this row. */
  readonly command?: string;
  readonly control: RowControl;
  /** Stored values that this row writes, such as `view.showPlayers`. */
  readonly stores: readonly string[];
  readonly get: (settings: ViewerSettings) => RowValue;
  /** Settings with the new value. It never changes the given object. */
  readonly set: (settings: ViewerSettings, value: RowValue) => ViewerSettings;
  /** Value that the row goes back to, or null for a choice such as Quality. */
  readonly base: (settings: ViewerSettings) => RowValue | null;
  /** A switch over the value: the mute button, or the level `Nothing`. The value stays
   * as it is meanwhile. */
  readonly off?: {
    readonly get: (settings: ViewerSettings) => boolean;
    readonly set: (settings: ViewerSettings, off: boolean) => ViewerSettings;
  };
  /** Dim text at the right of a label with wide buttons. */
  readonly state?: (settings: ViewerSettings) => string;
  /** Why the row has no effect now, or null. */
  readonly needs?: (settings: ViewerSettings, page: PageFacts) => string | null;
  /** Work of the graphics card and the CPU. */
  readonly cost?: string;
}
