// Own marks: moments of a demo that the user wants to find again, each with its camera.
// They stay on this PC and belong to the recording, so they are also there after converting.

import type { Manifest, PlayerCatalog } from '../replay/types.ts';
import { clockLabel, isKnownVec3 } from '../utils.ts';
import type { CameraPose, JumpTarget } from './jump.ts';
import { readKept, writeKept } from './keptStorage.ts';
import { leafStore } from './leafStore.ts';
import { nameAt, observationsOf } from './players.ts';
import type { ReplayUI } from './replayUi.ts';
import { matchPlayer, parseSearch } from './search.ts';
import { getSnapshot, type CameraMode } from './store.ts';

const STORAGE_KEY = 'rust-demo-preview.marks';
export const MAX_MARK_NAME = 60;

export interface Mark {
  readonly tMs: number;
  /** Own name, or '' without one. */
  readonly name: string;
  readonly mode: CameraMode;
  /** Watched player. With the free camera the last one. */
  readonly steamId: string | null;
  readonly pose: CameraPose;
}

export interface MarksState {
  /** Which recording is open, or null without one. */
  demo: string | null;
  /** Its marks in the order of time. No two have the same time. */
  list: readonly Mark[];
  /** What Undo brings back, until the next change. */
  removed: Mark | null;
}

export const marks = leafStore<MarksState>({ demo: null, list: [], removed: null });

/** Times of all marks, the earliest first. */
export function markTimes(): number[] { return marks.get().list.map(mark => mark.tMs); }

// ---------------------- storage ----------------------

/** Name of a recording that is the same for the demo and for each converted file of it. */
export function recordingOf({ demo, durationMs }: Pick<Manifest, 'demo' | 'durationMs'>, fileName: string): string {
  return demo.recordedAtRaw === null ? fileName.replace(/\.(rustreplay|rustpack|dem)$/i, '').replace(/-replay$/, '') : `${demo.recordedAtRaw} ${durationMs}`;
}

const MODES: ReadonlySet<unknown> = new Set<CameraMode>(['free', 'follow', 'eyes']);

function isMark(value: unknown): value is Mark {
  if (typeof value !== 'object' || value === null) return false;
  const { tMs, name, mode, steamId, pose } = value as Partial<Mark>;
  return typeof tMs === 'number' && Number.isFinite(tMs) && tMs >= 0 && typeof name === 'string' && MODES.has(mode)
    && (steamId === null || typeof steamId === 'string') && isKnownVec3(pose?.position) && isKnownVec3(pose?.direction);
}

const inOrder = (list: readonly Mark[]): Mark[] => [...list].sort((a, b) => a.tMs - b.tMs);

/** Read stored marks by recording, an object `{ savedAt, marks }`. Everything damaged is
 * left out. */
export function parseMarks(text: string | null): Map<string, Mark[]> {
  try {
    const stored = (JSON.parse(text ?? 'null') as { marks?: unknown } | null)?.marks;
    if (typeof stored !== 'object' || stored === null) return new Map();
    return new Map(Object.entries(stored).map(([demo, list]) => [demo, Array.isArray(list) ? inOrder(list.filter(isMark)) : []]));
  } catch { return new Map(); }
}

/** Show the marks of a recording. The same one again changes nothing. */
export function openMarks(demo: string | null): void {
  if (demo === marks.get().demo) return;
  marks.set({ demo, list: demo === null ? [] : parseMarks(readKept(STORAGE_KEY)).get(demo) ?? [], removed: null });
}

function change(list: readonly Mark[], removed: Mark | null = null): void {
  const { demo } = marks.get();
  if (demo === null) return;
  marks.set({ list, removed });
  // Another tab may have stored marks of another demo.
  const all = parseMarks(readKept(STORAGE_KEY));
  if (list.length > 0) all.set(demo, [...list]);
  else all.delete(demo);
  writeKept(STORAGE_KEY, JSON.stringify({ savedAt: Date.now(), marks: Object.fromEntries(all) }));
}

// ---------------------- changes ----------------------

const others = ({ tMs }: Mark): Mark[] => marks.get().list.filter(mark => mark.tMs !== tMs);

/** Add a mark. One at the same time goes, and its name stays. */
export function addMark(mark: Mark): void {
  const before = marks.get().list.find(({ tMs }) => tMs === mark.tMs);
  change(inOrder([...others(mark), { ...mark, name: mark.name || (before?.name ?? '') }]));
}

export function nameMark(mark: Mark, name: string): void {
  const text = name.trim().slice(0, MAX_MARK_NAME);
  if (text !== mark.name) change(inOrder([...others(mark), { ...mark, name: text }]));
}

export function removeMark(mark: Mark): void { change(others(mark), mark); }

export function undoRemove(): void {
  const { removed } = marks.get();
  if (removed) addMark(removed);
}

/** Mark the moment on the screen, with the camera and the watched player. */
export function markMoment(ui: ReplayUI): void {
  const s = getSnapshot();
  if (!s.pictured) return;
  const { position, direction } = ui.live(), tMs = Math.round(s.targetMs ?? s.currentMs);
  // Without its player the camera only stands at its last place.
  const watching = s.targetSteamId !== null && s.active.has(s.targetSteamId);
  addMark({ tMs, name: '', mode: watching ? s.mode : 'free', steamId: s.targetSteamId, pose: { position, direction } });
  ui.say(`Mark at ${clockLabel(tMs, s.settings.seconds)}.`);
}

// ---------------------- use ----------------------

/** The jump that brings back the time and the camera of a mark. */
export function markJump({ tMs, mode, steamId, pose }: Mark): JumpTarget {
  if (mode === 'free' || steamId === null) return { tMs, pose };
  return mode === 'follow' ? { tMs, steamId, mode, pose } : { tMs, steamId, mode };
}

/** The mark next to a time, or null when none is near. */
export function markNear(list: readonly Mark[], tMs: number, withinMs: number): Mark | null {
  const away = (mark: Mark): number => Math.abs(mark.tMs - tMs);
  return list.filter(mark => away(mark) <= withinMs).sort((a, b) => away(a) - away(b))[0] ?? null;
}

/** Name of a mark. Without an own one it says what the camera shows. */
export function markText({ tMs, name, mode, steamId }: Mark, players: PlayerCatalog | null): string {
  if (name !== '') return name;
  if (mode === 'free' || steamId === null) return 'Free camera';
  const who = nameAt(observationsOf(players, steamId), tMs);
  return mode === 'eyes' ? `${who}'s view` : `Following ${who}`;
}

/** Row in the list of marks. */
export interface MarkRow { readonly key: string; readonly tMs: number; readonly mark: Mark; readonly text: string }

export function markRows(list: readonly Mark[], query: string, players: PlayerCatalog | null): MarkRow[] {
  const search = parseSearch(query);
  return list.map(mark => ({ key: `m${mark.tMs}`, tMs: mark.tMs, mark, text: markText(mark, players) }))
    .filter(({ mark, text }) => matchPlayer(search, text, mark.steamId) !== null);
}
