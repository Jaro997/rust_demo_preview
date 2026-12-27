// Mouse and keys.

import { FLY_SPEEDS, MAX_CAMERA_SPEED, MIN_CAMERA_SPEED } from '../../scene/camera.ts';
import type { HintLevel } from '../settings.ts';
import { levels, own } from './make.ts';
import type { SettingRow } from './types.ts';

const ROWS: readonly Omit<SettingRow, 'tab'>[] = [
  {
    id: 'sensitivity', label: 'Mouse sensitivity', help: 'How fast the camera turns.', words: 'sens, dpi, input.sensitivity', quick: 4,
    control: { kind: 'slider', min: 10, max: 300, unit: ' %', scale: 'linear', step: 5 }, ...own('sensitivity'),
  },
  {
    id: 'invertLook', label: 'Invert up and down', help: 'Mouse up looks down.', words: 'invert y',
    control: { kind: 'switch' }, ...own('invertLook'),
  },
  {
    id: 'flySpeed', label: 'Fly speed', help: 'Speed at the start. The mouse wheel changes it while you fly.', words: 'camera speed',
    control: { kind: 'slider', min: MIN_CAMERA_SPEED, max: MAX_CAMERA_SPEED, unit: ' m/s', scale: 'steps', steps: FLY_SPEEDS }, ...own('flySpeed'),
  },
  {
    id: 'hintLevel', label: 'Key hints', help: 'The line with keys above the play bar. After a change, each line comes 5 times in all.', words: 'show key hints, help, tips', quick: 10,
    control: levels<HintLevel>(['change', 'always', 'off'], { change: ['After a change', 'Briefly'], always: 'Always', off: 'Off' }), ...own('hintLevel'),
  },
];

export const CONTROLS_ROWS: readonly SettingRow[] = ROWS.map(row => ({ ...row, tab: 'controls' }));

/** Values with a place of their own beside the clock and in the player list. */
export const OTHER_ROWS: readonly SettingRow[] = [
  {
    id: 'seconds', tab: null, group: 'Clock', label: 'Times in seconds', help: 'Times as seconds, as the demo commands of Rust count them.', words: 'show times in seconds, clock',
    control: { kind: 'switch' }, ...own('seconds'),
  },
  {
    id: 'oneList', tab: null, group: 'Player list', label: 'Players in one list', help: 'All other players in one list, without a group for each clan.', words: 'group by clan',
    control: { kind: 'switch' }, ...own('oneList'),
  },
];
