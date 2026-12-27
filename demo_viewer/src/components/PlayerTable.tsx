import type * as React from 'react';
import { memo, useState } from 'react';
import { getSnapshot, useUiState } from '../state/store.ts';
import { useUi } from '../state/uiContext.ts';
import { useLeaf } from '../state/leafStore.ts';
import { panels } from '../state/panels.ts';
import { LiveTable, nextSort, tableRows, type TableColumn, type TableRow } from '../state/playerTable.ts';
import { useBeat } from './beat.ts';
import { ItemIcon } from './ItemBox.tsx';
import { NoPlayers } from './NoPlayers.tsx';
import { usePlayerMarks } from './playerMarks.ts';
import { PlayerName } from './PlayerName.tsx';
import { StateText } from './StateText.tsx';

/** The table reads its values again after this time (ms). */
const EVERY_MS = 1000;

const COLUMNS: readonly { id: TableColumn; label: string; title: string; number?: boolean }[] = [
  { id: 'name', label: 'Name', title: 'Sort by name' },
  { id: 'clan', label: 'Clan', title: 'Sort by clan' },
  { id: 'holding', label: 'Holding', title: 'Sort by the item in the hands' },
  { id: 'state', label: 'State', title: 'Sort by state' },
  { id: 'deaths', label: 'Deaths', title: 'Deaths that the whole demo shows', number: true },
  { id: 'distance', label: 'Distance', title: 'Distance from the camera', number: true },
];

/** Heads of the columns. They stand still while the rows scroll. */
export function TableHead({ onSort }: { onSort: () => void }): React.JSX.Element {
  const sort = useLeaf(panels, s => s.tableSort);
  return (
    <div className="table-line table-head">
      {COLUMNS.map(({ id, label, title, number }) => {
        const order = sort.column !== id ? '' : sort.down ? ' down' : ' up';
        return (
          <button key={id} type="button" className={`${number ? 'number' : ''}${order}`} title={title} aria-pressed={order !== ''}
            onClick={() => { panels.set({ tableSort: nextSort(sort, id) }); onSort(); }}>
            {label}
          </button>
        );
      })}
    </div>
  );
}

/** One player. Memoized on plain values like a row of the list. `atLeast`: the demo has
 * told only a part of the deaths. */
const Row = memo(function Row({ steamId, name, color, state, held, isRecorder, foundById, away, clan, holding, deaths, metres, atLeast }: TableRow & { atLeast: boolean }): React.JSX.Element {
  const { className, shoots } = usePlayerMarks(steamId, away);
  // Long texts are cut, so the title has them all.
  const who = [clan === null ? name : `${name}, clan ${clan}`, holding].filter(Boolean).join('\n');
  return (
    <PlayerName steamId={steamId} className={`${className} table-line`} title={`${who}\nClick: gear. Double-click: follow. Right-click: menu.`}>
      <span className="table-name">
        <span className="clan-swatch" style={{ background: color }} aria-hidden="true" />
        <span className="name">{name}{foundById ? <span className="found-id">{steamId}</span> : null}</span>
        {isRecorder && !foundById ? <span className="rec">recorder</span> : null}
        <span className={shoots ? 'shoots on' : 'shoots'} aria-hidden="true" />
      </span>
      <span className="table-text">{clan}</span>
      <span className="table-held">{held ? <><span className="held-item"><ItemIcon key={held} shortname={held} /></span><span className="table-text">{holding}</span></> : null}</span>
      <span>{state ? <StateText word={state}>{state}</StateText> : null}</span>
      <span className="number">{deaths === null ? null : `${deaths}${atLeast ? '+' : ''}`}</span>
      <span className="number">{metres === null ? null : `${metres} m`}</span>
    </PlayerName>
  );
});

/** All players whom the search leaves, one below the other. `hold`: no row moves. */
export function TableRows({ query, hold }: { query: string; hold: boolean }): React.JSX.Element {
  const ui = useUi();
  const [live] = useState(() => new LiveTable());
  const sort = useLeaf(panels, s => s.tableSort);
  const atLeast = useUiState(s => s.reading || s.manifest?.allDeaths !== true);
  useBeat(EVERY_MS);
  const rows = live.read(tableRows(getSnapshot(), query, entity => ui.camera.distanceTo(entity)), sort, query, hold);
  return rows.length === 0 ? <NoPlayers query={query} /> : <>{rows.map(row => <Row key={row.steamId} {...row} atLeast={atLeast} />)}</>;
}
