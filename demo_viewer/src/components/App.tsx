import type * as React from 'react';
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { useUiState } from '../state/store.ts';
import { useLeaf } from '../state/leafStore.ts';
import { panels } from '../state/panels.ts';
import { compactCard } from '../state/layout.ts';
import { UiContext } from '../state/uiContext.ts';
import { inAppWindow } from '../state/host.ts';
import type { ReplayUI } from '../state/replayUi.ts';
import { Belt } from './Belt.tsx';
import { Crosshair, PointerAim } from './Crosshair.tsx';
import { EdgeButtons, FadeButtons } from './EdgeButtons.tsx';
import { EventsDrawer } from './EventsDrawer.tsx';
import { FindSheet } from './FindSheet.tsx';
import { Numbers } from './Numbers.tsx';
import { Playbar } from './Playbar.tsx';
import { PlayerCard } from './PlayerCard.tsx';
import { PlayerList } from './PlayerList.tsx';
import { PageMenu } from './SceneMenu.tsx';
import { SettingsPanel } from './SettingsPanel.tsx';
import { Slot } from './Slot.tsx';
import { InventoryTip } from './ui.tsx';
import { ViewBar } from './ViewBar.tsx';
import { Welcome } from './Welcome.tsx';
import { useTable, useWide } from './wide.ts';

function onResize(listener: () => void): () => void {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
}

/** The head of a panel and the strip beside it scroll the panel too. */
function scrollPanel(event: React.WheelEvent): void {
  const panel = (event.target as Element).closest('.panel');
  const area = [...panel?.children ?? []].find(child => child.scrollHeight > child.clientHeight && getComputedStyle(child).overflowY === 'auto');
  if (area && !area.contains(event.target as Node)) area.scrollBy(0, event.deltaY);
}

/** The panels stand in two columns, so nothing opens sideways. The F1 sheet hides them. */
function Columns(): React.JSX.Element {
  const wide = useWide();
  const table = useTable();
  const players = useLeaf(panels, s => s.players);
  const right = useLeaf(panels, s => s.events ? 'events' : s.settings ? 'settings' : null);
  const finding = useLeaf(panels, s => s.find);
  const compact = useSyncExternalStore(onResize, () => compactCard(right, window.innerHeight));
  const hidden = finding ? ' behind' : '';
  return (
    <>
      <div className={`left-column${table ? ' with-table' : ''}${hidden}`} onWheel={scrollPanel}>
        {players && (wide || right === null) ? <PlayerList /> : null}
        <Numbers />
      </div>
      <div className={`right-column${hidden}`} onWheel={scrollPanel}>
        {right === 'events' ? <EventsDrawer /> : right === 'settings' ? <SettingsPanel /> : null}
        <PlayerCard compact={compact} />
      </div>
    </>
  );
}

/** Everything over the scene. The parts read the stores by themselves, so nothing here
 * renders because the demo plays. */
function Overlay(): React.JSX.Element {
  const root = useRef<HTMLDivElement>(null);
  return (
    <div className="overlay" ref={root}>
      <Columns />
      <Belt />
      <ViewBar />
      <EdgeButtons />
      <Playbar />
      <FindSheet />
      <FadeButtons overlay={root} />
    </div>
  );
}

/** Name of the item under the mouse. */
function ItemTip(): React.JSX.Element {
  return <InventoryTip tip={useUiState(s => s.uiHidden ? null : s.tip)} />;
}

export function App({ ui }: { ui: ReplayUI }): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // A demo that starts at a raid still loads up to there.
  const loaded = useUiState(s => s.manifest !== null && s.phase !== 'loading');
  const pictured = useUiState(s => s.pictured);
  const uiHidden = useUiState(s => s.uiHidden);
  // A layout effect completes the facade before main.tsx reads it.
  useLayoutEffect(() => {
    if (canvasRef.current) ui.canvas = canvasRef.current;
    if (fileRef.current) ui.file = fileRef.current;
  }, [ui]);

  // The window of the launcher takes its title from the page.
  const fileName = useUiState(s => s.fileName);
  useEffect(() => { document.title = [fileName.replace(/\.\w+$/, ''), 'Rust Demo Preview'].filter(Boolean).join(' - '); }, [fileName]);

  // A browser tab with a loaded replay closes easily by mistake.
  useEffect(() => {
    if (!loaded || inAppWindow()) return;
    const onBeforeUnload = (event: BeforeUnloadEvent): void => { event.preventDefault(); };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [loaded]);

  // The keys belong to the scene as soon as its first picture is there.
  useEffect(() => { if (pictured) canvasRef.current?.focus(); }, [pictured]);

  return (
    <UiContext.Provider value={ui}>
      <canvas id="scene" role="application" aria-label="Replay" tabIndex={pictured ? 0 : -1} ref={canvasRef} />
      <input type="file" accept=".dem,.rustpack,.rustreplay" aria-label="Open a demo" hidden ref={fileRef} />
      {pictured ? <><Crosshair /><PointerAim /></> : <Welcome />}
      {pictured && !uiHidden ? <Overlay /> : null}
      <Slot />
      <PageMenu />
      <ItemTip />
    </UiContext.Provider>
  );
}
