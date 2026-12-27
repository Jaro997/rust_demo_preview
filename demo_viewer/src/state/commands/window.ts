// Panels, files, and the window.

import { pickReplayFile } from '../../replay/pickFile.ts';
import { positionTexts } from '../../utils.ts';
import { askHost, showDemoList, showLauncherSettings } from '../host.ts';
import { panels, type Panel } from '../panels.ts';
import type { ReplayUI } from '../replayUi.ts';
import { showAgain } from '../shown.ts';
import { getSnapshot } from '../store.ts';
import type { Command } from './types.ts';

const panel = (name: Panel) => (ui: ReplayUI): void => ui.hand({ type: 'panel', panel: name, by: 'key' });

function fullScreen(ui: ReplayUI): void {
  const entering = window.innerHeight < screen.height;
  askHost('fullscreen');
  if (entering && showAgain('fullscreen', 1)) ui.say('F11 leaves full screen.');
}

/** The table has the place of the player list, which may be open already. */
function table(ui: ReplayUI): void {
  panels.set({ table: true });
  if (!panels.get().players) panel('players')(ui);
}

/** Show the list of demos of the launcher. The demo waits here. */
function demos(ui: ReplayUI): void {
  if (getSnapshot().playing) ui.time.togglePlay();
  showDemoList();
}

export const WINDOW_COMMANDS: readonly Command[] = [
  { id: 'players', label: 'Mouse pointer, players', codes: ['Tab'], words: 'mouse cursor clan team panels', group: 'picture', run: ui => ui.hand({ type: 'panels' }) },
  { id: 'table', label: 'Table of all players', codes: [], words: 'list sort columns clan state deaths distance', group: 'picture', wide: true, run: table },
  { id: 'events', label: 'Events', codes: ['KeyT'], words: 'deaths chat log', group: 'picture', run: panel('events') },
  { id: 'settings', label: 'Settings', codes: ['KeyO'], words: 'options graphics', group: 'picture', run: panel('settings') },
  { id: 'find', label: 'All keys and search', codes: ['F1'], words: 'help console shortcuts', group: 'picture', run: panel('find') },
  { id: 'fullscreen', label: 'Full screen', codes: ['F11'], words: 'fullscreen window', group: 'picture', app: true, run: fullScreen },
  { id: 'demos', label: 'Back to the list of demos', codes: [], words: 'launcher library', group: 'picture', app: true, run: demos },
  { id: 'folders', label: 'Folders, maps, and models', codes: [], words: 'rust folder download launcher settings', group: 'picture', app: true, run: showLauncherSettings },
  {
    id: 'open-file', label: 'Open a file', codes: [], words: 'load dem rustpack rustreplay', group: 'picture',
    run: ui => { void pickReplayFile(() => ui.file.click()).then(file => { if (file) ui.onOpenFile(file); }); },
  },
  { id: 'copy-place', label: 'Copy position', codes: [], words: 'place coordinates printpos', group: 'picture', run: ui => ui.copy('Position', positionTexts(ui.live().position).join(' ')) },
];
