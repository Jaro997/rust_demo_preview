import type * as React from 'react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { getSnapshot } from '../state/store.ts';
import { useLeaf } from '../state/leafStore.ts';
import { COMMANDS, commandById, keyText, runCommand, type Command, type CommandGroup } from '../state/commands/index.ts';
import { find, type FindPlayer, type FindResult } from '../state/find.ts';
import { panels } from '../state/panels.ts';
import { rosterRows } from '../state/players.ts';
import { LINK_WITHOUT_ID, parseSearch } from '../state/search.ts';
import { searchSettings } from '../state/settingsCatalog/search.ts';
import { isEditingTarget } from '../state/shortcuts.ts';
import { useUi } from '../state/uiContext.ts';
import { stateNote, WAITING } from '../state/watched.ts';
import { positionTexts } from '../utils.ts';
import { SettingLine } from './SettingLine.tsx';

const COLUMNS: readonly [CommandGroup, string][] = [['camera', 'Camera and players'], ['time', 'Time'], ['picture', 'Panels and picture']];

/** Commands that exist here, in the app or in a browser. */
const commandsHere = (): Command[] => COMMANDS.filter(command => commandById(command.id) !== null);

/** All players of the demo who can be watched. */
function findPlayers(): FindPlayer[] {
  const { players, kinds, snapshot, active } = getSnapshot();
  return rosterRows(players, kinds, snapshot, active)
    .filter(row => row.kind !== 'other')
    .map(({ steamId, name, kind }) => ({ steamId, name, npc: kind === 'npc' }));
}

function CommandRow({ command, onRun }: { command: Command; onRun: (command: Command) => void }): React.JSX.Element {
  const text = <><span className="find-name">{command.label}</span><kbd>{keyText(command.id)}</kbd></>;
  // The camera reads these keys by itself, so there is nothing to press here.
  return command.run ? <button type="button" className="find-row" data-row onClick={() => onRun(command)}>{text}</button> : <div className="find-row">{text}</div>;
}

/** All keys. Each line also does it. */
function AllKeys({ onRun }: { onRun: (command: Command) => void }): React.JSX.Element {
  return (
    <div className="find-keys">
      {COLUMNS.map(([group, title]) => (
        <section key={group}>
          <h3>{title}</h3>
          {commandsHere().filter(command => command.group === group && keyText(command.id) !== '').map(command => <CommandRow key={command.id} command={command} onRun={onRun} />)}
        </section>
      ))}
    </div>
  );
}

const resultKey = (result: FindResult): string => {
  switch (result.kind) {
    case 'player': return result.player.steamId;
    case 'setting': return result.row.id;
    case 'action': return result.command.id;
    default: return result.kind;
  }
};

/** One result. A setting is its live row, everything else is a button. */
function ResultRow({ result, first, onRun }: { result: FindResult; first: boolean; onRun: (result: FindResult) => void }): React.JSX.Element {
  const ui = useUi();
  const look = first ? 'find-row first' : 'find-row';
  if (result.kind === 'setting') return <div className={`${look} live`} data-row><SettingLine row={result.row} /></div>;
  const keys = result.kind === 'action' ? keyText(result.command.id) : '';
  const key = keys ? <kbd>{keys}</kbd> : null;
  if (result.kind === 'action') {
    const { label, run, ready } = result.command, off = ready?.(ui) === false;
    if (!run || off) return <div className={off ? `${look} off` : look}><span className="find-name">{label}</span>{key}</div>;
  }
  const press = (): void => onRun(result);
  if (result.kind === 'player') {
    const { steamId, name } = result.player;
    const note = stateNote(getSnapshot(), steamId);
    return (
      <button type="button" className={look} data-row data-player={steamId} onClick={press} onContextMenu={event => {
        event.preventDefault();
        ui.openMenu({ kind: 'player', steamId, x: event.clientX, y: event.clientY });
      }}>
        <span className="find-name">{name}</span>{note ? <span className="find-note">{note === WAITING ? 'out of range' : note}</span> : null}
      </button>
    );
  }
  return (
    <button type="button" className={look} data-row onClick={press}>
      <span className="find-name">{result.kind === 'action' ? result.command.label : result.label}</span>
      {result.kind === 'place' ? <span className="find-note">{positionTexts([-result.position[0], result.position[1], result.position[2]]).join(' ')}</span> : null}
      {key}
    </button>
  );
}

function Sheet(): React.JSX.Element {
  const ui = useUi();
  const box = useRef<HTMLElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  // The rows stand still while the demo plays: only typing looks again.
  const groups = useMemo(() => {
    const { durationMs, settings } = getSnapshot();
    return find(query, { players: query.trim() ? findPlayers() : [], durationMs, seconds: settings.seconds, commands: commandsHere(), settings: searchSettings });
  }, [query]);

  const close = (): void => ui.hand({ type: 'panel', panel: 'find', by: 'click' });
  const runAction = (command: Command): void => {
    close();
    // From the list one still holds the arrow, so Follow leaves it there.
    if (command.id === 'follow') ui.hand({ type: 'view', view: 'follow', by: 'click' });
    else if (command.id !== 'find') runCommand(ui, command.id);
  };
  const run = (result: FindResult): void => {
    if (result.kind === 'setting') return;
    if (result.kind === 'action') { runAction(result.command); return; }
    close();
    if (result.kind === 'player') ui.jump({ steamId: result.player.steamId });
    else if (result.kind === 'time') ui.jump({ tMs: result.tMs });
    else ui.goToPlace(result.position);
  };

  useLayoutEffect(() => {
    const el = box.current!;
    field.current!.focus({ preventScroll: true });
    // The scene gets the keys back when the sheet closes.
    return () => { if (el.contains(document.activeElement)) ui.canvas.focus({ preventScroll: true }); };
  }, [ui]);
  // A press beside the sheet closes it and still counts at its place. In the picture the
  // hand closes all panels, and the button of the sheet closes it by itself.
  useEffect(() => {
    const onPress = (event: PointerEvent): void => {
      const target = event.target as Element;
      if (target === ui.canvas || box.current!.contains(target) || target.closest('.menu, .to-find')) return;
      ui.hand({ type: 'panel', panel: 'find', by: 'click' });
    };
    window.addEventListener('pointerdown', onPress, { capture: true });
    return () => window.removeEventListener('pointerdown', onPress, { capture: true });
  }, [ui]);

  /** Control of a row that takes the keyboard. */
  const control = (row: Element | undefined): HTMLElement | null =>
    row instanceof HTMLButtonElement ? row : row?.querySelector<HTMLElement>('input[type="range"], input[type="checkbox"], select, button') ?? null;
  const walk = (step: 1 | -1): void => {
    const rows = [...box.current!.querySelectorAll('[data-row]')];
    const next = rows.findIndex(row => row.contains(document.activeElement)) + step;
    // Above the first row is the field.
    if (next < 0) field.current!.focus();
    else control(rows[Math.min(next, rows.length - 1)])?.focus();
  };
  const onKeyDown = (event: React.KeyboardEvent): void => {
    const inField = event.target === field.current;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!inField || event.key === 'ArrowDown') walk(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      if (query) {
        setQuery('');
        field.current!.focus();
      } else ui.hand({ type: 'panel', panel: 'find', by: 'key' });
    } else if (event.key === 'Enter' && inField) {
      event.preventDefault();
      const first = groups[0]?.results[0];
      if (first?.kind === 'setting') walk(1);
      else if (first) run(first);
    } else if (event.key === 'Tab' || /^F\d+$/.test(event.key)) return; // These keys belong to the window.
    // Letters belong to the field, wherever the keyboard is.
    else if (event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !isEditingTarget(event.target)) field.current!.focus();
    event.stopPropagation();
  };

  const linkOnly = parseSearch(query).linkWithoutId;
  return (
    <section className="panel find-sheet" aria-label="All keys and search" ref={box} onKeyDown={onKeyDown}>
      <input type="search" ref={field} aria-label="Search everything" placeholder="Type a key, a setting, a player, or a time" value={query} onChange={event => setQuery(event.currentTarget.value)} />
      <div className="drawer-scroll">
        {query.trim() === '' ? <AllKeys onRun={runAction} /> : groups.map(({ title, results }, index) => (
          <section className="find-group" key={title}>
            <h3>{title}</h3>
            {results.map((result, place) => <ResultRow key={resultKey(result)} result={result} first={index === 0 && place === 0} onRun={run} />)}
          </section>
        ))}
        {query.trim() !== '' && groups.length === 0 ? <p className="muted">{linkOnly ? LINK_WITHOUT_ID : `Nothing found for "${query.trim()}".`}</p> : null}
      </div>
    </section>
  );
}

/** The sheet of F1: all keys, and a search for everything. */
export function FindSheet(): React.JSX.Element | null {
  return useLeaf(panels, s => s.find) ? <Sheet /> : null;
}
