import * as React from 'react';
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { keyText } from '../state/commands/index.ts';
import { useLeaf } from '../state/leafStore.ts';
import { closePanel, panels, type SettingsTab } from '../state/panels.ts';
import type { ViewerSettings } from '../state/settings.ts';
import { rowsOf, SETTING_ROWS, TAB_NAMES, type SettingRow } from '../state/settingsCatalog/index.ts';
import { NEEDS_RUST } from '../state/settingsCatalog/make.ts';
import { changedRows, groupSections, isChanged, rowHelp, sameText, tabSections, type Section } from '../state/settingsCatalog/rows.ts';
import { searchSettings } from '../state/settingsCatalog/search.ts';
import { undo } from '../state/settingsCatalog/undo.ts';
import { forgetShown } from '../state/shown.ts';
import { useUiState } from '../state/store.ts';
import { useUi } from '../state/uiContext.ts';
import { fpsText } from '../utils.ts';
import { DemoTab } from './DemoTab.tsx';
import { NeedsRust } from './NeedsRust.tsx';
import { PanelHead } from './PanelHead.tsx';
import { SettingLine } from './SettingLine.tsx';

/** What the rows show: one tab, the hits of the search, or what differs. */
type View = SettingsTab | 'search' | 'changed';

/** The mouse must rest this long on a row until the help follows (ms). So one can reach a
 * link in the help over other rows. */
const REST_MS = 70;
const FPS_MS = 250;

/** Tabs with more rows than the usual height has room for. They take what the screen gives. */
const LONG_TABS: ReadonlySet<View> = new Set<View>(['view', 'graphics']);

const NO_FILTER = { settingsQuery: '', settingsChanged: false } as const;

// ---------------------- keyboard ----------------------

/** Move the focus from row to row. Above the first row is the search field. */
function walkRows(panel: HTMLElement, from: EventTarget, direction: 1 | -1): void {
  const controls = [...panel.querySelectorAll<HTMLElement>('[data-control]')];
  const at = controls.findIndex(control => control === from);
  const next = at < 0 ? controls[0] : at + direction < 0 ? panel.querySelector<HTMLElement>('.settings-search input') : controls[at + direction];
  next?.focus();
}

function onPanelKey(event: React.KeyboardEvent<HTMLElement>): void {
  const target = event.target as HTMLElement;
  const field = target.closest('.settings-search') !== null;
  // A slider that was only dragged leaves these keys to the demo.
  if (!field && !target.matches('[data-control]:focus-visible')) return;
  if (event.key === 'ArrowDown' || (event.key === 'ArrowUp' && !field) || (event.key === 'Enter' && field)) {
    event.preventDefault();
    event.stopPropagation();
    walkRows(event.currentTarget, target, event.key === 'ArrowUp' ? -1 : 1);
  } else if (event.key === 'Escape') {
    if (!field) {
      event.stopPropagation();
      event.currentTarget.querySelector<HTMLElement>('.settings-search input')?.focus();
    } else if (panels.get().settingsQuery !== '') {
      event.stopPropagation();
      panels.set({ settingsQuery: '' });
    }
  }
}

// ---------------------- the parts of the panel ----------------------

function Search(): React.JSX.Element {
  const query = useLeaf(panels, s => s.settingsQuery);
  return (
    <div className="settings-search">
      <input type="text" placeholder="Search settings" aria-label="Search settings" value={query} spellCheck={false}
        onChange={event => panels.set({ settingsQuery: event.currentTarget.value, settingsChanged: false })} />
      {query === '' ? null : <button type="button" className="icon-btn" title="Clear" aria-label="Clear the search" onClick={() => panels.set(NO_FILTER)}>✕</button>}
    </div>
  );
}

function Tabs({ view }: { view: View }): React.JSX.Element {
  return (
    <div className="settings-tabs" role="tablist" aria-label="Settings">
      {(Object.keys(TAB_NAMES) as SettingsTab[]).map(tab =>
        <button type="button" role="tab" key={tab} aria-selected={tab === view} onClick={() => panels.set({ settingsTab: tab, ...NO_FILTER })}>{TAB_NAMES[tab]}</button>)}
    </div>
  );
}

/** Speed and real size of the picture, to see what a change costs. */
function PictureNumbers(): React.JSX.Element {
  const ui = useUi();
  const playing = useUiState(s => s.playing);
  const line = useRef<HTMLParagraphElement>(null);
  // Before the first paint: a line without text would shift the place where the tab was left.
  useLayoutEffect(() => {
    const show = (): void => {
      const live = ui.live(), { picture } = live;
      line.current!.textContent = playing ? `${fpsText(live)}   ${picture.width} x ${picture.height}` : 'Paused. Play to measure.';
    };
    show();
    const timer = setInterval(show, FPS_MS);
    return () => clearInterval(timer);
  }, [ui, playing]);
  return <p className="settings-note is-number" ref={line} />;
}

/** Why there is no sound now, below the rows, so nothing moves when it comes or goes. */
function SoundState(): React.JSX.Element | null {
  const gameFiles = useUiState(s => s.gameFiles);
  const muted = useUiState(s => !s.settings.sound || s.settings.volume === 0);
  const speed = useUiState(s => s.speed);
  const converted = useUiState(s => /\.(rustpack|rustreplay)$/i.test(s.fileName));
  const text = !gameFiles ? <NeedsRust /> : muted ? 'Muted' : speed > 4 ? 'Silent above 4x.' : converted ? 'This converted file has no voice chat.'
    : speed < 0.5 || speed > 2 ? 'Voice chat plays from 0.5x to 2x.' : null;
  return text && <p className="settings-note">{text}</p>;
}

function ControlLinks(): React.JSX.Element {
  const ui = useUi();
  const key = keyText('find');
  const off = useUiState(s => s.settings.hintLevel === 'off');
  const again = (): void => {
    forgetShown();
    ui.say(off ? 'Turn on Key hints first.' : 'The first steps show again.');
  };
  return (
    <div className="settings-links">
      {key ? <button type="button" className="link" onClick={() => ui.hand({ type: 'panel', panel: 'find', by: 'click' })}>All keys<kbd>{key}</kbd></button> : null}
      <button type="button" className="link" onClick={again}>Show the first steps again</button>
    </div>
  );
}

function Rows({ sections, activeId, faded, numbers }: { sections: readonly Section[]; activeId: string | null; faded?: (row: SettingRow) => boolean; numbers: boolean }): React.JSX.Element {
  return (
    <>
      {sections.map(({ title, rows }) => (
        <Fragment key={title ?? ''}>
          {title === null ? null : <h3>{title}</h3>}
          {rows.map(row => (
            <Fragment key={row.id}>
              <SettingLine row={row} active={row.id === activeId} faded={faded?.(row)} />
              {numbers && row.id === 'quality' ? <PictureNumbers /> : null}
            </Fragment>
          ))}
        </Fragment>
      ))}
    </>
  );
}

/** Everything that differs. A row that went back stays until the list closes, so nothing
 * moves under the mouse. */
function useListed(open: boolean, settings: ViewerSettings): readonly SettingRow[] {
  const [listed, setListed] = useState<ReadonlySet<string>>(new Set());
  if (!open) {
    if (listed.size > 0) setListed(new Set());
    return [];
  }
  const changed = changedRows(settings).map(row => row.id);
  if (changed.some(id => !listed.has(id))) setListed(new Set([...listed, ...changed]));
  return SETTING_ROWS.filter(row => listed.has(row.id));
}

function ResetAll(): React.JSX.Element {
  const ui = useUi();
  return <button type="button" className="btn settings-reset-all" onClick={() => ui.resetSettings()}>Reset all, Quality to High</button>;
}

function Help({ row, inQuick }: { row: SettingRow | null; inQuick: boolean }): React.JSX.Element {
  const settings = useUiState(s => s.settings);
  const gameFiles = useUiState(s => s.gameFiles);
  if (!row) return <div className="settings-help" />;
  const { reason, help, facts } = rowHelp(row, settings, { gameFiles }, inQuick);
  return (
    <div className="settings-help" aria-live="polite">
      <p>{reason === NEEDS_RUST ? <NeedsRust /> : reason ?? help}</p>
      <p className="settings-facts">{facts}</p>
    </div>
  );
}

function Footer({ view }: { view: View }): React.JSX.Element {
  const ui = useUi();
  const settings = useUiState(s => s.settings);
  const last = useLeaf(undo, s => s.steps.at(-1)?.what ?? null);
  const changed = changedRows(settings).length;
  // Quality and Player info have no standard of their own, so Quick could not tell whether it differs.
  const tab = view === 'search' || view === 'changed' || view === 'demo' || view === 'quick' ? null : view;
  const same = tab !== null && changedRows(settings, rowsOf(tab)).length === 0;
  return (
    <footer className="settings-footer">
      <button type="button" aria-pressed={view === 'changed'} disabled={changed === 0 && view !== 'changed'}
        onClick={() => panels.set({ settingsQuery: '', settingsChanged: view !== 'changed' })}>{`Changed ${changed}`}</button>
      <button type="button" disabled={last === null} title={last === null ? undefined : `Undo: ${last}`} onClick={() => ui.undo()}>Undo</button>
      {tab === null ? null : (
        <button type="button" disabled={same} title={same ? sameText(tab, settings) : undefined} onClick={() => ui.resetRows(rowsOf(tab), `Reset ${TAB_NAMES[tab]}`)}>Reset tab</button>
      )}
    </footer>
  );
}

/** The part that scrolls. Each tab comes back at the place where one left it. */
function ScrollPart({ view, children }: { view: View; children: React.ReactNode }): React.JSX.Element {
  const part = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = part.current!, key = `settings:${view}`;
    if (view === 'search' || view === 'changed') return;
    element.scrollTop = panels.get().scroll[key] ?? 0;
    return () => panels.set({ scroll: { ...panels.get().scroll, [key]: element.scrollTop } });
  }, [view]);
  return <div className="drawer-scroll" ref={part}>{children}</div>;
}

/** Row under the mouse or with the focus, which the help belongs to. */
function useActiveRow(): { id: string | null; follow: Pick<React.DOMAttributes<HTMLElement>, 'onPointerOver' | 'onPointerLeave' | 'onFocus'> } {
  const [id, setId] = useState<string | null>(null);
  const rest = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(rest.current), []);
  const rowOf = (target: EventTarget): string | null => (target as HTMLElement).closest<HTMLElement>('[data-setting]')?.dataset.setting ?? null;
  return {
    id,
    follow: {
      onPointerOver(event) {
        clearTimeout(rest.current);
        const next = rowOf(event.target);
        // A drag leaves its row easily, and the help must stay with it.
        if (next !== null && event.buttons === 0) rest.current = setTimeout(() => setId(next), REST_MS);
      },
      onPointerLeave() { clearTimeout(rest.current); },
      onFocus(event) {
        const next = rowOf(event.target);
        if (next !== null) setId(next);
      },
    },
  };
}

/** Settings: a search, six tabs, and one kind of row. Only the rows scroll. */
export function SettingsPanel(): React.JSX.Element {
  const settings = useUiState(s => s.settings);
  const tab = useLeaf(panels, s => s.settingsTab);
  const query = useLeaf(panels, s => s.settingsQuery.trim());
  const view: View = useLeaf(panels, s => s.settingsChanged) ? 'changed' : query !== '' ? 'search' : tab;
  const { id, follow } = useActiveRow();
  const listed = useListed(view === 'changed', settings);
  const sections = view === 'changed' ? tabSections(listed) : view === 'search' ? tabSections(searchSettings(query)) : groupSections(view);
  const rows = sections.flatMap(section => section.rows);
  // Before one points at a row, the help shows what it is for with the first one.
  const active = rows.find(row => row.id === id) ?? rows[0] ?? null;

  // Esc closes the panel and ends the filter. A click in the picture keeps it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setTimeout(() => { if (!panels.get().settings) panels.set(NO_FILTER); }, 0);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <section className={LONG_TABS.has(view) ? 'panel settings-panel is-long' : 'panel settings-panel'} aria-label="Settings" onKeyDown={onPanelKey}>
      <PanelHead title="Settings" name="the settings" onClose={() => { panels.set(NO_FILTER); closePanel('settings'); }} />
      <Search />
      <Tabs view={view} />
      <div className="settings-rows" {...follow}>
        <ScrollPart key={view === 'search' ? `search ${query}` : view} view={view}>
          {view === 'demo' ? <DemoTab /> : <Rows sections={sections} activeId={active?.id ?? null} numbers={view === 'graphics'} faded={view === 'changed' ? row => !isChanged(row, settings) : undefined} />}
          {view === 'search' && rows.length === 0 ? <p className="settings-note">{`Nothing found for "${query}". ${keyText('find')} searches everything.`}</p> : null}
          {view === 'changed' ? <ResetAll /> : null}
          {view === 'sound' ? <SoundState /> : null}
          {view === 'controls' ? <ControlLinks /> : null}
        </ScrollPart>
      </div>
      {view === 'demo' ? null : <Help row={active} inQuick={view === 'quick'} />}
      <Footer view={view} />
    </section>
  );
}
