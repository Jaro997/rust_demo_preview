// The lines with keys above the play bar, and the first steps of a new user.

import { keyText } from './commands/index.ts';
import type { CameraMode } from './store.ts';

/** One key and what it does. */
export interface Hint { readonly keys: string; readonly text: string }

/** Situations that have a line. `gone`: the watched player is not there. `aim`: a player is
 * highlighted, under the pointer or under the crosshair. */
export type HintLine = 'eyes' | 'around' | 'follow' | 'free' | 'cursor' | 'pause' | 'gone' | 'aim-pointer' | 'aim-crosshair';

/** First steps, in their order. */
export const STEPS = ['look', 'fly', 'pointer'] as const;
export type Step = typeof STEPS[number];

/** The line for what the camera and the hand do now. */
export function cameraLine(mode: CameraMode, look: boolean, looking: boolean): HintLine {
  if (mode === 'eyes') return looking ? 'around' : 'eyes';
  return look ? mode : 'cursor';
}

/** Mouse actions are no commands, so their words stand here. */
const CLICK = 'Click', DOUBLE = 'Double-click', RIGHT = 'Right-click', WHEEL = 'Wheel';

const keysOf = (...ids: string[]): string => {
  const keys = ids.map(keyText);
  return keys.includes('') ? '' : keys.join(' ');
};

/** A longer name would push other keys out of the line. */
const LONG_NAME = 16;

/** Entries of a line. An entry whose command does not exist is left out. `name` is the
 * player that Player view would take. `watched`: the highlighted player is watched already. */
export function hintsOf(line: HintLine, name: string, eyes = false, watched = false): Hint[] {
  const fly: Hint = { keys: keysOf('fly'), text: 'fly' };
  const others: Hint = { keys: keysOf('previous-player', 'next-player'), text: 'other player' };
  const lines: Record<HintLine, Hint[]> = {
    eyes: [{ keys: CLICK, text: 'look around' }, fly, others, { keys: keysOf('players'), text: 'players' }],
    around: [{ keys: keysOf('eyes'), text: 'back to his view' }, fly, { keys: keysOf('follow'), text: 'see him from outside' }, { keys: keysOf('players'), text: 'pointer' }],
    follow: [{ keys: WHEEL, text: 'distance' }, others, { keys: keysOf('eyes'), text: 'his view' }, fly],
    free: [fly, { keys: keysOf('up', 'down'), text: 'up, down' }, { keys: WHEEL, text: 'speed' }, { keys: keysOf('players'), text: 'pointer' }],
    cursor: [{ keys: CLICK, text: 'look around' }, fly, { keys: name ? keysOf('eyes') : '', text: name.length <= LONG_NAME ? `${name}'s view` : 'his view' }, { keys: keysOf('find'), text: 'all keys' }],
    pause: [{ keys: keysOf('step-back', 'step-forward'), text: 'one frame' }, { keys: keysOf('slow-replay'), text: 'last 5 s slowly' }, { keys: keysOf('save-picture'), text: 'save a picture' }],
    gone: [others, fly],
    'aim-pointer': [{ keys: watched ? '' : DOUBLE, text: eyes ? 'his view' : 'follow' }, { keys: RIGHT, text: 'menu' }],
    'aim-crosshair': [{ keys: CLICK, text: 'gear' }, { keys: RIGHT, text: 'menu' }],
  };
  return lines[line].filter(hint => hint.keys !== '');
}

/** A sentence with keys in it. */
export type StepPart = string | { readonly keys: string };

export function stepText(step: Step): StepPart[] {
  switch (step) {
    case 'look': return ['Click to look around'];
    case 'fly': return [{ keys: keysOf('fly') }, ' to fly, ', { keys: keysOf('up') }, ' up, ', { keys: keysOf('down') }, ' down'];
    case 'pointer': return [{ keys: keysOf('players') }, ' brings the mouse pointer back and opens the player list'];
  }
}
