// Camera and hand.

import { inAppWindow } from '../host.ts';
import type { ReplayUI } from '../replayUi.ts';
import type { Command } from './types.ts';

/** See the explosions of the last seconds from outside, and fly on from there. */
function toExplosions(ui: ReplayUI): void {
  const middle = ui.explosions();
  if (!middle) return;
  ui.jump({ pose: ui.overlook(middle) });
  ui.hand({ type: 'fly' });
}

export const CAMERA_COMMANDS: readonly Command[] = [
  { id: 'look', label: 'Look around', codes: [], keys: 'Click', words: 'mouse turn aim', group: 'camera' },
  { id: 'fly', label: 'Fly free', codes: ['KeyW', 'KeyA', 'KeyS', 'KeyD'], keys: 'W A S D', words: 'move walk', group: 'camera' },
  { id: 'up', label: 'Up', codes: ['ShiftLeft', 'ShiftRight'], words: 'rise higher', group: 'camera' },
  // In a browser Ctrl belongs to the browser.
  { id: 'down', label: 'Down', codes: ['ControlLeft', 'ControlRight', 'KeyC'], get keys() { return inAppWindow() ? 'Ctrl' : 'C'; }, words: 'sink lower', group: 'camera' },
  { id: 'wheel', label: 'Speed, distance', codes: [], keys: 'Wheel', words: 'fly zoom faster slower near far', group: 'camera' },
  { id: 'follow', label: 'Follow', codes: ['KeyF'], words: 'third person watch behind orbit', group: 'camera', run: ui => ui.hand({ type: 'view', view: 'follow', by: 'key' }) },
  { id: 'eyes', label: 'Player view', codes: ['KeyV'], words: 'first person eyes pov spectate', group: 'camera', run: ui => ui.hand({ type: 'view', view: 'eyes', by: 'key' }) },
  { id: 'free', label: 'Free camera', codes: [], words: 'debugcamera noclip fly', group: 'camera', run: ui => ui.hand({ type: 'view', view: 'free', by: 'click' }) },
  { id: 'previous-player', label: 'Previous player', codes: ['KeyQ'], words: 'mate team', group: 'camera', repeats: true, run: (ui, repeat) => ui.hand({ type: 'neighbour', step: -1, by: 'key', repeat }) },
  { id: 'next-player', label: 'Next player', codes: ['KeyE'], words: 'mate team', group: 'camera', repeats: true, run: (ui, repeat) => ui.hand({ type: 'neighbour', step: 1, by: 'key', repeat }) },
  { id: 'watch-player', label: 'Watch player', codes: [], keys: 'Double-click', words: 'follow', group: 'camera' },
  { id: 'explosions', label: 'Go to the explosions', codes: [], words: 'raid breach rocket c4 satchel', group: 'camera', ready: ui => ui.explosions() !== null, run: toExplosions },
  { id: 'player-menu', label: 'Menu', codes: [], keys: 'Right-click', words: 'context player picture', group: 'camera' },
  { id: 'escape', label: 'Mouse pointer, close', codes: ['Escape'], words: 'back cancel', group: 'camera' },
];
