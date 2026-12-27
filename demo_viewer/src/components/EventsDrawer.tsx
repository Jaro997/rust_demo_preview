import type * as React from 'react';
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useUiState } from '../state/store.ts';
import { useLeaf } from '../state/leafStore.ts';
import { useUi } from '../state/uiContext.ts';
import { clanMembers, countUntil, eventRows, grow, ROWS_SHOWN, rowsAround, type EventRow, type RowWindow } from '../state/events.ts';
import { beforeDeath, FIRST_DEATHS_ONLY } from '../state/deathMarks.ts';
import { LOG_WINDOW } from '../replay/limits.ts';
import { clanColorCss, clockLabel } from '../utils.ts';
import { LINK_WITHOUT_ID, parseSearch } from '../state/search.ts';
import { keyText } from '../state/commands/index.ts';
import { markRows, marks, type MarkRow } from '../state/marks.ts';
import { closePanel, panels, type EventsTab } from '../state/panels.ts';
import { playerName } from '../state/replayUi.ts';
import { MarkLine, MarksFoot } from './Marks.tsx';
import { MoreButton } from './MoreButton.tsx';
import { PanelHead } from './PanelHead.tsx';
import { once, ToggleRow } from './ui.tsx';

const TABS: readonly (readonly [tab: EventsTab, label: string])[] = [['deaths', 'Deaths'], ['chat', 'Chat'], ['marks', 'Marks']];
const SEARCHES: Readonly<Record<EventsTab, string>> = { deaths: 'Search name or Steam ID', chat: 'Search name, Steam ID, or text', marks: 'Search name' };

/** One death or chat line. It does not know the time of the demo, so it never changes. */
const Row = memo(function Row({ row, seconds }: { row: EventRow; seconds: boolean }): React.JSX.Element {
  const ui = useUi();
  const { tMs, steamId, who, text, kind, clanId } = row;
  const chat = kind === 'chat';
  const goTo = once(() => ui.jump({ tMs }));
  return (
    <div className={`event ${kind}`} onContextMenu={event => {
      event.preventDefault();
      if (steamId === null) return;
      const box = event.currentTarget.getBoundingClientRect();
      // The menu key of the keyboard has no mouse position.
      const byKey = event.clientX === 0 && event.clientY === 0;
      ui.openMenu({ kind: 'player', steamId, x: byKey ? box.left : event.clientX, y: byKey ? box.bottom : event.clientY });
    }}>
      <button type="button" className="event-time" title="Only the time, the camera stays" onClick={goTo}>{clockLabel(tMs, seconds)}</button>
      <button type="button" className="event-main" title={chat ? undefined : 'Starts 5 s before and watches this player'}
        onClick={chat ? goTo : once(() => ui.jump({ tMs: beforeDeath(tMs), steamId: steamId ?? undefined }))}>
        {clanId === undefined ? null : <span className="clan-swatch" style={{ background: clanColorCss(clanId) }} />}
        <b>{who}</b>{chat ? `: ${text}` : ` ${text}`}
      </button>
    </div>
  );
});

const Now = (): string => useUiState(s => clockLabel(s.currentMs, s.settings.seconds));

/** Pixels from an end of the list at which more rows come. */
const NEAR_END_PX = 300;

/** The rows around the present time. The list follows the time, but it stands still under
 * the pointer and once the reader has scrolled. */
function EventList({ rows, tab, before, after }: {
  rows: readonly (EventRow | MarkRow)[];
  tab: EventsTab;
  before: React.ReactNode;
  after: React.ReactNode;
}): React.JSX.Element {
  const seconds = useUiState(s => s.settings.seconds);
  const line = useUiState(s => countUntil(rows, s.currentMs));
  const box = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLDivElement>(null);
  const over = useRef(false), scrolled = useRef(false);
  /** Scroll place that the list chose by itself. */
  const chosen = useRef(0);
  /** First row in view, and its place, while the list stands still. */
  const held = useRef<{ row: HTMLElement; top: number } | null>(null);
  const [shown, setShown] = useState<RowWindow>(() => rowsAround(line, rows.length));
  const [away, setAway] = useState(false);
  const to = Math.min(rows.length, shown.from + shown.size);

  const scrollTo = (top: number): void => {
    box.current!.scrollTop = top;
    chosen.current = box.current!.scrollTop;
  };
  const hold = (): void => {
    const { children, scrollTop } = box.current!;
    const row = ([...children] as HTMLElement[]).find(child => child.matches('.event') && child.offsetTop + child.offsetHeight > scrollTop);
    held.current = row ? { row, top: row.offsetTop - scrollTop } : null;
  };
  const settle = (): void => {
    const { clientHeight, scrollHeight } = box.current!, lineTop = mark.current!.offsetTop;
    if (over.current || scrolled.current) {
      if (held.current?.row.isConnected) scrollTo(held.current.row.offsetTop - held.current.top);
    } else if (line < shown.from || line > to || (line === to && to < rows.length)) {
      // The line leaves the rows of the page after a jump, or after a long time.
      setShown(rowsAround(line, rows.length));
      return;
    } else scrollTo(tab === 'chat' ? scrollHeight : lineTop - clientHeight / 2);
    const top = lineTop - box.current!.scrollTop;
    setAway(tab === 'chat' ? scrolled.current : cut !== line || top < 0 || top > clientHeight);
  };
  const cut = Math.min(to, Math.max(shown.from, line));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(settle, [line, rows, shown]);
  const latest = useRef(settle);
  useLayoutEffect(() => { latest.current = settle; });
  useEffect(() => {
    const observer = new ResizeObserver(() => latest.current());
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);

  const onScroll = (): void => {
    const { scrollTop, scrollHeight, clientHeight } = box.current!;
    if (Math.abs(scrollTop - chosen.current) <= 1) return;
    const below = scrollHeight - scrollTop - clientHeight;
    chosen.current = scrollTop;
    // The end of the chat is its present time.
    scrolled.current = tab !== 'chat' || below > 8;
    hold();
    if (scrollTop < NEAR_END_PX && shown.from > 0) setShown(grow(shown, -ROWS_SHOWN));
    else if (below < NEAR_END_PX && to < rows.length) setShown(grow(shown, ROWS_SHOWN));
    else settle();
  };
  const list = rows.slice(shown.from, to).map(row => 'mark' in row ? <MarkLine key={row.key} row={row} seconds={seconds} /> : <Row key={row.key} row={row} seconds={seconds} />);
  // One flat list, so a row keeps its place in the page when the line passes it.
  list.splice(cut - shown.from, 0, <div className={tab === 'chat' || cut !== line || rows.length === 0 ? 'now-line plain' : tab === 'marks' ? 'now-line short' : 'now-line'} key="now" ref={mark}><span><Now /></span></div>);
  return (
    <div className="event-list">
      <div className="event-log" role="log" aria-live="off" ref={box} onScroll={onScroll}
        onPointerEnter={() => { over.current = true; hold(); }}
        onPointerLeave={() => { over.current = false; settle(); }}>
        {before}
        {list}
        {to === rows.length ? after : null}
      </div>
      {away ? <button type="button" className="btn back-to-now" onClick={() => { scrolled.current = false; settle(); }}>Back to now</button> : null}
    </div>
  );
}

/** Hits of the search in another tab. */
interface Elsewhere { readonly tab: EventsTab; readonly text: string }

/** Why a list is empty, and the way to the tabs that have something. `nothing`: the words
 * without a search and without a filter. */
function Empty({ query, elsewhere, hidden, nothing }: { query: string; elsewhere: readonly Elsewhere[]; hidden: boolean; nothing: string }): React.JSX.Element {
  if (parseSearch(query).linkWithoutId) return <p className="muted">{LINK_WITHOUT_ID}</p>;
  if (query === '' && !hidden) return <p className="muted">{nothing}</p>;
  return (
    <p className="muted">
      Nothing found.
      {elsewhere.map(({ tab, text }) => <Fragment key={tab}>{' '}<button type="button" className="link" onClick={() => panels.set({ eventsTab: tab })}>{text}</button></Fragment>)}
    </p>
  );
}

/** Filters and exports, on demand. */
function More({ tab, clan, player }: { tab: EventsTab; clan: string | null; player: string | null }): React.JSX.Element {
  const ui = useUi();
  const filter = useLeaf(panels, s => s.eventsFilter);
  const busy = useUiState(s => s.exportActivityBusy);
  const unavailable = useUiState(s => s.exportActivityUnavailable);
  const set = (change: Partial<typeof filter>): void => panels.set({ eventsFilter: { ...filter, ...change } });
  return (
    <div className="events-more">
      {clan === null ? null : <ToggleRow label={`Only ${clan}'s clan`} checked={filter.clan} onChange={on => set({ clan: on })} />}
      {player === null ? null : <ToggleRow label={`Only ${player}`} checked={filter.player} onChange={on => set({ player: on })} />}
      {tab === 'deaths' ? <ToggleRow label="Also who left" checked={filter.leaves} onChange={on => set({ leaves: on })} /> : null}
      <h3>Export</h3>
      <div className="event-exports">
        <button type="button" className="btn" disabled={unavailable} onClick={() => ui.onExport()}>Chat</button>
        <button type="button" className="btn" disabled={unavailable || busy} onClick={() => ui.onActivityExport()}>{busy ? 'Exporting…' : 'Deaths and who left'}</button>
      </div>
    </div>
  );
}

/** Who died in this demo, what was said up to the present time, and the own marks. */
export function EventsDrawer(): React.JSX.Element {
  const tab = useLeaf(panels, s => s.eventsTab);
  const query = useLeaf(panels, s => s.eventsQuery);
  const filter = useLeaf(panels, s => s.eventsFilter);
  const chat = useUiState(s => s.chat);
  const activity = useUiState(s => s.activity);
  const reading = useUiState(s => s.reading);
  const own = useLeaf(marks, s => s.list);
  const catalog = useUiState(s => s.players);
  const firstOnly = useUiState(s => s.manifest?.allDeaths !== true);
  const clan = useUiState(s => s.recorderClan !== null && s.recorderId !== null ? playerName(s, s.recorderId) : null);
  const selected = useUiState(s => s.selectedSteamId);
  const player = useUiState(s => s.selectedSteamId === null ? null : playerName(s, s.selectedSteamId));
  // As text, because the players of the present moment change all the time.
  const members = useUiState(s => filter.clan && clan !== null ? [...clanMembers(s.activity, s.active, s.recorderId, s.recorderClan)].sort().join(' ') : null);
  const [more, setMore] = useState(false);

  const onePlayer = filter.player ? selected : null;
  const only = useMemo(() => {
    if (members === null) return onePlayer === null ? null : new Set([onePlayer]);
    const all = new Set(members.split(' '));
    return onePlayer === null ? all : new Set([onePlayer].filter(steamId => all.has(steamId)));
  }, [members, onePlayer]);
  const rowsOf = useCallback((of: EventsTab): readonly (EventRow | MarkRow)[] =>
    of === 'marks' ? markRows(own, query, catalog) : eventRows(chat, activity, { tab: of, query, only, leaves: filter.leaves }), [own, catalog, chat, activity, query, only, filter.leaves]);
  const rows = useMemo(() => rowsOf(tab), [rowsOf, tab]);
  const elsewhere = useMemo(() => rows.length > 0 || query === '' ? [] : TABS.flatMap(([key, label]): Elsewhere[] => {
    const hits = key === tab ? 0 : rowsOf(key).length;
    return hits > 0 ? [{ tab: key, text: `${hits} in ${label}` }] : [];
  }), [rows, query, rowsOf, tab]);
  const isMarks = tab === 'marks';
  const filtered = only !== null || (tab === 'deaths' && filter.leaves);
  return (
    <section className="panel events-panel" aria-label="Events">
      <PanelHead title="Events" name="the events" onClose={() => closePanel('events')}>
        {isMarks ? null : <MoreButton open={more} marked={filtered} onClick={() => setMore(!more)} />}
      </PanelHead>
      <div className="tabs" role="group" aria-label="Show">
        {TABS.map(([key, label]) => (
          <button key={key} type="button" className={tab === key ? 'tab active' : 'tab'} aria-pressed={tab === key} onClick={() => panels.set({ eventsTab: key })}>{label}</button>
        ))}
      </div>
      {more && !isMarks ? <More tab={tab} clan={clan} player={player} /> : null}
      <input type="search" aria-label="Search events" placeholder={SEARCHES[tab]} value={query}
        onChange={event => panels.set({ eventsQuery: event.currentTarget.value })} />
      <EventList
        key={`${tab} ${only ? [...only].join() : ''} ${String(filter.leaves)} ${query}`}
        rows={rows}
        tab={tab}
        before={(
          <>
            {tab === 'deaths' && firstOnly ? <p className="muted">{FIRST_DEATHS_ONLY}</p> : null}
            {tab === 'chat' && chat.length >= LOG_WINDOW ? <p className="muted">Older chat lines are in the chat export.</p> : null}
            {rows.length === 0 ? <Empty query={query} elsewhere={elsewhere} hidden={only !== null && !isMarks} nothing={isMarks ? `No marks yet. ${keyText('mark')} marks this moment.` : reading && tab === 'deaths' ? 'Still reading the demo.' : 'Nothing recorded yet.'} /> : null}
          </>
        )}
        after={tab === 'chat'
          ? <p className="muted">Chat up to <Now />.</p>
          : reading && tab === 'deaths' && rows.length > 0 ? <p className="muted">Still reading the demo.</p> : null}
      />
      {isMarks ? <MarksFoot /> : null}
    </section>
  );
}
