// All commands of the viewer in one table.

import { inAppWindow } from '../host.ts';
import { isWide } from '../layout.ts';
import type { ReplayUI } from '../replayUi.ts';
import { CAMERA_COMMANDS } from './camera.ts';
import { PICTURE_COMMANDS } from './picture.ts';
import { TIME_COMMANDS } from './time.ts';
import type { Command } from './types.ts';
import { WINDOW_COMMANDS } from './window.ts';

export type { Command, CommandGroup } from './types.ts';

export const COMMANDS: readonly Command[] = [...CAMERA_COMMANDS, ...TIME_COMMANDS, ...WINDOW_COMMANDS, ...PICTURE_COMMANDS];

const byId = new Map(COMMANDS.map(command => [command.id, command]));
const byCode = new Map(COMMANDS.flatMap(command => command.run ? command.codes.map(code => [code, command] as const) : []));

const here = (command: Command | undefined): Command | null => command && (!command.app || inAppWindow()) && (!command.wide || isWide()) ? command : null;

/** The command, or null when it does not exist here. */
export function commandById(id: string): Command | null { return here(byId.get(id)); }

export function commandFor(code: string): Command | null { return here(byCode.get(code)); }

export function runCommand(ui: ReplayUI, id: string): void { commandById(id)?.run?.(ui, false); }

const CODE_TEXT: Readonly<Record<string, string>> = {
  ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Comma: ',', Period: '.', Escape: 'Esc',
  ShiftLeft: 'Shift', ControlLeft: 'Ctrl',
};

/** Text of a key: `KeyF` is F. */
export function codeText(code: string): string { return CODE_TEXT[code] ?? code.replace(/^Key|^Digit/, ''); }

/** Keys of a command as text, or '' when it has none. */
export function keyText(id: string): string {
  const command = commandById(id);
  return command ? command.keys ?? (command.codes[0] ? codeText(command.codes[0]) : '') : '';
}
