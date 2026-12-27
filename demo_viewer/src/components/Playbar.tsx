import type * as React from 'react';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useUiState } from '../state/store.ts';
import { useUi } from '../state/uiContext.ts';
import { beforeDeath, deathAt, deathsNear, FIRST_DEATHS_ONLY, markColumns, playerDeaths } from '../state/deathMarks.ts';
import { explosionBars, explosionsAt, type DemoOverview } from '../state/overview.ts';
import type { ActivityEvent } from '../replay/types.ts';
import { clockLabel, parseTime } from '../utils.ts';
import { SPEED_PRESETS } from '../state/playback.ts';
import { isAudible, volumeWheel } from '../state/volume.ts';
import { keyText, runCommand } from '../state/commands/index.ts';
import { inAppWindow } from '../state/host.ts';
import { useLeaf } from '../state/leafStore.ts';
import { markJump, markNear, marks, type Mark } from '../state/marks.ts';
import { MARK_LANE, TrackMarks } from './Marks.tsx';
import { Menu } from './Menu.tsx';

/** A title with the key that does the same, when there is one. */
const titleWithKey = (label: string, id: string): string => keyText(id) ? `${label} (${keyText(id)})` : label;

function PlayGlyph({ shape }: { shape: 'play' | 'pause' | 'again' }): React.JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
      {shape === 'pause' ? <path d="M2 1h4v12H2zM8 1h4v12H8z" /> : null}
      {shape === 'play' ? <path d="M2.5 1v12l10-6z" /> : null}
      {shape === 'again' ? <><path d="M3.4 3.8A5 5 0 1 1 2 7.6" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="M1.4 0.8v5h5z" /></> : null}
    </svg>
  );
}

function PlayButton({ disabled }: { disabled: boolean }): React.JSX.Element {
  const ui = useUi();
  const playing = useUiState(s => s.playing);
  const ended = useUiState(s => s.phase === 'ended');
  const label = ended ? 'Play again' : playing ? 'Pause' : 'Play';
  return (
    <button type="button" className="btn-play" aria-label={label} title={titleWithKey(label, 'play')} disabled={disabled} onClick={() => ui.time.togglePlay()}>
      <PlayGlyph shape={ended ? 'again' : playing ? 'pause' : 'play'} />
    </button>
  );
}

/** A jump or a gap in the data shows only when it takes longer than this (ms). */
const WAIT_SHOWN_MS = 300;

/** The picture of the shown time is not there yet, and that takes a while. */
function useWaiting(): boolean {
  const waits = useUiState(s => s.phase === 'seeking' || s.phase === 'buffering');
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(() => setLong(true), WAIT_SHOWN_MS);
    return () => { clearTimeout(timer); setLong(false); };
  }, [waits]);
  return waits && long;
}

/** The clock as a field. Only Enter jumps; every other way out just closes it. */
function ClockField({ onClose }: { onClose: () => void }): React.JSX.Element {
  const ui = useUi();
  const seconds = useUiState(s => s.settings.seconds);
  const currentMs = useUiState(s => s.targetMs ?? s.currentMs);
  const exact = useUiState(s => !s.playing);
  const field = useRef<HTMLInputElement>(null);
  // The field keeps the time at which it opened, until the way of counting changes.
  useLayoutEffect(() => {
    field.current!.value = clockLabel(currentMs, seconds, exact);
    field.current!.select();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seconds]);
  return (
    <span className="clock-edit">
      <input
        type="text"
        aria-label={seconds ? 'Go to time in seconds' : 'Go to time, minutes and seconds'}
        ref={field}
        autoFocus
        onBlur={onClose}
        onKeyDown={event => {
          if (event.key !== 'Enter' && event.key !== 'Escape' && event.key !== 'Tab') return;
          const target = event.key === 'Enter' ? parseTime(event.currentTarget.value) : null;
          // Tab still does its work in the viewer.
          if (event.key !== 'Tab') {
            event.preventDefault();
            event.stopPropagation();
          }
          if (event.key === 'Enter' && target === null) {
            ui.say(seconds ? 'Type seconds, for example 754.' : 'Type a time, for example 12:34.', 'error');
            return;
          }
          onClose();
          if (target !== null) ui.jump({ tMs: target });
        }}
      />
      <button type="button" className="clock-form" title={seconds ? 'Count in minutes and seconds' : 'Count in seconds, as the demo commands of Rust do'}
        onMouseDown={event => event.preventDefault()} onClick={() => ui.setFlag('seconds', !seconds)}>
        {seconds ? clockLabel(currentMs, false) : `${Math.floor(currentMs / 1000)} s`}
      </button>
    </span>
  );
}

/** Time and length of the demo. A click turns it into a field for a time such as 12:34. */
function Clock({ disabled }: { disabled: boolean }): React.JSX.Element {
  const currentMs = useUiState(s => s.targetMs ?? s.currentMs);
  const durationMs = useUiState(s => s.durationMs);
  const seconds = useUiState(s => s.settings.seconds);
  const exact = useUiState(s => !s.playing);
  const waiting = useWaiting();
  const [editing, setEditing] = useState(false);
  if (editing) return <ClockField onClose={() => setEditing(false)} />;
  return (
    <button type="button" className="clock" title="Click to type a time" disabled={disabled} onClick={() => setEditing(true)}>
      <b>{clockLabel(currentMs, seconds, exact)}</b>
      {waiting ? <span role="status"> loading</span> : ` / ${durationMs > 0 ? clockLabel(durationMs, seconds) : '--:--'}`}
    </button>
  );
}

/** Whole pixels of an element's width. */
function useWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(Math.round(element.getBoundingClientRect().width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/** Height of the lane above the track, in pixels. */
const LANE_HEIGHT = 14;

/** Explosions of the whole demo, behind the deaths. Drawn once for each width. */
const ExplosionBars = memo(function ExplosionBars({ overview, durationMs, width }: { overview: DemoOverview; durationMs: number; width: number }): React.JSX.Element {
  const path = useMemo(() => explosionBars(overview, durationMs, width, LANE_HEIGHT), [overview, durationMs, width]);
  return (
    <div className="explosions">
      <svg width={width} height={LANE_HEIGHT} shapeRendering="crispEdges" fill="currentColor" aria-hidden="true"><path d={path} /></svg>
    </div>
  );
});

/** Deaths of the watched player, above the track. */
const DeathMarks = memo(function DeathMarks({ deaths, durationMs, width, firstOnly }: { deaths: readonly ActivityEvent[]; durationMs: number; width: number; firstOnly: boolean }): React.JSX.Element {
  const path = useMemo(() => markColumns(deaths, durationMs, width).map(x => `M${x} 0h2v${LANE_HEIGHT}h-2z`).join(''), [deaths, durationMs, width]);
  return (
    <div className="deaths" title={firstOnly ? FIRST_DEATHS_ONLY : undefined}>
      <svg width={width} height={LANE_HEIGHT} shapeRendering="crispEdges" fill="currentColor" aria-hidden="true"><path d={path} /></svg>
    </div>
  );
});

/** Distance from a mark in which its text shows and a click hits it, in pixels. */
const NEAR_PX = 3;

/** What a click does, and who died there. It stays inside the window. */
function TrackTip({ left, children }: { left: string; children: string }): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    element.style.marginLeft = '0px';
    const { left: from, right: to } = element.getBoundingClientRect();
    element.style.marginLeft = `${Math.max(0, 4 - from) - Math.max(0, to - window.innerWidth + 4)}px`;
  }, [left, children]);
  return <div className="track-tip" style={{ left }} ref={box}>{children}</div>;
}

/** The pointer on the timeline. */
interface TrackPointer {
  tMs: number;
  /** It is in the lane with the deaths. */
  inLane: boolean;
  /** It is in the lane with the own marks, or below it. */
  belowTrack: boolean;
  /** Where the button went down, in pixels. */
  downX: number | null;
  dragging: boolean;
}

/** Timeline: click or drag. The picture jumps when the mouse is released. */
function Track(): React.JSX.Element {
  const ui = useUi();
  const currentMs = useUiState(s => s.targetMs ?? s.currentMs);
  const durationMs = useUiState(s => s.durationMs);
  const seconds = useUiState(s => s.settings.seconds);
  const activity = useUiState(s => s.activity);
  const watched = useUiState(s => s.targetSteamId ?? s.recorderId);
  const firstOnly = useUiState(s => s.manifest?.allDeaths !== true);
  const overview = useUiState(s => s.overview);
  const track = useRef<HTMLDivElement>(null);
  const width = useWidth(track);
  const deaths = useMemo(() => playerDeaths(activity), [activity]);
  const own = useMemo(() => deaths.filter(row => row.steamId === watched), [deaths, watched]);
  const [pointer, setPointer] = useState<TrackPointer | null>(null);
  const pointerAt = (event: React.PointerEvent, downX: number | null, dragging: boolean): TrackPointer => {
    const box = track.current!.getBoundingClientRect();
    const share = Math.min(1, Math.max(0, (event.clientX - box.left) / Math.max(1, box.width)));
    return { tMs: Math.round(share * durationMs), inLane: event.clientY < box.top + LANE_HEIGHT, belowTrack: event.clientY >= box.bottom - MARK_LANE, downX, dragging };
  };
  const nearMs = NEAR_PX * durationMs / Math.max(1, width);
  const markAt = ({ tMs, inLane, dragging }: TrackPointer): ActivityEvent | null => inLane && !dragging ? deathAt(own, tMs, nearMs) : null;
  const mark = pointer ? markAt(pointer) : null;
  const ownMarks = useLeaf(marks, s => s.list);
  const ownMarkAt = ({ tMs, belowTrack, dragging }: TrackPointer): Mark | null => belowTrack && !dragging ? markNear(ownMarks, tMs, nearMs) : null;
  const ownMark = pointer ? ownMarkAt(pointer) : null;
  const label = (tMs: number): string => clockLabel(tMs, seconds);
  const tip = (): string => {
    if (ownMark) return ownMark.name ? `${label(ownMark.tMs)}  ${ownMark.name}` : `Mark at ${label(ownMark.tMs)}`;
    if (mark) return `${mark.name ?? mark.steamId} died at ${label(mark.tMs)}. Starts at ${label(beforeDeath(mark.tMs))}.`;
    const { tMs } = pointer!, count = explosionsAt(overview, tMs), who = deathsNear(deaths, tMs, nearMs);
    const explosions = count > 0 ? `   ${count} ${count === 1 ? 'explosion' : 'explosions'}` : '';
    return `${label(tMs)}${explosions}${who && `\n${who}`}`;
  };
  const shown = pointer && pointer.downX !== null && !mark && !ownMark ? pointer.tMs : currentMs;
  const share = (tMs: number): string => `${durationMs > 0 ? Math.min(100, Math.max(0, tMs / durationMs * 100)) : 0}%`;
  return (
    <div
      className="track"
      role="slider"
      tabIndex={0}
      aria-label="Timeline"
      aria-valuemin={0}
      aria-valuemax={durationMs}
      aria-valuenow={Math.round(shown)}
      aria-valuetext={label(shown)}
      ref={track}
      onPointerDown={event => {
        if (event.button !== 0 || durationMs <= 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        setPointer(pointerAt(event, event.clientX, false));
      }}
      onPointerMove={event => {
        if (durationMs <= 0) return;
        const downX = pointer?.downX ?? null;
        setPointer(pointerAt(event, downX, downX !== null && (pointer!.dragging || Math.abs(event.clientX - downX) >= NEAR_PX)));
      }}
      onPointerUp={event => {
        if (!pointer || pointer.downX === null) return;
        const at = pointerAt(event, null, pointer.dragging), death = markAt(at), ownAt = ownMarkAt(at);
        ui.jump(ownAt ? markJump(ownAt) : death ? { tMs: beforeDeath(death.tMs) } : { tMs: at.tMs, joins: at.dragging });
        setPointer(null);
      }}
      onPointerCancel={() => setPointer(null)}
      onLostPointerCapture={() => setPointer(null)}
      onPointerLeave={() => { if (pointer?.downX === null) setPointer(null); }}
    >
      {overview ? <ExplosionBars overview={overview} durationMs={durationMs} width={width} /> : null}
      <DeathMarks deaths={own} durationMs={durationMs} width={width} firstOnly={firstOnly} />
      <div className="track-bar"><div style={{ width: share(shown) }} /></div>
      <TrackMarks durationMs={durationMs} width={width} />
      <div className="track-playhead" style={{ left: share(shown) }} />
      {pointer ? <TrackTip left={share((mark ?? ownMark ?? pointer).tMs)}>{tip()}</TrackTip> : null}
    </div>
  );
}

/** Gap between a button of the bar and the menu above it, and the width of a menu, in pixels. */
const ABOVE_BUTTON = 11, MENU_WIDTH = 210;

function SpeedButton({ disabled }: { disabled: boolean }): React.JSX.Element {
  const ui = useUi();
  const speed = useUiState(s => s.speed);
  const slowReplay = useUiState(s => s.slowReplay);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <button type="button" className={slowReplay ? 'bar-btn speed slow' : 'bar-btn speed'} title="Playback speed" aria-haspopup="menu" disabled={disabled}
        onClick={event => {
          if (at) { setAt(null); return; }
          const box = event.currentTarget.getBoundingClientRect();
          ui.time.endSlowReplay();
          setAt({ x: box.right - MENU_WIDTH, y: box.top - ABOVE_BUTTON });
        }}>
        {`${speed}x`}
      </button>
      {at ? (
        <Menu title="Speed" x={at.x} y={at.y} above alone footer={'Voice chat from 0.5x to 2x.\nNo sound above 4x.'} onClose={() => setAt(null)}
          entries={SPEED_PRESETS.map(value => ({ label: `${value}x`, hint: value === speed ? '✓' : undefined, run: () => ui.time.setSpeed(value) }))} />
      ) : null}
    </>
  );
}

/** Time that the pointer stays on the speaker before its slider opens (ms). */
const SLIDER_DELAY_MS = 200;

/** Speaker. A click mutes, and the pointer on it opens the volume. */
function SoundButton(): React.JSX.Element {
  const ui = useUi();
  const on = useUiState(s => isAudible(s.settings));
  const volume = useUiState(s => s.settings.volume);
  const [open, setOpen] = useState(false);
  const timer = useRef(0);
  const turn = useMemo(volumeWheel, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  const close = (): void => {
    clearTimeout(timer.current);
    setOpen(false);
  };
  const label = on ? 'Sound off' : 'Sound on';
  return (
    <span className="sound"
      onPointerEnter={() => { timer.current = window.setTimeout(() => setOpen(true), SLIDER_DELAY_MS); }}
      // A drag of the slider may leave it.
      onPointerLeave={event => { if (event.buttons === 0) close(); else window.addEventListener('pointerup', close, { once: true }); }}
      onWheel={event => {
        const change = turn(event.deltaY);
        if (change !== 0) ui.setNumber('volume', volume + change);
      }}>
      <button type="button" className="bar-btn" title={titleWithKey(label, 'sound')} aria-label={label} onClick={() => ui.toggleSound()}>
        <svg width="16" height="14" viewBox="0 0 16 14" fill="currentColor" aria-hidden="true">
          <path d="M1 5h3l4-4v12L4 9H1z" />
          {on
            ? <path d="M10.5 4.2a4 4 0 0 1 0 5.6M12.6 2.2a6.8 6.8 0 0 1 0 9.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
            : <path d="M10.5 4.5l5 5M15.5 4.5l-5 5" fill="none" stroke="currentColor" strokeWidth="1.4" />}
        </svg>
      </button>
      {open ? (
        <span className="panel volume">
          <input type="range" aria-label="Volume" min={0} max={100} value={volume} onChange={event => ui.setNumber('volume', event.currentTarget.valueAsNumber)} />
          <output>{volume}</output>
        </span>
      ) : null}
    </span>
  );
}

function FullScreenButton(): React.JSX.Element {
  const ui = useUi();
  return (
    <button type="button" className="bar-btn" title={titleWithKey('Full screen', 'fullscreen')} aria-label="Full screen" onClick={() => runCommand(ui, 'fullscreen')}>
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <path d="M1 5V1h4M9 1h4v4M13 9v4H9M5 13H1V9" />
      </svg>
    </button>
  );
}

/** Bar at the bottom: play, clock, timeline, sound, speed. */
export function Playbar(): React.JSX.Element {
  const unavailable = useUiState(s => s.phase === 'open' || s.phase === 'loading' || s.phase === 'error');
  return (
    <div className="panel playbar">
      <PlayButton disabled={unavailable} />
      <Clock disabled={unavailable} />
      <Track />
      <SoundButton />
      <SpeedButton disabled={unavailable} />
      {inAppWindow() ? <FullScreenButton /> : null}
    </div>
  );
}
