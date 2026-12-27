import type * as React from 'react';
import { useUiState, type OpenMenu } from '../state/store.ts';
import { askClanName, clanName } from '../state/clanNames.ts';
import { panels, type Panel } from '../state/panels.ts';
import { useUi } from '../state/uiContext.ts';
import { commandEntry, Menu } from './Menu.tsx';
import { PlayerMenu } from './PlayerMenu.tsx';

type MenuOf<Kind extends OpenMenu['kind']> = Extract<OpenMenu, { kind: Kind }>;

/** What one can do with the picture. */
function SceneMenu({ menu }: { menu: MenuOf<'scene'> }): React.JSX.Element {
  const ui = useUi();
  const hidden = useUiState(s => s.settings.infoHidden);
  const walls = useUiState(s => s.settings.view.overlayPlayers ? 'names and bodies' : s.settings.wallNames ? 'names' : 'off');
  const looks = useUiState(s => s.settings.view.lookLines);
  // The demo goes on behind the menu.
  useUiState(() => ui.explosions() !== null);
  /** The key also closes its panel. The entry only opens it. */
  const opens = (panel: Panel) => panels.get()[panel] ? { opens: true, run: () => undefined } : { opens: true };
  return (
    <Menu title="Picture" x={menu.x} y={menu.y} onClose={keep => ui.closeMenu(keep)} entries={[
      ...commandEntry(ui, 'info', { label: hidden ? 'Show player info' : 'Hide player info' }),
      ...commandEntry(ui, 'walls', { label: `Through walls: ${walls}`, stays: true }),
      ...commandEntry(ui, 'look-lines', { label: `View directions: ${looks ? 'on' : 'off'}`, stays: true }),
      ...commandEntry(ui, 'clean', { label: 'Clean picture' }),
      ...commandEntry(ui, 'save-picture', { group: true }),
      ...commandEntry(ui, 'slow-replay'),
      ...commandEntry(ui, 'mark'),
      ...commandEntry(ui, 'explosions'),
      ...commandEntry(ui, 'settings', { label: 'Settings', group: true, ...opens('settings') }),
      ...commandEntry(ui, 'find', { label: 'All keys and search', ...opens('find') }),
    ]} />
  );
}

/** A demo holds only the number of a clan, so the user can give it a name. */
function ClanMenu({ menu }: { menu: MenuOf<'clan'> }): React.JSX.Element {
  const ui = useUi();
  const { clanId } = menu;
  const name = useUiState(s => clanName(s, clanId));
  return (
    <Menu title={name} x={menu.x} y={menu.y} onClose={keep => ui.closeMenu(keep)}
      entries={[{ label: 'Name this clan…', opens: true, run: () => askClanName(clanId) }]} />
  );
}

/** The menu that a right click opened. */
export function PageMenu(): React.JSX.Element | null {
  const menu = useUiState(s => s.menu);
  if (!menu) return null;
  const key = `${menu.x}:${menu.y}`;
  switch (menu.kind) {
    case 'player': return <PlayerMenu key={`${key}:${menu.steamId}`} menu={menu} />;
    case 'scene': return <SceneMenu key={key} menu={menu} />;
    case 'clan': return <ClanMenu key={`${key}:${menu.clanId}`} menu={menu} />;
  }
}
