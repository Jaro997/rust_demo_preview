import type * as React from 'react';
import { useEffect, useRef } from 'react';
import { ButtonFade } from '../state/buttonFade.ts';
import { commandById, keyText, runCommand } from '../state/commands/index.ts';
import { useLeaf } from '../state/leafStore.ts';
import { anyPanelOpen, closePanel, panels, type Panel } from '../state/panels.ts';
import { countShown, shownTimes } from '../state/shown.ts';
import { getSnapshot, useUiState } from '../state/store.ts';
import { useUi } from '../state/uiContext.ts';
import { useWide } from './wide.ts';

function PanelButton({ panel, label, title, over }: {
  panel: Panel;
  label: string;
  title: string;
  /** Panel that has the place of this one in a small window. */
  over?: Panel | null;
}): React.JSX.Element {
  const ui = useUi();
  const open = useLeaf(panels, s => s[panel]) && !over;
  const toggle = (): void => {
    if (over) closePanel(over);
    // Without the other panel it may stand there already.
    if (!over || !panels.get()[panel]) ui.hand({ type: 'panel', panel, by: 'click' });
  };
  return (
    <button type="button" className={open ? `btn to-${panel} on` : `btn to-${panel}`} title={title} aria-expanded={open} onClick={toggle}>
      {label}
    </button>
  );
}

/** Name of a button with its key, for the title. The buttons themselves stay small. */
const withKey = (label: string, id: string): string => `${label} (${keyText(id)})`;

/** Buttons at the top edge. Each opens and closes one panel. */
export function EdgeButtons(): React.JSX.Element {
  const ui = useUi();
  const demos = commandById('demos');
  const wide = useWide();
  const right = useLeaf(panels, s => s.events ? 'events' : s.settings ? 'settings' : null);
  return (
    <div className="corner-buttons fades">
      <PanelButton panel="players" label="Players" title={withKey('Players', 'players')} over={wide ? null : right} />
      {demos ? <button type="button" className="btn to-demos" title={demos.label} onClick={() => runCommand(ui, 'demos')}>Demos</button> : null}
      <span className="corner-gap" />
      <PanelButton panel="events" label="Events" title={withKey('Events', 'events')} />
      <PanelButton panel="settings" label="Settings" title={withKey('Settings', 'settings')} />
      <PanelButton panel="find" label={keyText('find')} title={commandById('find')?.label ?? ''} />
    </div>
  );
}

/** On a new PC the buttons stay until the camera has turned once. */
const TURNED = 'turned';

/** Lets everything with the class `fades` come and go with the mouse. It sets one class on
 * the overlay and draws nothing, so a movement of the mouse renders nothing. */
export function FadeButtons({ overlay }: { overlay: React.RefObject<HTMLDivElement | null> }): null {
  const ui = useUi();
  const hand = useUiState(s => s.hand);
  const recorded = useUiState(s => s.mode === 'eyes' && !s.looking);
  const menu = useUiState(s => s.menu !== null);
  const card = useUiState(s => s.selectedSteamId !== null);
  const panel = useLeaf(panels, s => s.players || s.events || s.settings || s.find);
  const fade = useRef<ButtonFade | null>(null);

  useEffect(() => {
    const root = overlay.current!;
    const mayGo = (): boolean => {
      const s = getSnapshot();
      return s.playing && s.menu === null && !anyPanelOpen() && shownTimes(TURNED) > 0 && !root.querySelector('.fades:hover');
    };
    const buttons = fade.current = new ButtonFade(on => { root.classList.toggle('quiet', !on); }, mayGo);
    const stop = new AbortController();
    window.addEventListener('pointermove', event => {
      if (getSnapshot().hand === 'cursor') buttons.move(Math.hypot(event.movementX, event.movementY));
    }, { signal: stop.signal });
    ui.showButtons = () => buttons.wake();
    buttons.wake();
    return () => {
      stop.abort();
      buttons.stop();
    };
  }, [ui, overlay]);

  useEffect(() => {
    if (hand !== 'cursor' && shownTimes(TURNED) === 0) countShown(TURNED);
    if (hand === 'look') fade.current?.hide();
  }, [hand]);
  // His recorded view stays without buttons until the mouse moves.
  useEffect(() => { if (hand === 'cursor' && !recorded) fade.current?.wake(); }, [hand, recorded]);
  useEffect(() => { if (getSnapshot().hand !== 'look') fade.current?.wake(); }, [menu, card, panel]);
  return null;
}
