// React view adapter for the app layer. It writes UI state through the store and
// carries the callbacks of the page to the app; it creates no DOM.

import type { ActivityEvent, Manifest, PlayerCatalog, Snapshot, Vec3 } from '../replay/types.ts';
import { activePlayers, identityKind, nameAt, observationsOf, type RosterKind } from './players.ts';
import { getSnapshot, initialUiState, update, type CameraMode, type OpenMenu, type UiState } from './store.ts';
import { say, type MessageKind } from './slot.ts';
import { resetPanels } from './panels.ts';
import type { HandInput } from './hand.ts';
import type { CameraPose, JumpTarget } from './jump.ts';
import type { DemoOverview } from './overview.ts';
import type { TimeControls } from './timeControls.ts';
import { exportUnavailable, phaseMessage } from './status.ts';
import type { Phase } from './playback.ts';
import { defaultSettings, type ViewerSettings } from './settings.ts';
import { loadSettings, saveSettings } from './settingsStorage.ts';
import { settingRow, type RowValue, type SettingRow } from './settingsCatalog/index.ts';
import { fitValue, nextLevel, resetRow, valueText } from './settingsCatalog/rows.ts';
import { addStep, takeBack, undo } from './settingsCatalog/undo.ts';
import type { CameraDirector } from './cameraDirector.ts';
import { setClanRecorder } from '../clanColors.ts';
import { realClanId, sameValue } from '../utils.ts';
import { firstMembers, loadClanNames } from './clanNames.ts';
import { openMarks, recordingOf } from './marks.ts';

const NO_CALL = (): void => undefined;

/** Part of the recording in which nobody may be there yet. */
const START_MS = 10_000;
/** The loading card waits at most this long for the recorder (ms). */
const WAIT_MS = 2000;

/** Values that change with every picture. */
export interface LiveValues {
  /** Drawn pictures per second, and those on the screen with the made ones between them. */
  fps: number;
  shownFps: number;
  /** Camera, in the space of the renderer. */
  position: Vec3;
  /** Direction of the camera, a unit vector in the space of the renderer. */
  direction: Vec3;
  /** Rows of the present moment. */
  players: number;
  entities: number;
  /** Time of day in the game (ms since midnight), or null when the demo does not have it. */
  dayMs: number | null;
  /** Size of the 3D picture in pixels, after the resolution of the settings. */
  picture: { width: number; height: number };
}

const NO_TIME: TimeControls = {
  togglePlay: NO_CALL, skip: NO_CALL, step: NO_CALL, toStart: NO_CALL, toEnd: NO_CALL,
  faster: NO_CALL, slower: NO_CALL, setSpeed: NO_CALL, replaySlowly: NO_CALL, endSlowReplay: NO_CALL, slowReplay: false,
};

/** Name of a player at the current time. */
export function playerName(s: UiState, steamId: string): string {
  const live = s.active.get(steamId)?.components.player?.name;
  if (live) return live;
  return nameAt(observationsOf(s.players, steamId), s.currentMs);
}

export class ReplayUI {
  // Elements attached by the React tree via refs after mount.
  canvas!: HTMLCanvasElement;
  file!: HTMLInputElement;
  /** Camera choices of the page; set by the app before the first input. */
  camera!: CameraDirector;

  // Last chat seq published; the chat re-publishes only when this changes.
  private lastChatSeq = -1;
  /** Ends the wait of the loading card for the recorder. */
  private waiting: ReturnType<typeof setTimeout> | undefined;

  // Callbacks wired by the app layer after construction.
  onOpenFile: (file: File) => void = NO_CALL;
  onSelect: (entity: string | null) => void = NO_CALL;
  onExport: () => void = NO_CALL;
  onActivityExport: () => void = NO_CALL;
  /** Save the present picture of the scene as a file. */
  savePicture: () => void = NO_CALL;
  /** Tell the hand what a key, a button, or a menu wants. It decides about the mouse. */
  hand: (input: HandInput) => void = NO_CALL;
  /** Everything about the time of the demo. */
  time: TimeControls = NO_TIME;
  /** Go to a time, a player, or a place. `back` returns to the place before. */
  jump: (target: JumpTarget) => void = NO_CALL;
  back: () => void = NO_CALL;
  /** The user flies off by himself. A jump that still waits for its picture then leaves
   * the camera alone. */
  keepCamera: () => void = NO_CALL;
  /** `whole`: the scene is back at its defaults, so every value counts as changed. */
  onSettings: (settings: ViewerSettings, whole?: boolean) => void = NO_CALL;
  /** Put the free camera at a position. */
  onCameraPosition: (position: Vec3) => void = NO_CALL;
  /** Middle of the most explosions of the last seconds, in the space of the renderer, or null. */
  explosions: () => Vec3 | null = () => null;
  /** An open place of the free camera from where one sees a point. */
  overlook: (point: Vec3) => CameraPose = position => ({ position, direction: [0, 0, -1] });
  /** Show the buttons at the top for a moment, also without a movement of the mouse. */
  showButtons: () => void = NO_CALL;
  /** The ground of the demo is on its way, so the picture still stands in the air. */
  awaitsGround: () => boolean = () => false;
  /** Values that change with every picture; components read them when they need them. */
  live: () => LiveValues = () => ({ fps: 0, shownFps: 0, position: [0, 0, 0], direction: [0, 0, -1], players: 0, entities: 0, dayMs: null, picture: { width: 0, height: 0 } });
  /** The first picture of a demo is there. */
  onStart: (recorderId: string | null) => void = NO_CALL;

  /** Settings before the slider moved that is on its way now. */
  private slideFrom: ViewerSettings | null = null;
  /** The page shows settings that are not stored yet. */
  private unsaved = false;
  private onDispose?: () => void;
  private disposed = false;

  constructor(onDispose?: () => void) {
    update(state => { Object.assign(state, initialUiState(), { settings: loadSettings(), clanNames: loadClanNames() }); });
    this.onDispose = onDispose;
  }

  /** Tear down the view. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    // The window can close during a drag.
    this.saveSettings();
    clearTimeout(this.waiting);
    this.onDispose?.();
    update(state => { Object.assign(state, initialUiState()); });
  }

  setPrefabName(resolver: (prefabId: number) => string | null): void {
    update(s => { s.prefabName = resolver; });
  }

  // ---------------------- demo info ----------------------

  setManifest(manifest: Manifest, fileName?: string): void {
    let file = fileName || 'unnamed';
    if (!/\.(rustreplay|rustpack|dem)$/i.test(file)) file += '.rustreplay';
    setClanRecorder(manifest.demo.recorderId);
    openMarks(recordingOf(manifest, file));
    update(s => {
      s.manifest = manifest;
      s.recorderId = manifest.demo.recorderId;
      s.durationMs = manifest.durationMs;
      s.fileName = file;
      s.warnings = [];
      // A new manifest re-evaluates the export availability gate.
      s.exportActivityUnavailable = exportUnavailable(s.phase);
    });
  }

  setPlayers(players: PlayerCatalog): void {
    const kinds = new Map<string, RosterKind>();
    for (const player of players.players) kinds.set(player.steamId, identityKind(player.steamId, player.observations));
    update(s => {
      s.players = players;
      s.kinds = kinds;
    });
  }

  addActivity(rows: readonly ActivityEvent[], complete: boolean): void {
    update(s => {
      if (rows.length > 0) s.activity = [...s.activity, ...rows];
      s.reading = !complete;
    });
  }

  setOverview(overview: DemoOverview): void { update(s => { s.overview = overview; }); }

  // ---------------------- status ----------------------

  setPhase(phase: Phase, reason = ''): void {
    update(s => {
      s.phase = phase;
      s.statusMessage = reason || phaseMessage(phase);
      s.exportActivityUnavailable = exportUnavailable(phase) || !s.manifest;
    });
  }

  /** Show a short message above the play bar. */
  say(text: string, kind: MessageKind = 'answer'): void {
    if (kind === 'error' || !getSnapshot().uiHidden) say(text, kind);
  }

  /** Copy a value. When the clipboard is blocked, the message shows the value. */
  copy(what: string, value: string): void {
    void navigator.clipboard.writeText(value).then(() => this.say(`${what} copied.`), () => this.say(`${what}: ${value}`));
  }

  setLogStatus(message: string): void { this.say(message); }

  setActivityExportBusy(busy: boolean): void {
    update(s => { s.exportActivityBusy = busy; });
  }

  setWarnings(messages: readonly string[]): void {
    const prev = getSnapshot().warnings;
    if (prev.length === messages.length && prev.every((w, i) => w === messages[i])) return;
    update(s => { s.warnings = [...messages]; });
  }

  // ---------------------- playback ----------------------

  setPlaying(playing: boolean): void { update(s => { s.playing = playing; }); }

  setSpeed(speed: number, slowReplay = false): void { update(s => { s.speed = speed; s.slowReplay = slowReplay; }); }

  /** The demo jumps to this time. The timeline and the clock show it at once. */
  setTarget(tMs: number): void { update(s => { s.targetMs = tMs; }); }

  show(snapshot: Snapshot, duration: number): void {
    const active = activePlayers(snapshot);
    const chatSeq = snapshot.chat.at(-1)?.seq ?? -1;
    update(s => {
      s.snapshot = snapshot;
      s.active = active;
      s.currentMs = snapshot.tMs;
      s.durationMs = duration;
      if (s.phase !== 'seeking') s.targetMs = null;
      if (chatSeq !== this.lastChatSeq) { s.chat = snapshot.chat; this.lastChatSeq = chatSeq; }
      const recorder = s.recorderId === null ? undefined : active.get(s.recorderId);
      s.recorderClan = realClanId(recorder?.components.affiliation?.clanId) ?? s.recorderClan;
      s.clanFirst = firstMembers(s.clanFirst, s);
      if (active.size > 0 || snapshot.tMs >= START_MS) s.starting = false;
      if ((s.recorderId === null || recorder) && !this.awaitsGround()) s.pictured = true;
    });
    if (!getSnapshot().pictured) this.waiting ??= setTimeout(() => { update(s => { s.pictured = true; }); }, WAIT_MS);
    const { manifest, startedFile, fileName, recorderId } = getSnapshot();
    if (manifest && startedFile !== fileName) {
      update(s => { s.startedFile = fileName; });
      this.onStart(recorderId);
      update(s => { s.starting = active.size === 0 && snapshot.tMs < START_MS; });
    }
  }

  // ---------------------- players ----------------------

  selectedEntity(): string | null {
    const s = getSnapshot();
    return s.selectedSteamId ? s.active.get(s.selectedSteamId)?.entity ?? null : null;
  }

  /** Steam ID of the player who owns a live entity. */
  steamIdOf(entity: string | null): string | null {
    if (entity === null) return null;
    for (const [steamId, row] of getSnapshot().active) if (row.entity === entity) return steamId;
    return null;
  }

  /** Open the card of a player, or close it with null. The camera stays. */
  select(steamId: string | null): void {
    update(s => {
      s.selectedSteamId = steamId;
      if (steamId === null) s.tip = null;
    });
    this.onSelect(this.selectedEntity());
  }

  openMenu(menu: OpenMenu): void {
    update(s => { s.menu = menu; s.tip = null; });
    this.hand({ type: 'menuOpened' });
  }

  /** `keepCursor`: the chosen entry opened something that needs the arrow. */
  closeMenu(keepCursor = false): void {
    if (!getSnapshot().menu) return;
    update(s => { s.menu = null; });
    this.hand({ type: 'menuClosed', keepCursor });
  }

  // ---------------------- camera state ----------------------

  setCameraMode(mode: CameraMode, targetSteamId: string | null): void {
    update(s => {
      const watched = s.mode === 'free' ? null : s.targetSteamId;
      s.mode = mode;
      s.targetSteamId = targetSteamId ?? s.targetSteamId;
      // The card of the watched player goes along with the camera.
      if (watched !== null && s.selectedSteamId === watched) s.selectedSteamId = s.targetSteamId;
      s.targetWaiting = false;
      s.starting = false;
    });
  }

  setTargetWaiting(waiting: boolean): void {
    if (getSnapshot().targetWaiting !== waiting) update(s => { s.targetWaiting = waiting; });
  }

  /** Go to a place, counted as the game does. The renderer turns X around. */
  goToPlace([x, y, z]: Vec3): void {
    this.jump({ pose: { position: [-x, y, z], direction: this.live().direction } });
  }

  // ---------------------- settings ----------------------

  private applySettings(settings: ViewerSettings, save = true): void {
    if (settings === getSnapshot().settings) return;
    update(s => { s.settings = settings; });
    this.onSettings(settings);
    this.unsaved = true;
    if (save) this.saveSettings();
  }

  private saveSettings(): void {
    if (!this.unsaved) return;
    this.unsaved = false;
    saveSettings(getSnapshot().settings);
  }

  /** Change the settings in one step that Undo takes back. `what` names it. */
  changeSettings(settings: ViewerSettings, what: string): void {
    const before = getSnapshot().settings;
    if (sameValue(before, settings)) return;
    this.applySettings(settings);
    undo.set({ steps: addStep(undo.get().steps, { what, before, after: settings }) });
  }

  /** Give a row a value. A value that does not fit is ignored. */
  setSetting(row: SettingRow, value: RowValue): void {
    const fit = fitValue(row, value);
    if (fit !== null) this.changeSettings(row.set(getSnapshot().settings, fit), `${row.label} ${valueText(row, fit)}`);
  }

  /** A slider is on its way. The picture follows it; `endSlide` stores where it stops. */
  slideSetting(row: SettingRow, value: number): void {
    const { settings } = getSnapshot(), fit = fitValue(row, value);
    if (fit === null || fit === row.get(settings)) return;
    this.slideFrom ??= settings;
    this.applySettings(row.set(settings, fit), false);
  }

  /** `byKey`: the arrow keys moved it, so the next steps belong to this one. */
  endSlide(row: SettingRow, byKey = false): void {
    const before = this.slideFrom, { settings } = getSnapshot();
    if (!before) return;
    this.slideFrom = null;
    this.saveSettings();
    const keyed = byKey ? { id: row.id, atMs: performance.now() } : undefined;
    undo.set({ steps: addStep(undo.get().steps, { what: `${row.label} ${valueText(row, row.get(settings))}`, before, after: settings, keyed }) });
  }

  /** Put rows back to their standard. `what` names it for Undo. */
  resetRows(rows: readonly SettingRow[], what: string): void { this.changeSettings(rows.reduce(resetRow, getSnapshot().settings), what); }

  resetSettings(): void { this.changeSettings(defaultSettings(), 'Reset all'); }

  /** Take back the last change of a row, a preset, or a reset. */
  undo(): void {
    const { steps } = undo.get(), last = steps.at(-1);
    if (!last) return;
    undo.set({ steps: steps.slice(0, -1) });
    this.applySettings(takeBack(getSnapshot().settings, last));
    this.say(`Undone: ${last.what}`);
  }

  // Keys and buttons outside of the settings. Undo does not count them.

  /** Give the row `id` a value, for example `volume`, `seconds`, or `oneList`. */
  private setById(id: string, value: RowValue): void {
    const row = settingRow(id), fit = fitValue(row, value);
    if (fit !== null) this.applySettings(row.set(getSnapshot().settings, fit));
  }

  setNumber(key: 'volume' | 'flySpeed', value: number): void { this.setById(key, value); }

  setFlag(key: 'seconds' | 'oneList', on: boolean): void { this.setById(key, on); }

  /** Sound off, or on again. Returns true when there is sound now. `asStep`: the button
   * stands in the settings, so Undo takes it back. */
  toggleSound(asStep = false): boolean {
    const { settings } = getSnapshot(), on = !settings.sound || settings.volume === 0;
    // At volume 0 the button alone would change nothing that one hears.
    const next = { ...settings, sound: on, volume: settings.volume || defaultSettings().volume };
    if (asStep) this.changeSettings(next, on ? 'Sound on' : 'Sound off');
    else this.applySettings(next);
    return on;
  }

  /** Hide all information about players, or show again what was there. Returns true when it shows. */
  toggleInfo(): boolean {
    const { settings } = getSnapshot();
    this.applySettings({ ...settings, infoHidden: !settings.infoHidden });
    return settings.infoHidden;
  }

  /** The next level of `Through walls`, and the first after the last. Returns its name. */
  nextWalls(): string {
    const row = settingRow('walls'), now = row.get(getSnapshot().settings);
    this.setById('walls', nextLevel(row, now, 1) ?? 'off');
    return valueText(row, row.get(getSnapshot().settings));
  }

  /** Show where players look, or stop that. Returns true when it shows. */
  toggleLookLines(): boolean {
    const { settings } = getSnapshot(), lookLines = !settings.view.lookLines;
    this.applySettings({ ...settings, view: { ...settings.view, lookLines } });
    return lookLines;
  }

  /** The files of the installed game are there or not. */
  setGameFiles(there: boolean): void { update(s => { s.gameFiles = there; }); }

  // ---------------------- reset ----------------------

  /** Forget the replay. Settings and the layout of the page stay. */
  reset(): void {
    this.hand({ type: 'demo' });
    const { phase, prefabName, settings, clanNames, gameFiles } = getSnapshot();
    update(s => { Object.assign(s, initialUiState(), { phase, prefabName, settings, clanNames, gameFiles }); });
    clearTimeout(this.waiting);
    this.waiting = undefined;
    this.lastChatSeq = -1;
    resetPanels();
    openMarks(null);
    // The scene starts every replay with its defaults.
    this.onSettings(settings, true);
  }
}
