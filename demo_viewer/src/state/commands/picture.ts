// What the picture shows, and the sound.

import type { ReplayUI } from '../replayUi.ts';
import { getSnapshot, update } from '../store.ts';
import type { Command } from './types.ts';

/** The clean picture has its own switch, so the settings stay as they are. */
function toggleInfo(ui: ReplayUI): void {
  if (getSnapshot().uiHidden) update(s => { s.cleanInfo = !s.cleanInfo; });
  else ui.say(ui.toggleInfo() ? 'Player info shown' : 'Player info hidden. Press I to show it.');
}

function toggleLookLines(ui: ReplayUI): void {
  const on = ui.toggleLookLines(), hidden = getSnapshot().settings.infoHidden;
  ui.say(`View directions: ${on ? 'on' : 'off'}${on && hidden ? '. Press I to show player info.' : ''}`);
}

export const PICTURE_COMMANDS: readonly Command[] = [
  { id: 'info', label: 'Hide player info', codes: ['KeyI'], words: 'names squares lines items', group: 'picture', run: toggleInfo },
  { id: 'walls', label: 'Through walls', codes: ['KeyX'], words: 'esp xray names bodies', group: 'picture', run: ui => ui.say(`Through walls: ${ui.nextWalls().toLowerCase()}`) },
  { id: 'look-lines', label: 'View directions', codes: ['KeyU'], words: 'lines where players look aim xray', group: 'picture', run: toggleLookLines },
  { id: 'clean', label: 'Clean picture', codes: ['KeyH'], words: 'hide hud ui video', group: 'picture', run: ui => ui.hand({ type: 'cleanPicture' }) },
  { id: 'save-picture', label: 'Save a picture', codes: ['KeyP'], words: 'screenshot photo image png', group: 'picture', run: ui => ui.savePicture() },
  {
    id: 'reset-settings', label: 'Reset all settings', codes: [], words: 'default standard restore', group: 'picture',
    run: ui => { ui.resetSettings(); ui.say('All settings are at their standard. Undo is in Settings.'); },
  },
  { id: 'sound', label: 'Sound off or on', codes: ['KeyM'], words: 'mute audio', group: 'picture', run: ui => ui.say(ui.toggleSound() ? 'Sound on' : 'Sound off') },
];
