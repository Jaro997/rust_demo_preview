import type * as React from 'react';
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getSnapshot, useUiState } from '../state/store.ts';
import { useUi } from '../state/uiContext.ts';
import { LiveList, playerGroups, type PlayerGroup, type StateWord } from '../state/players.ts';
import { askClanName, groupTitle, MAX_CLAN_NAME, nameClan } from '../state/clanNames.ts';
import { keyText } from '../state/commands/index.ts';
import { playerName } from '../state/replayUi.ts';
import { useLeaf } from '../state/leafStore.ts';
import { closePanel, panels } from '../state/panels.ts';
import { ItemIcon } from './ItemBox.tsx';
import { MoreButton } from './MoreButton.tsx';
import { NameField } from './NameField.tsx';
import { NoPlayers } from './NoPlayers.tsx';
import { PanelHead } from './PanelHead.tsx';
import { usePlayerMarks } from './playerMarks.ts';
import { menuPlace, PlayerName } from './PlayerName.tsx';
import { TableHead, TableRows } from './PlayerTable.tsx';
import { StateText } from './StateText.tsx';
import { ToggleRow } from './ui.tsx';
import { useTable, useWide } from './wide.ts';

/** One player. Memoized on plain values, so the playback does not touch hundreds of rows
 * when nothing changed. */
const Row = memo(function Row({ steamId, name, color, state, held, isRecorder, foundById, away }: {
  steamId: string;
  name: string;
  color: string;
  state: StateWord | null;
  held: string | null;
  isRecorder: boolean;
  foundById: boolean;
  away: boolean;
}): React.JSX.Element {
  const { className, shoots } = usePlayerMarks(steamId, away);
  // The title of their group says already that they are out of range.
  const word = away && state === 'out of range' ? null : state;
  return (
    <PlayerName steamId={steamId} className={className} title="Click: gear. Double-click: follow. Right-click: menu.">
      <span className="clan-swatch" style={{ background: color }} aria-hidden="true" />
      <span className="name">{name}{foundById ? <span className="found-id">{steamId}</span> : null}</span>
      {isRecorder && !foundById ? <span className="rec">recorder</span> : null}
      {word ? <StateText word={word}>{word}</StateText> : null}
      <span className={shoots ? 'shoots on' : 'shoots'} aria-hidden="true" />
      {away ? null : <span className="held-item">{held ? <ItemIcon key={held} shortname={held} /> : null}</span>}
    </PlayerName>
  );
});

/** Field for the own name of a clan. */
function ClanNameField({ clanId, usual }: { clanId: string; usual: string }): React.JSX.Element {
  const own = useUiState(s => s.clanNames.get(clanId) ?? '');
  const close = useCallback(() => { if (panels.get().namingClan === clanId) askClanName(null); }, [clanId]);
  useEffect(() => close, [close]);
  return <NameField label="Name of this clan" usual={usual} own={own} maxLength={MAX_CLAN_NAME} onName={name => nameClan(clanId, name)} onClose={close} />;
}

const Group = memo(function Group({ group, open, onToggle }: { group: PlayerGroup; open: boolean; onToggle: (key: string) => void }): React.JSX.Element {
  const ui = useUi();
  const { key, kind, clanId, rows } = group;
  const title = useUiState(s => groupTitle(s, group, s.recorderId === null ? '' : playerName(s, s.recorderId)));
  const recorder = useUiState(s => s.recorderId === null ? 'the recorder' : playerName(s, s.recorderId));
  const holdsWatched = useUiState(s => !open && rows.some(row => row.steamId === s.targetSteamId));
  const naming = useLeaf(panels, s => clanId !== null && s.namingClan === clanId);
  const away = kind === 'away', clan = kind === 'own' || kind === 'clan';
  // Of a clan one wants to know who can fight.
  const fit = clan ? rows.filter(row => row.state === null || row.state === 'low hp').length : rows.length;
  return (
    <section className="player-group">
      {naming && clanId !== null ? <ClanNameField clanId={clanId} usual={title} /> : (
        <button
          type="button"
          className={holdsWatched ? 'group-title watched' : 'group-title'}
          aria-expanded={open}
          onClick={() => onToggle(key)}
          onContextMenu={event => {
            event.preventDefault();
            if (clanId !== null) ui.openMenu({ kind: 'clan', clanId, ...menuPlace(event) });
          }}
        >
          {!clan ? null : <span className="clan-swatch" style={{ background: rows[0]?.color }} aria-hidden="true" />}
          <span className="name">{title}</span>
          <span className="count" title={fit < rows.length ? `${fit} can fight, ${rows.length} here` : undefined}>{fit < rows.length ? `${fit} / ${rows.length}` : rows.length}</span>
        </button>
      )}
      {open && away ? <p className="note">{`A demo only holds what was near ${recorder}.`}</p> : null}
      {open ? rows.map(row => <Row key={row.steamId} {...row} away={away} />) : null}
    </section>
  );
});

/** Ways to show the players that most people never need. */
function Options({ table }: { table: boolean }): React.JSX.Element {
  const ui = useUi();
  const wide = useWide();
  const oneList = useUiState(s => s.settings.oneList);
  const openAll = (): void => {
    const groups = playerGroups(getSnapshot(), panels.get().playersQuery);
    panels.set({ openGroups: new Set([...panels.get().openGroups, ...groups.map(group => group.key)]) });
  };
  return (
    <div className="list-options">
      {wide ? <ToggleRow label="Table" title="Everybody in one table, to sort by clan, state, deaths, or distance" checked={table} onChange={on => panels.set({ table: on })} /> : null}
      {table ? null : (
        <>
          <ToggleRow label="One list" title="All other players in one list, without clans" checked={oneList} onChange={on => ui.setFlag('oneList', on)} />
          <button type="button" className="link" onClick={openAll}>Open all</button>
          <button type="button" className="link" onClick={() => panels.set({ openGroups: new Set() })}>Close all</button>
        </>
      )}
    </div>
  );
}

function toggleGroup(key: string): void {
  const open = new Set(panels.get().openGroups);
  if (!open.delete(key)) open.add(key);
  panels.set({ openGroups: open });
}

/** Everybody in the demo: the group of the recorder first, then the other clans, and at the
 * end who is not here. */
function Groups({ query, hold }: { query: string; hold: boolean }): React.JSX.Element {
  const [live] = useState(() => new LiveList());
  const openGroups = useLeaf(panels, s => s.openGroups);
  const groups = useUiState(useCallback(s => live.read(s, query, hold), [live, query, hold]));
  const starting = useUiState(s => s.starting);
  const searching = query.trim() !== '';
  const shown = starting && !searching ? groups.filter(group => group.kind !== 'away') : groups;
  return (
    <>
      {shown.map(group => (
        // A search opens every group with a hit. The state from before comes back after it.
        <Group key={group.key} group={group} open={searching || openGroups.has(group.key)} onToggle={searching ? keepOpen : toggleGroup} />
      ))}
      {shown.length > 0 ? null : <NoPlayers query={query} />}
    </>
  );
}

/** The part that scrolls. No row moves while the pointer or an open menu belongs to one. */
function Rows({ table, query, scroller }: { table: boolean; query: string; scroller: React.RefObject<HTMLDivElement | null> }): React.JSX.Element {
  const [over, setOver] = useState(false);
  const hold = useUiState(s => s.menu !== null) || over;
  const watched = useUiState(s => s.targetSteamId);
  const selected = useUiState(s => s.selectedSteamId);
  const place = table ? 'table' : 'players';
  useLayoutEffect(() => {
    const box = scroller.current!;
    box.scrollTop = panels.get().scroll[place] ?? 0;
    return () => panels.set({ scroll: { ...panels.get().scroll, [place]: box.scrollTop } });
  }, [scroller, place]);
  // The row of a new watched player comes into view. A closed group stays closed.
  const last = useRef({ watched, selected });
  useEffect(() => {
    const before = last.current;
    last.current = { watched, selected };
    const mark = before.watched !== watched ? '.player-name.watched' : before.selected !== selected ? '.player-name.selected' : null;
    if (mark && !hold) scroller.current?.querySelector(mark)?.scrollIntoView({ block: 'nearest' });
  }, [scroller, watched, selected, hold]);
  return (
    <div className="player-scroll" ref={scroller} onPointerEnter={() => setOver(true)} onPointerLeave={() => setOver(false)}>
      {table ? <TableRows query={query} hold={hold} /> : <Groups query={query} hold={hold} />}
    </div>
  );
}

/** The players as a list with groups, or as one table that tells more. */
export function PlayerList(): React.JSX.Element {
  const [more, setMore] = useState(false);
  const table = useTable();
  const query = useLeaf(panels, s => s.playersQuery);
  const scroller = useRef<HTMLDivElement>(null);
  const find = keyText('find');
  return (
    <section className={table ? 'panel player-list player-table' : 'panel player-list'} aria-label="Players">
      <PanelHead title="Players" name="the player list" onClose={() => closePanel('players')}>
        <MoreButton open={more} onClick={() => setMore(!more)} />
      </PanelHead>
      {more ? <Options table={table} /> : null}
      <div className="search">
        <input
          type="search"
          placeholder="Search name or Steam ID"
          aria-label="Search players"
          value={query}
          onChange={event => { panels.set({ playersQuery: event.currentTarget.value }); }}
        />
        {find && query.trim() === '' ? <span className="search-key" title={`${find}: type a name at once`}>{find}</span> : null}
      </div>
      {table ? <TableHead onSort={() => { scroller.current!.scrollTop = 0; }} /> : null}
      <Rows key={table ? 'table' : 'list'} table={table} query={query} scroller={scroller} />
    </section>
  );
}

const keepOpen = (): void => undefined;
