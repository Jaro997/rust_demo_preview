// Central UI store: the app pushes UI changes via `update()`; components
// subscribe with `useUiState()` (selector-based, see `update`). The React
// context lives in uiContext.ts and the imperative facade in replayUi.ts.

import { useCallback, useSyncExternalStore } from 'react';
import type { ActivityEvent, ChatEvent, EntityState, Manifest, PlayerCatalog, Snapshot } from '../replay/types.ts';
import type { Hand } from './hand.ts';
import type { DemoOverview } from './overview.ts';
import type { RosterKind } from './players.ts';
import { DEFAULT_SPEED, type Phase } from './playback.ts';
import { defaultSettings, type ViewerSettings } from './settings.ts';

export interface TooltipState {
  cx: number;
  cy: number;
  name: string;
  short: string;
  id: string;
}

/** `free` flies, `follow` circles a player, `eyes` looks through a player's eyes. */
export type CameraMode = 'free' | 'follow' | 'eyes';

/** The open menu of one player. */
export interface PlayerMenuState {
  kind: 'player';
  x: number;
  y: number;
  steamId: string;
}

/** The menu at a point of the page: of a player, of the picture, or of a clan. */
export type OpenMenu = PlayerMenuState | { kind: 'scene'; x: number; y: number } | { kind: 'clan'; x: number; y: number; clanId: string };

export interface UiState {
  phase: Phase;
  /** Why the replay is not ready; shown on the welcome card. */
  statusMessage: string;
  manifest: Manifest | null;
  fileName: string;
  recorderId: string | null;
  players: PlayerCatalog | null;
  kinds: ReadonlyMap<string, RosterKind>;
  snapshot: Snapshot | null;
  active: ReadonlyMap<string, EntityState>;
  /** Newest chat lines up to now. Replaced only when rows change (see show). */
  chat: readonly ChatEvent[];
  /** Player events of the whole demo, as far as it is read. */
  activity: readonly ActivityEvent[];
  /** The demo is still being read, so more events can follow. */
  reading: boolean;
  /** Explosions of the whole demo, or null as long as nobody knows them. */
  overview: DemoOverview | null;
  /** Last known clan of the recorder. */
  recorderClan: string | null;
  /** The first picture with the recorder is there, so the loading card can go. */
  pictured: boolean;
  /** The recording has just begun and nobody is there yet. */
  starting: boolean;
  playing: boolean;
  speed: number;
  /** The last seconds run once more, slowly. */
  slowReplay: boolean;
  durationMs: number;
  currentMs: number;
  /** Target of a jump whose picture is not there yet. */
  targetMs: number | null;
  warnings: readonly string[];
  /** Player whose card is open. */
  selectedSteamId: string | null;
  mode: CameraMode;
  /** Player that the camera follows, or followed last. */
  targetSteamId: string | null;
  /** The followed player has no live entity at the moment. */
  targetWaiting: boolean;
  /** Who has the mouse: the arrow, a held button, or the camera. */
  hand: Hand;
  /** Player view: the user turned the camera away from the recorded direction. */
  looking: boolean;
  menu: OpenMenu | null;
  /** The clean picture: nothing over the scene. */
  uiHidden: boolean;
  /** The clean picture shows names and squares all the same. */
  cleanInfo: boolean;
  /** Players who fired in the last moment. Replaced only when it changes. */
  shooting: ReadonlySet<string>;
  /** Own names for clans, by clan ID. */
  clanNames: ReadonlyMap<string, string>;
  /** First member of each clan that the demo showed, by clan ID. It stays for the demo. */
  clanFirst: ReadonlyMap<string, string>;
  settings: ViewerSettings;
  /** The files of the installed game are there. Without them some settings do nothing. */
  gameFiles: boolean;
  exportActivityBusy: boolean;
  exportActivityUnavailable: boolean;
  tip: TooltipState | null;
  /** Mounted-entity short-name resolver (wired from the scene asset catalog). */
  prefabName: (prefabId: number) => string | null;
  /** fileName the start camera was set for ('' = none yet). */
  startedFile: string;
}

export function initialUiState(): UiState {
  return {
    phase: 'open',
    statusMessage: '',
    manifest: null,
    fileName: '',
    recorderId: null,
    players: null,
    kinds: new Map(),
    snapshot: null,
    active: new Map(),
    chat: [],
    activity: [],
    reading: true,
    overview: null,
    recorderClan: null,
    pictured: false,
    starting: false,
    playing: false,
    speed: DEFAULT_SPEED,
    slowReplay: false,
    durationMs: 0,
    currentMs: 0,
    targetMs: null,
    warnings: [],
    selectedSteamId: null,
    mode: 'free',
    targetSteamId: null,
    targetWaiting: false,
    hand: 'cursor',
    looking: false,
    menu: null,
    uiHidden: false,
    cleanInfo: false,
    shooting: new Set(),
    clanNames: new Map(),
    clanFirst: new Map(),
    settings: defaultSettings(),
    gameFiles: true,
    exportActivityBusy: false,
    exportActivityUnavailable: true,
    tip: null,
    prefabName: () => null,
    startedFile: '',
  };
}

/** The page's single UI store. This module owns it: it is created here when the
 * module loads, and only `update()` replaces it. Components and the imperative
 * facade read it through `getSnapshot()` or `useUiState()`. */
let state: UiState = initialUiState();
const listeners = new Set<() => void>();

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getSnapshot(): UiState {
  return state;
}

/** Publish a new snapshot only when a top-level field changed. */
export function update(mutate: (draft: UiState) => void): void {
  const before = state;
  const next: UiState = { ...before };
  mutate(next);
  if (shallowEqual(before, next)) return;
  state = next;
  for (const listener of listeners) listener();
}

function shallowEqual(a: UiState, b: UiState): boolean {
  for (const key of Object.keys(b) as (keyof UiState)[]) {
    if (!Object.is(b[key], a[key])) return false;
  }
  return true;
}

/** Selector-based subscription hook. The selector runs on every store change and
 * React compares its result with Object.is, so a selector that builds a new
 * object re-renders on every publish. Return a field or a stored reference. An
 * inline arrow is safe: a new selector identity does not resubscribe and adds no
 * render beyond that equality check. */
export function useUiState<T>(selector: (state: UiState) => T): T {
  const get = useCallback(() => selector(getSnapshot()), [selector]);
  return useSyncExternalStore(subscribe, get, get);
}
