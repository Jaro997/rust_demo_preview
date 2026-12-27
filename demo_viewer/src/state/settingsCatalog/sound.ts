// How loud the demo is.

import { needsRust, own } from './make.ts';
import type { SettingRow, SliderControl } from './types.ts';

const PERCENT = { kind: 'slider', min: 0, max: 100, unit: ' %', scale: 'linear', step: 5 } as const satisfies SliderControl;

const ROWS: readonly Omit<SettingRow, 'tab'>[] = [
  {
    id: 'volume', label: 'Volume', help: 'All sounds. The speaker in the play bar and M mute too.', words: 'mute, loud, master, audio.master, play sounds', quick: 2,
    control: PERCENT, needs: needsRust, ...own('volume'), stores: ['volume', 'sound'],
    // Who raises the volume wants to hear something.
    set: (settings, value) => ({ ...settings, volume: Number(value), sound: settings.sound || Number(value) > settings.volume }),
    off: { get: ({ sound }) => !sound, set: (settings, off) => ({ ...settings, sound: !off }) },
  },
  {
    id: 'gameVolume', label: 'Game sounds', help: 'Shots, explosions, steps, doors.', words: 'sfx, audio.game',
    control: PERCENT, needs: needsRust, ...own('gameVolume'),
  },
  {
    id: 'voiceVolume', label: 'Voice chat', help: 'Players who talk near the recorder.', words: 'voip, mic, audio.voices', quick: 3,
    control: PERCENT, needs: needsRust, ...own('voiceVolume'),
  },
  {
    id: 'ambientVolume', label: 'Wind and nature', help: 'Part of the game sounds, so it also gets quieter with them.', words: 'ambience, waves, birds',
    control: PERCENT, needs: needsRust, ...own('ambientVolume'),
  },
];

export const SOUND_ROWS: readonly SettingRow[] = ROWS.map(row => ({ ...row, tab: 'sound' }));
