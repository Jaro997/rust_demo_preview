// Time, events, and exports.

import { markMoment } from '../marks.ts';
import { goToMoment } from '../moments.ts';
import type { Command } from './types.ts';

export const TIME_COMMANDS: readonly Command[] = [
  { id: 'play', label: 'Play, pause', codes: ['Space'], words: 'demo.pause stop', group: 'time', run: ui => ui.time.togglePlay() },
  { id: 'back-5', label: '5 s back', codes: ['ArrowLeft'], words: 'seconds rewind', group: 'time', repeats: true, run: (ui, held) => ui.time.skip(-5000, held) },
  { id: 'forward-5', label: '5 s forward', codes: ['ArrowRight'], words: 'seconds skip', group: 'time', repeats: true, run: (ui, held) => ui.time.skip(5000, held) },
  { id: 'back-10', label: '10 s back', codes: ['KeyJ'], words: 'seconds rewind', group: 'time', repeats: true, run: (ui, held) => ui.time.skip(-10_000, held) },
  { id: 'forward-10', label: '10 s forward', codes: ['KeyL'], words: 'seconds skip', group: 'time', repeats: true, run: (ui, held) => ui.time.skip(10_000, held) },
  { id: 'step-back', label: 'One frame back', codes: ['Comma'], words: 'single step picture', group: 'time', repeats: true, run: (ui, held) => ui.time.step(-1, held) },
  { id: 'step-forward', label: 'One frame forward', codes: ['Period'], words: 'single step picture', group: 'time', repeats: true, run: (ui, held) => ui.time.step(1, held) },
  { id: 'faster', label: 'Faster', codes: ['ArrowUp'], words: 'speed demo.timescale', group: 'time', run: ui => ui.time.faster() },
  { id: 'slower', label: 'Slower', codes: ['ArrowDown'], words: 'speed demo.timescale slow motion', group: 'time', run: ui => ui.time.slower() },
  { id: 'start', label: 'Start', codes: ['Home'], words: 'beginning', group: 'time', run: ui => ui.time.toStart() },
  { id: 'end', label: 'End', codes: ['End'], group: 'time', run: ui => ui.time.toEnd() },
  { id: 'slow-replay', label: 'Last 5 s slowly', codes: ['KeyR'], words: 'slow motion replay again', group: 'time', run: ui => ui.time.replaySlowly() },
  { id: 'next-moment', label: 'Next moment', codes: ['KeyN'], words: 'death explosion raid fight', group: 'time', run: ui => goToMoment(ui, 1) },
  { id: 'previous-moment', label: 'Previous moment', codes: ['KeyB'], words: 'death explosion raid fight', group: 'time', run: ui => goToMoment(ui, -1) },
  { id: 'jump-back', label: 'Undo a jump', codes: ['Backspace'], words: 'undo return', group: 'time', run: ui => ui.back() },
  { id: 'mark', label: 'Mark this moment', codes: ['Enter'], words: 'bookmark remember', group: 'time', run: markMoment },
  { id: 'export-chat', label: 'Export chat', codes: [], words: 'save download log messages', group: 'time', run: ui => ui.onExport() },
  { id: 'export-deaths', label: 'Export deaths and who left', codes: [], words: 'save download log kills activity', group: 'time', run: ui => ui.onActivityExport() },
];
