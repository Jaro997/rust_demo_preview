import type * as React from 'react';
import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { useUiState } from '../state/store.ts';
import { useUi } from '../state/uiContext.ts';
import { useLeaf } from '../state/leafStore.ts';
import { openPanel, panels } from '../state/panels.ts';
import { playerName } from '../state/replayUi.ts';
import { clanName } from '../state/clanNames.ts';
import {
  deathTimes, entityById, firstShown, groundSpeed, healthText, heldUid, holding, isSteamId, observationsOf, playerColor, playerState, stance, stateText, usedNames,
} from '../state/players.ts';
import { realClanId, realTeamId } from '../clans.ts';
import { clockLabel, orderedItems } from '../utils.ts';
import { useBeat } from './beat.ts';
import { openLink } from '../state/host.ts';
import type { Components, InventoryItem } from '../replay/types.ts';
import { SlotBox, useStableContainer } from './ItemBox.tsx';
import { MoreButton } from './MoreButton.tsx';
import { steamProfile } from './PlayerMenu.tsx';
import { PlayerName } from './PlayerName.tsx';
import { StateText } from './StateText.tsx';
import { Kv, KvRow } from './ui.tsx';

/** A click on the time of a death starts this long before it (ms). */
const BEFORE_DEATH_MS = 5000;
/** So many deaths show with their times. */
const SHOWN_DEATHS = 3;
/** The distance is read again after this time (ms). */
const DISTANCE_MS = 250;
const BELT_SLOTS = 6, CLOTHING_SLOTS = 8, MAIN_SLOTS = 24;

/** One component of a player. The object changes only when the demo recorded it again, so
 * nothing draws because the player moves. */
function useComponent<K extends keyof Components>(steamId: string, key: K): Components[K] | undefined {
  return useUiState(s => s.active.get(steamId)?.components[key]);
}

const useIsRecorder = (steamId: string): boolean => useUiState(s => s.recorderId === steamId);

/** Time of the demo as the page writes it. */
const useClock = (): (tMs: number) => string => {
  const seconds = useUiState(s => s.settings.seconds);
  return tMs => clockLabel(tMs, seconds);
};

function Head({ steamId, name, compact, informs }: { steamId: string; name: string; compact: boolean; informs: boolean }): React.JSX.Element {
  const ui = useUi();
  const color = useUiState(s => playerColor(s, steamId));
  const word = useUiState(s => playerState(s, steamId).word);
  const text = useUiState(s => stateText(s, steamId));
  const more = useLeaf(panels, s => s.cardMore);
  return (
    <header className="panel-head">
      <span className="clan-swatch" style={{ background: color }} aria-hidden="true" />
      <h2><PlayerName steamId={steamId} className="card-name" title={name}>{name}</PlayerName></h2>
      {word ? <StateText word={word}>{text}</StateText> : null}
      {informs ? <span className="card-hint">Tab: mouse pointer</span> : (
        <>
          {compact ? null : <MoreButton open={more} onClick={() => panels.set({ cardMore: !more })} />}
          <button type="button" className="icon-btn" title="Close" aria-label="Close" onClick={() => ui.select(null)}>✕</button>
        </>
      )}
    </header>
  );
}

/** Ways to watch the player. The active one has a line and does what its key does. */
function Actions({ steamId, informs }: { steamId: string; informs: boolean }): React.JSX.Element {
  const ui = useUi();
  const view = useUiState(s => s.targetSteamId === steamId ? s.mode : 'free');
  const absent = useUiState(s => s.active.has(steamId) ? '' : stateText(s, steamId));
  const watch = (mode: 'follow' | 'eyes', label: string): React.JSX.Element => (
    <button type="button" className={view === mode ? 'btn active' : 'btn'} aria-pressed={view === mode} disabled={informs || absent !== ''} title={absent || undefined}
      onClick={() => { if (view === mode) ui.hand({ type: 'view', view: mode, by: 'click' }); else ui.jump({ steamId, mode }); }}>
      {label}
    </button>
  );
  return (
    <div className="card-actions">
      {watch('follow', 'Follow')}
      {watch('eyes', 'Player view')}
      <button type="button" className="btn" disabled={informs || absent !== ''} title={absent || undefined} onClick={() => ui.camera.goTo(steamId)}>Go to player</button>
    </div>
  );
}

const Boxes = memo(function Boxes({ items, heldItem, className }: { items: readonly (InventoryItem | null)[]; heldItem: InventoryItem | null; className: string }): React.JSX.Element {
  return (
    <div className={`inv-grid ${className}`}>
      {items.map((item, index) => item ? <SlotBox key={item.uid ?? index} item={item} heldItem={heldItem} /> : <div key={index} className="slot-box empty" />)}
    </div>
  );
});

function Belt({ steamId }: { steamId: string }): React.JSX.Element | null {
  const belt = useStableContainer(useComponent(steamId, 'inventory')?.belt ?? null);
  const held = useUiState(s => { const row = s.active.get(steamId); return row ? heldUid(row.components) : null; });
  const items = useMemo(() => orderedItems(belt, BELT_SLOTS), [belt]);
  return belt && <Boxes className="belt" items={items} heldItem={items.find(item => item !== null && item.uid === held) ?? null} />;
}

function Clothing({ steamId }: { steamId: string }): React.JSX.Element | null {
  const wear = useStableContainer(useComponent(steamId, 'inventory')?.wear ?? null);
  const items = useMemo(() => orderedItems(wear, CLOTHING_SLOTS).filter(item => item !== null), [wear]);
  if (!wear) return null;
  return items.length > 0 ? <Boxes className="clothing" items={items} heldItem={null} /> : <p className="clothing muted">No clothing</p>;
}

/** What the player has in the hands. The line keeps its place when nobody knows it. */
function Holding({ steamId }: { steamId: string }): React.JSX.Element {
  const text = useUiState(s => { const row = s.active.get(steamId); return row ? holding(row.components) : null; });
  return <p className="card-line">{text === null ? null : <><span className="k">Holding</span>{text}</>}</p>;
}

function Health({ steamId }: { steamId: string }): React.JSX.Element | null {
  const text = useUiState(s => {
    const c = s.active.get(steamId)?.components;
    return healthText(c?.combat?.health ?? c?.metabolism?.health ?? null, c?.combat?.maxHealth ?? c?.combat?.maxHealthOverride ?? null);
  });
  return text === null ? null : <p className="card-line"><span className="k">Health</span>{text}</p>;
}

/** Number of deaths, and those around the present time to click. */
function Deaths({ steamId, name }: { steamId: string; name: string }): React.JSX.Element | null {
  const ui = useUi();
  const clock = useClock();
  const activity = useUiState(s => s.activity);
  const all = useUiState(s => s.manifest?.allDeaths === true && !s.reading);
  const times = useMemo(() => deathTimes(activity, steamId), [activity, steamId]);
  // A number, so nothing renders while the demo only plays.
  const passed = useUiState(s => times.filter(tMs => tMs <= s.currentMs).length);
  if (times.length === 0) return null;
  const from = firstShown(times, passed, SHOWN_DEATHS);
  const showAll = (): void => { panels.set({ eventsTab: 'deaths', eventsQuery: name }); openPanel('events'); };
  return (
    <p className="card-line deaths-line">
      <button type="button" className="link" title="Show all in Events" onClick={showAll}>{`${all ? '' : 'At least '}${times.length} ${times.length === 1 ? 'death' : 'deaths'}`}</button>
      {times.slice(from, from + SHOWN_DEATHS).map((tMs, index) => {
        const start = Math.max(0, tMs - BEFORE_DEATH_MS);
        return <button key={tMs} type="button" className={from + index < passed ? 'death-time' : 'death-time later'} title={`Starts at ${clock(start)}`} onClick={() => ui.jump({ tMs: start, steamId })}>{clock(tMs)}</button>;
      })}
    </p>
  );
}

/** Speed and posture. They change all the time, so nothing else draws with them. */
function Moving({ steamId }: { steamId: string }): React.JSX.Element | null {
  const speed = useUiState(s => {
    const row = s.active.get(steamId), metres = row && s.snapshot ? groundSpeed(s.snapshot, row.entity) : null;
    return metres === null ? null : metres.toFixed(1);
  });
  const posture = useUiState(s => {
    const row = s.active.get(steamId), seat = row?.components.equipment?.mountedEntity;
    const prefabId = seat ? entityById(s.snapshot, seat)?.components.network.prefabId : null;
    const seatName = prefabId ? s.prefabName(prefabId) : null;
    return seatName ? `Sitting on ${seatName}` : row ? stance(row) : null;
  });
  return (
    <>
      {speed === null ? null : <KvRow k="Speed">{`${speed} m/s`}</KvRow>}
      {posture === null ? null : <KvRow k="Stance">{posture}</KvRow>}
    </>
  );
}

/** How far he is from the camera, which also moves while the demo stands still. */
function Distance({ entity }: { entity: string }): React.JSX.Element | null {
  const ui = useUi();
  useBeat(DISTANCE_MS);
  const metres = ui.camera.distanceTo(entity);
  return metres === null ? null : <KvRow k="Distance">{`${Math.round(metres)} m from the camera`}</KvRow>;
}

/** What only the recorder has: the state of the body and the whole inventory. */
function RecorderRows({ steamId }: { steamId: string }): React.JSX.Element {
  const body = useComponent(steamId, 'metabolism');
  const rows: readonly [string, number | null | undefined, string][] = [
    ['Food', body?.calories, ''], ['Water', body?.hydration, ''], ['Bleeding', body?.bleeding, ''], ['Temperature', body?.temperature, ' °C'],
  ];
  return <>{rows.map(([label, value, unit]) => value === null || value === undefined ? null : <KvRow key={label} k={label}>{`${Math.round(value)}${unit}`}</KvRow>)}</>;
}

function MainInventory({ steamId }: { steamId: string }): React.JSX.Element | null {
  const main = useStableContainer(useComponent(steamId, 'inventory')?.main ?? null);
  const items = useMemo(() => orderedItems(main, MAIN_SLOTS), [main]);
  return main && <><h3>Inventory</h3><Boxes className="main" items={items} heldItem={null} /></>;
}

/** Everything else that the demo knows about the player. */
function Details({ steamId }: { steamId: string }): React.JSX.Element {
  const ui = useUi();
  const clock = useClock();
  const isRecorder = useIsRecorder(steamId);
  const recorder = useUiState(s => s.recorderId === null ? 'the recorder' : playerName(s, s.recorderId));
  const affiliation = useComponent(steamId, 'affiliation');
  const clanId = realClanId(affiliation?.clanId), teamId = realTeamId(affiliation?.teamId);
  const clan = useUiState(s => clanId === null ? null : clanName(s, clanId));
  const players = useUiState(s => s.players);
  const names = useMemo(() => usedNames(players, steamId), [players, steamId]);
  const first = useMemo(() => observationsOf(players, steamId).find(row => row.entity !== null)?.tMs ?? null, [players, steamId]);
  const goneMs = useUiState(s => s.active.has(steamId) ? null : playerState(s, steamId).sinceMs);
  const entity = useUiState(s => s.active.get(steamId)?.entity ?? null);
  const person = isSteamId(steamId);
  return (
    <>
      <Kv>
        {clan === null ? null : <KvRow k="Clan">{`${clan} (${clanId})`}</KvRow>}
        {teamId === null ? null : <KvRow k="Team">{teamId}</KvRow>}
        <KvRow k={person ? 'Steam ID' : 'NPC'}>
          {steamId}
          <button type="button" className="link" onClick={() => ui.copy(person ? 'Steam ID' : 'NPC ID', steamId)}>Copy</button>
          {person ? <button type="button" className="link" onClick={() => openLink(steamProfile(steamId))}>Profile</button> : null}
        </KvRow>
        {names.length > 1 ? <KvRow k="Names used">{names.join(', ')}</KvRow> : null}
        {first === null ? null : <KvRow k="First seen">{clock(first)}</KvRow>}
        {goneMs === null ? null : <KvRow k="Last seen">{clock(goneMs)}</KvRow>}
        {entity === null ? null : <Distance entity={entity} />}
        <Moving steamId={steamId} />
        {entity === null ? null : <KvRow k="Entity">{entity}</KvRow>}
        {isRecorder ? <RecorderRows steamId={steamId} /> : null}
      </Kv>
      {isRecorder ? <MainInventory steamId={steamId} /> : (
        <p className="note">{`Health and inventory are only recorded for ${recorder}. The aim of others is recorded about 10 times a second and calculated in between.`}</p>
      )}
    </>
  );
}

/** So much of the details in view is enough to see that they are there. */
const ENOUGH_PX = 100;

/** The part of the card that scrolls. */
function Body({ steamId, name }: { steamId: string; name: string }): React.JSX.Element {
  const present = useUiState(s => s.active.has(steamId));
  const isRecorder = useIsRecorder(steamId);
  const recorder = useUiState(s => s.recorderId === null ? 'the recorder' : playerName(s, s.recorderId));
  const more = useLeaf(panels, s => s.cardMore);
  const box = useRef<HTMLDivElement>(null), details = useRef<HTMLDivElement>(null);
  const before = useRef(more);
  // The new part stands below the gear. It comes into view when little of it shows.
  useLayoutEffect(() => {
    const frame = box.current, part = details.current;
    if (more && !before.current && frame && part && frame.clientHeight - part.offsetTop < ENOUGH_PX) frame.scrollTop = part.offsetTop;
    before.current = more;
  }, [more]);
  return (
    <div className="card-body" ref={box}>
      {present ? (
        <>
          {isRecorder ? <Health steamId={steamId} /> : null}
          <Holding steamId={steamId} />
          <Belt steamId={steamId} />
          <Clothing steamId={steamId} />
        </>
      ) : <p className="note">{`A demo only holds what was near ${recorder}.`}</p>}
      <Deaths steamId={steamId} name={name} />
      {more ? <div className="card-details" ref={details}><Details steamId={steamId} /></div> : null}
    </div>
  );
}

/** The gear of the selected player, bottom right. It is always equally high, so its
 * buttons stand still while one walks through the players. `compact` is the small one. */
export function PlayerCard({ compact }: { compact: boolean }): React.JSX.Element | null {
  const steamId = useUiState(s => s.selectedSteamId);
  const name = useUiState(s => s.selectedSteamId ? playerName(s, s.selectedSteamId) : '');
  const informs = useLeaf(panels, s => s.cardInforms);
  const more = useLeaf(panels, s => s.cardMore);
  if (steamId === null) return null;
  return (
    <section className={`panel player-card${compact ? ' compact' : more ? ' is-more' : ''}`} aria-label={`Gear of ${name}`}>
      <Head steamId={steamId} name={name} compact={compact} informs={informs} />
      {compact ? (
        <div className="card-body"><Holding steamId={steamId} /><Belt steamId={steamId} /></div>
      ) : (
        <>
          <Actions steamId={steamId} informs={informs} />
          <Body steamId={steamId} name={name} />
        </>
      )}
    </section>
  );
}
