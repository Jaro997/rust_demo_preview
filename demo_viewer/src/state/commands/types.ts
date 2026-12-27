import type { ReplayUI } from '../replayUi.ts';

/** Column of the F1 sheet. */
export type CommandGroup = 'camera' | 'time' | 'picture';

/** One thing that the viewer can do. Keys, hints, menus, titles, and the F1 search all
 * read it from here, so no key is written anywhere else. */
export interface Command {
  readonly id: string;
  /** Text in menus and in the F1 sheet. */
  readonly label: string;
  /** Physical keys (`KeyboardEvent.code`) that run it. */
  readonly codes: readonly string[];
  /** Text of the keys, when it is not simply that of the first code. */
  readonly keys?: string;
  /** More words that find it, separated by spaces. Also the console words of Rust. */
  readonly words?: string;
  readonly group: CommandGroup;
  /** A held key runs it again. */
  readonly repeats?: boolean;
  /** Only in the app window. */
  readonly app?: boolean;
  /** False while there is nothing to do, so its row is dim. Without it there always is. */
  readonly ready?: (ui: ReplayUI) => boolean;
  /** Only where the window has room for both columns of panels. */
  readonly wide?: boolean;
  /** Missing for keys that the camera reads by itself, such as W A S D. `held`: the key is
   * down since before, so a jump waits for the picture of the last one. */
  readonly run?: (ui: ReplayUI, held: boolean) => void;
}
