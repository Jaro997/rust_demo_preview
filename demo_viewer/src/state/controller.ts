// Testable playback controller: clock/transitions, presentation, selection,
// follow, and log exports (DOM/scene injected). The clock rules live in playback.ts,
// and what the keys do with them in timeControls.ts.
import { timeLabel, type DownloadHost } from '../utils.ts';
import type { ReplayInput } from '../replay/source.ts';
import type { ReplayClientEvent } from '../replay/replayClient.ts';
import type { ActivityEvent, AdvanceDelta, DecorPlacement, EarlyEntity, EntityLook, Manifest, PlayerCatalog, Snapshot, TerrainData } from '../replay/types.ts';
import type { SceneWarning } from '../scene/worldObjects.ts';
import { LogExport, type ExportWorker } from '../replay/logExport.ts';
import { DEFAULT_SPEED, PlaybackState, SLOW_REPLAY_MS, SLOW_REPLAY_SPEED, SPEED_PRESETS, type Phase } from './playback.ts';
import { SnapshotStage } from './snapshotStage.ts';
import type { SoundSurface } from '../audio/replaySound.ts';

type BenchmarkEvent = 'stall' | 'advance' | 'seek' | 'ready' | 'ended' | 'frame';

/** UI refresh interval (ms); forced presents bypass it. */
const UI_REFRESH_MS = 250;
/** Warning refresh interval (ms). */
const WARNING_REFRESH_MS = 1000;
/** The clock stops when a state is late by this much (ms). It goes on through shorter
 * waits: the next state then reaches further, so no event and no time is lost. */
const STALL_MS = 350;
/** One frame counts as at most this much waiting (ms). A slow page keeps an answer that
 * has long come from being read, and that is no reason to stop the clock. */
const FRAME_WAIT_MS = 60;
/** Frames per benchmark pacing line. */
const FRAME_LOG_BATCH = 30;
/** Delay before benchmark autoplay (ms). */
const AUTOPLAY_DELAY_MS = 100;
/** One frame of the keys , and . (ms). */
const FRAME_STEP_MS = 33;
const HIDDEN_PAUSE = 'Paused while the window was hidden.';

/** ReplayClient-shaped transport (fake-substitutable in tests). */
export interface PlaybackClient {
  readonly gate: { readonly generation: number };
  subscribe(listener: (event: ReplayClientEvent) => void): () => void;
  setTimingEnabled(enabled: boolean): void;
  open(file: ReplayInput): void;
  seek(tMs: number): void;
  advance(tMs: number, afterSeq: number, speed?: number): void;
  close(): void;
}

/** The UI surface the controller drives (mirrors the ReplayUI facade). */
export interface ViewSurface {
  setPhase(phase: Phase, reason?: string): void;
  setPlaying(playing: boolean): void;
  setLogStatus(message: string): void;
  setActivityExportBusy(busy: boolean): void;
  reset(): void;
  /** Show the playback rate. `slowReplay` tells that the slow replay chose it. */
  setSpeed(value: number, slowReplay: boolean): void;
  /** The demo jumps to this time, and its picture is not there yet. */
  setTarget(tMs: number): void;
  show(snapshot: Snapshot, duration: number): void;
  setWarnings(messages: readonly string[]): void;
  setManifest(manifest: Manifest, fileName?: string): void;
  setPlayers(players: PlayerCatalog): void;
  /** Add player events of the open demo. `complete` tells that no more follow. */
  addActivity(rows: readonly ActivityEvent[], complete: boolean): void;
  selectedEntity(): string | null;
}

/** The scene surface the controller pushes state to. */
export interface SceneSurface {
  readonly warnings: readonly SceneWarning[];
  setTerrain(data: TerrainData | null): Promise<void>;
  expectTerrain(): void;
  setDecor(placements: readonly DecorPlacement[] | null): void;
  setMapSeed(seed: number | null): void;
  prepareModels(looks: readonly EntityLook[]): void;
  addEarlyBases(rows: readonly EarlyEntity[]): void;
  reset(): void;
  update(dtSeconds: number): void;
  /** The same in pieces. Each one tells the name of the next. */
  work(dtSeconds: number): Iterable<string>;
  dispose(): void;
  setSnapshot(snapshot: Snapshot): void;
  applyDelta(delta: AdvanceDelta, poseMs?: number): void;
  movePoses(poseMs: number): void;
  setSelection(entity: string | null): void;
}

export interface ViewerControllerDeps {
  state: PlaybackState;
  view: ViewSurface;
  scene: SceneSurface;
  sound?: SoundSurface;
  clientFactory: () => PlaybackClient;
  exportWorkerFactory: () => ExportWorker;
  download: DownloadHost;
  defer: (callback: () => void, ms: number) => void;
  /** Moves the camera with its player. Runs after the poses and before the picture. */
  moveCamera?: () => void;
  /** Start playing as soon as a replay is ready. */
  autoplay?: boolean;
  /** Playback benchmark mode: logs frame pacing and worker timing. */
  benchmark?: boolean;
  /** Playback rate to keep during the benchmark. Validated by the entry point. */
  benchmarkSpeed?: number;
  /** Start playback automatically when the replay is ready. */
  benchmarkAutoplay?: boolean;
}

/** The drawn movements are this far behind the clock (ms), so that the state for a
 * frame is already there. A late state holds the picture once and makes the delay as
 * long as it was late, so the picture goes on from there without a jump. */
const MIN_POSE_LAG_MS = 30, MAX_POSE_LAG_MS = 200;
/** The delay shrinks by this much per millisecond while all states come in time. */
const LAG_DECAY = 0.004;

const readingUpTo = (tMs: number): string => `Reading the demo up to ${timeLabel(tMs)}`;

function formatWarning(warning: SceneWarning): string {
  return `${warning.code}: ${warning.message}${warning.count && warning.count > 1 ? ` (${warning.count})` : ''}`;
}

export class ViewerController {
  readonly state: PlaybackState;
  readonly log: LogExport;

  private readonly view: ViewSurface;
  private readonly scene: SceneSurface;
  private readonly sound: SoundSurface | undefined;
  private readonly clientFactory: () => PlaybackClient;
  private readonly defer: (callback: () => void, ms: number) => void;
  private readonly download: DownloadHost;
  private readonly moveCamera: () => void;
  private readonly autoplay: boolean;
  private readonly benchmark: boolean;
  private readonly benchmarkAutoplay: boolean;
  private readonly speedAfterReset: number;

  private client: PlaybackClient | undefined;
  private unwatch: (() => void) | undefined;
  /** Client generation at the last request, re-verified around awaits. */
  private gateGeneration = 0;
  private session = 0;
  /** Time where the open replay starts, and if it plays then. */
  private startMs = 0;
  private startPlaying = false;
  private fileBlob: ReplayInput | undefined;
  /** Waits for the first picture of the running jump. */
  private onArrival: (() => void) | null = null;
  /** Terrain changes run one after another, in the order of their arrival. */
  private terrainReady: Promise<void> = Promise.resolve();
  private readonly stage = new SnapshotStage();
  private poseMs = 0;
  private poseLagMs = MIN_POSE_LAG_MS;
  private poseReal = 0;
  private presentationPending = false;
  private forcePresentation = false;
  /** Entity key last pushed to the scene; the store is the selection source. */
  private sceneSelection: string | null = null;
  private lastUI = -Infinity;
  private lastWarnings = 0;
  private lastFrame = 0;
  private benchmarkFrames = 0;
  private benchmarkFrameMs = 0;

  constructor(deps: ViewerControllerDeps) {
    this.state = deps.state;
    this.view = deps.view;
    this.scene = deps.scene;
    this.sound = deps.sound;
    this.clientFactory = deps.clientFactory;
    this.defer = deps.defer;
    this.download = deps.download;
    this.moveCamera = deps.moveCamera ?? (() => undefined);
    this.autoplay = deps.autoplay ?? false;
    this.benchmark = deps.benchmark ?? false;
    this.benchmarkAutoplay = deps.benchmarkAutoplay ?? false;
    const benchmarkSpeed = this.benchmark ? deps.benchmarkSpeed : undefined;
    this.speedAfterReset = benchmarkSpeed ?? DEFAULT_SPEED;
    this.state.speed = this.speedAfterReset;
    this.lastFrame = this.state.time();
    this.log = new LogExport({
      view: deps.view,
      download: deps.download,
      workerFactory: deps.exportWorkerFactory,
      session: () => this.session,
      file: () => this.fileBlob,
      duration: () => this.state.duration,
    });
    this.setPhase('open');
  }

  private get snapshot(): Omit<Snapshot, 'entities'> | undefined { return this.stage.snapshot; }

  /** Players and all rows of the present moment. */
  get moment(): SnapshotStage['moment'] { return this.stage.moment; }

  /** Time that the next step or jump starts from: the target of a running request, or the
   * time of the picture. */
  get cursorMs(): number { return this.state.pending ? this.state.lastTarget : this.snapshot?.tMs ?? 0; }

  // ---------------------- file lifecycle ----------------------

  /** Number of files that were opened so far. */
  get opened(): number { return this.session; }

  /** Change how a file starts that is still loading. */
  setStart({ startMs, play }: { startMs?: number; play?: boolean }): void {
    if (this.snapshot) {
      // The file is there, and only the picture of its start is missing.
      if (play !== undefined) { if (play) this.resume(); else this.pause(); }
      if (startMs !== undefined) this.seek(startMs);
      return;
    }
    this.startMs = startMs ?? this.startMs;
    this.startPlaying = play ?? this.startPlaying;
  }

  /** Open a replay and play it, from `startMs` when it is given. */
  openFile(file: ReplayInput, startMs = 0): void {
    this.stopClient();
    this.log.invalidate();
    this.scene.reset();
    this.sound?.reset();
    this.view.reset();
    this.applyResetSpeed();
    this.clearState();
    this.fileBlob = file;
    this.startMs = startMs;
    this.startPlaying = this.autoplay;
    this.session++;
    const client = this.clientFactory();
    this.client = client;
    client.setTimingEnabled(this.benchmark);
    this.watch(client, this.session);
    this.setPhase('loading', startMs > 0 ? readingUpTo(startMs) : '');
    this.begin('open', 0);
  }

  fail(message: string): void {
    this.clearState();
    this.log.invalidate();
    this.download.revoke();
    this.view.reset();
    this.applyResetSpeed();
    this.setPhase('error', message);
    this.stopClient();
    this.scene.reset();
    this.sound?.reset();
  }

  dispose(): void {
    this.state.disposed = true;
    this.state.playing = false;
    this.stopClient();
    this.log.invalidate();
    this.clearState();
    this.sound?.dispose();
    this.scene.dispose();
  }

  /** view.reset() restores the default rate; re-assert the effective rate. */
  private applyResetSpeed(): void {
    this.state.speed = this.speedAfterReset;
    this.view.setSpeed(this.speedAfterReset, false);
  }

  // ---------------------- playback ----------------------

  togglePlay(): void {
    if (this.state.playing) this.pause();
    else this.resume();
  }

  pause(reason = ''): void {
    if (this.state.pendingKind === 'seek') {
      this.playAfterJump(false, reason);
      this.sound?.frame(this.poseMs, false, this.state.speed);
      return;
    }
    if (!this.state.playing && this.state.phase !== 'buffering') {
      // A hidden tab must not replace the loading overlay with "paused".
      if (this.state.phase === 'ready' || this.state.phase === 'paused' || this.state.phase === 'ended') this.setPhase(this.state.phase === 'ended' ? 'ended' : 'paused', reason);
      return;
    }
    // A pending 'advance' is not canceled: its reply lands both sides together.
    this.state.playing = false;
    this.state.pauseReason = reason;
    this.state.anchorReplay = this.snapshot?.tMs ?? 0;
    this.setPhase('paused', reason);
    // A hidden tab gets no more pictures that would tell it.
    this.sound?.frame(this.poseMs, false, this.state.speed);
    this.present(true);
  }

  resume(): void {
    if (!this.snapshot || this.state.duration === 0) return;
    if (this.state.pendingKind === 'seek') {
      this.playAfterJump(true);
      return;
    }
    this.state.playing = true;
    this.state.pauseReason = '';
    if (this.state.phase === 'ended' || this.snapshot.tMs >= this.state.duration) {
      this.goTo(0);
      return;
    }
    this.state.anchorClock(this.snapshot.tMs);
    this.setPhase('playing');
  }

  /** A jump always arrives. Play and pause only choose what happens at its target. */
  private playAfterJump(playing: boolean, pauseReason = ''): void {
    this.state.playing = playing;
    this.state.pauseReason = pauseReason;
    this.view.setPlaying(playing);
  }

  /** Jump to a time. `then` runs with the first picture of it, before it is drawn, unless
   * a newer jump comes first. */
  seek(tMs: number, then: (() => void) | null = null): void {
    this.endSlowReplay();
    this.goTo(tMs, then);
  }

  private goTo(tMs: number, then: (() => void) | null = null): void {
    if (!this.client || !this.snapshot) return;
    const target = this.state.clampTarget(tMs);
    this.onArrival = then;
    this.view.setTarget(target);
    // The card of a demo that starts at a raid stays until the first picture is there.
    if (this.state.phase === 'loading') this.setPhase('loading', readingUpTo(target));
    else this.setPhase('seeking');
    this.begin('seek', target);
  }

  /** Go forward or back. A held key waits for the picture of its last step, so it cannot
   * run away. False when nothing moved. */
  skip(ms: number, held: boolean): boolean {
    const from = this.cursorMs, target = this.state.clampTarget(from + ms);
    if (!this.snapshot || (held && this.state.pending) || target === from) return false;
    this.seek(target);
    return true;
  }

  /** The keys , and . always go one frame, and a demo that plays stops for it. They also
   * work inside the slow replay. False when nothing moved. */
  step(direction: 1 | -1, held: boolean): boolean {
    if (!this.snapshot) return false;
    // While a demo plays, the picture is a little behind the rows, and the step goes on from the picture.
    const reached = this.cursorMs, from = this.state.playing ? Math.min(reached, Math.round(this.poseMs)) : reached;
    if (this.state.playing) this.pause();
    const wanted = this.state.clampTarget(from + direction * FRAME_STEP_MS);
    const target = Math.min(wanted, this.state.slowReplay?.untilMs ?? wanted);
    if ((held && this.state.pending) || target === from) return false;
    if (target < reached) this.goTo(target);
    else {
      this.onArrival = null;
      if (this.state.phase === 'seeking') this.view.setTarget(target);
      this.begin('advance', target);
    }
    return true;
  }

  /** Change the playback rate, keeping the clock position at the change. It also ends the
   * slow replay. */
  setSpeed(next: number): void {
    if (!SPEED_PRESETS.includes(next)) return;
    this.state.slowReplay = null;
    this.changeSpeed(next);
  }

  private changeSpeed(next: number): void {
    const now = this.state.time();
    if (this.state.playing && this.snapshot && this.state.phase === 'playing') {
      this.state.anchorReplay = Math.min(this.state.duration, Math.max(this.snapshot.tMs, this.state.clockPosition(now)));
    } else this.state.anchorReplay = this.snapshot?.tMs ?? 0;
    this.state.anchorReal = now;
    this.state.speed = next;
    this.view.setSpeed(next, this.state.slowReplay !== null);
  }

  /** Play the last seconds slowly up to this moment. While that runs, the same seconds
   * begin again. False at the start of the demo. */
  replaySlowly(): boolean {
    const untilMs = this.cursorMs;
    if (!this.snapshot || (!this.state.slowReplay && untilMs === 0)) return false;
    if (!this.state.slowReplay) {
      this.state.slowReplay = { fromMs: Math.max(0, untilMs - SLOW_REPLAY_MS), untilMs, speed: this.state.speed, playing: this.state.playing };
      this.changeSpeed(SLOW_REPLAY_SPEED);
    }
    this.state.playing = true;
    this.state.pauseReason = '';
    this.goTo(this.state.slowReplay!.fromMs);
    return true;
  }

  /** The speed from before the slow replay is back at once. */
  endSlowReplay(): void {
    if (this.state.slowReplay) this.setSpeed(this.state.slowReplay.speed);
  }

  // ---------------------- selection ----------------------

  /** Mark the selected player. The camera stays where it is. */
  onSelect(entity: string | null): void {
    this.scene.setSelection(entity);
    this.sceneSelection = entity;
    this.present(true);
  }

  // ---------------------- global events ----------------------

  /** A hidden window pauses the demo, and says so when it is back. */
  onVisibility(hidden: boolean): void {
    if (hidden) {
      if (this.state.playing) this.pause(HIDDEN_PAUSE);
    } else if (!this.state.playing && this.state.pauseReason === HIDDEN_PAUSE) {
      this.state.pauseReason = '';
      this.view.setLogStatus(HIDDEN_PAUSE);
    }
  }

  // ---------------------- frame loop ----------------------

  frame(now: number): void {
    if (this.state.disposed) return;
    this.scene.update(this.advance(now));
    this.hear();
  }

  /** The same work in pieces, so that something else can happen in between. Each piece tells
   * the name of the next one. */
  *work(now: number): Generator<string, void> {
    if (this.state.disposed) return;
    yield* this.scene.work(this.advance(now));
    yield 'sound';
    this.hear();
  }

  /** Bring the replay and the camera to this moment. Returns the seconds since the last one. */
  private advance(now: number): number {
    this.flushPresentation(now);
    const raw = now - this.lastFrame;
    const dt = Math.max(0, Math.min(raw / 1000, 0.1));
    this.lastFrame = now;
    if (this.benchmark && this.snapshot) {
      this.benchmarkFrames++;
      this.benchmarkFrameMs += raw;
      if (this.benchmarkFrames >= FRAME_LOG_BATCH) {
        this.logBenchmark('frame', { frames: this.benchmarkFrames, avgMs: Math.round(this.benchmarkFrameMs / this.benchmarkFrames) });
        this.benchmarkFrames = 0;
        this.benchmarkFrameMs = 0;
      }
    }
    if (this.state.playing && this.snapshot) {
      if (this.state.pending) {
        this.state.waitedMs += Math.min(raw, FRAME_WAIT_MS);
        if (this.state.phase === 'playing' && this.state.waitedMs > STALL_MS) {
          this.state.anchorReplay = this.snapshot.tMs;
          this.state.anchorReal = now;
          this.setPhase('buffering');
          this.logBenchmark('stall', { kind: this.state.pendingKind ?? null, tMs: this.snapshot.tMs, target: this.state.lastTarget });
        }
      } else if (this.state.phase === 'playing' || this.state.phase === 'buffering') {
        const target = this.state.clockTarget(now);
        if (target > this.snapshot.tMs) this.begin('advance', target);
      }
      if (this.snapshot.tMs >= this.state.duration && this.state.playing) this.finishPlayback();
    }
    this.moveCamera();
    return dt;
  }

  private hear(): void {
    // The picture stands while data is late, but the sounds go on, as in the game.
    const { playing, phase } = this.state;
    this.sound?.frame(this.poseMs, playing && (phase === 'playing' || phase === 'buffering'), this.state.speed);
  }

  // ---------------------- internal: transport ----------------------

  private watch(client: PlaybackClient, currentSession: number): void {
    this.unwatch = client.subscribe((event) => this.onClientEvent(event, currentSession));
  }

  private stopClient(): void {
    this.unwatch?.();
    this.unwatch = undefined;
    this.client?.close();
    this.client = undefined;
  }

  private onClientEvent(event: ReplayClientEvent, currentSession: number): void {
    if (currentSession !== this.session) return;
    switch (event.type) {
      case 'error': this.fail(event.message); return;
      case 'ready': void this.onReady(event, currentSession); return;
      case 'snapshot':
      case 'advance': this.onPlaybackReply(event); return;
      case 'looks': this.scene.prepareModels(event.looks); return;
      case 'early-bases': this.scene.addEarlyBases(event.rows); return;
      case 'activity-rows': this.view.addActivity(event.rows, event.complete); return;
      case 'terrain': void this.onLateTerrain(event, currentSession); return;
      case 'details':
        this.view.setManifest(event.manifest, this.fileBlob?.name);
        this.view.setPlayers(event.players);
        return;
    }
  }

  /** Show the terrain of a live demo, which plays without it until then. */
  private async onLateTerrain(event: Extract<ReplayClientEvent, { type: 'terrain' }>, currentSession: number): Promise<void> {
    try {
      await this.applyTerrain(event.terrain, currentSession);
      if (currentSession === this.session) this.scene.setDecor(event.decor);
    } catch (error) {
      if (currentSession === this.session) this.view.setLogStatus(`Terrain could not load: ${String(error)}`);
    }
  }

  private applyTerrain(terrain: TerrainData | null, currentSession: number): Promise<void> {
    const applied = this.terrainReady.then(() => {
      if (currentSession !== this.session) return;
      this.sound?.setGround(terrain?.ground ?? null);
      return this.scene.setTerrain(terrain);
    });
    this.terrainReady = applied.catch(() => undefined);
    return applied;
  }

  private async onReady(event: Extract<ReplayClientEvent, { type: 'ready' }>, currentSession: number): Promise<void> {
    // A new file or a request started before this open supersedes it; applying
    // it would clobber the newer state.
    if (currentSession !== this.session || this.client?.gate.generation !== this.gateGeneration) return;
    this.state.duration = event.manifest.durationMs;
    this.view.setManifest(event.manifest, this.fileBlob?.name);
    if (this.startMs > 0) this.view.setTarget(this.state.clampTarget(this.startMs));
    this.view.setPlayers(event.players);
    // A log export reads the open session instead of sending the demo again.
    if (event.session !== undefined && this.fileBlob) this.fileBlob = { name: this.fileBlob.name, session: event.session };
    try {
      await this.applyTerrain(event.terrain, currentSession);
    } catch (error) {
      if (currentSession === this.session) this.fail(`Terrain could not load: ${String(error)}`);
      return;
    }
    if (currentSession !== this.session || this.client?.gate.generation !== this.gateGeneration) return;
    if (event.session !== undefined && event.terrain === null && event.manifest.terrain !== null) this.scene.expectTerrain();
    this.scene.setMapSeed(event.manifest.map.seed);
    this.scene.setDecor(event.manifest.decor);
    this.sound?.open(event.session ?? null);
    this.stage.applyFull(event.snapshot);
    this.state.settle();
    this.state.anchorClock(event.snapshot.tMs);
    // The first picture of a demo that starts later is that of its start, not that of 0:00.
    if (this.startMs > 0) this.goTo(this.startMs);
    else {
      this.present(true);
      this.setPhase('ready');
    }
    this.logBenchmark('ready', { durationMs: this.state.duration });
    if (this.startPlaying && !this.benchmark) this.resume();
    if (this.benchmark && this.benchmarkAutoplay) {
      this.defer(() => {
        if (this.state.phase === 'ready' && !this.state.playing) this.resume();
      }, AUTOPLAY_DELAY_MS);
    }
  }

  private onPlaybackReply(event: Extract<ReplayClientEvent, { type: 'snapshot' | 'advance' }>): void {
    const wasBuffering = this.state.phase === 'buffering', kind = this.state.pendingKind;
    this.state.settle();
    if (event.type === 'snapshot') {
      this.stage.applyFull(event.snapshot);
      this.finishSlowReplay(event.snapshot.tMs);
      this.logBenchmark('seek', { tMs: event.snapshot.tMs, latency: Math.round(this.state.time() - this.state.requestReal), timing: event.timing });
      if (this.state.playing) {
        if (event.snapshot.tMs >= this.state.duration) {
          this.finishPlayback();
        } else {
          this.state.anchorClock(event.snapshot.tMs);
          this.setPhase('playing');
        }
      } else this.setPhase(event.snapshot.tMs >= this.state.duration ? 'ended' : 'paused');
    } else {
      this.stage.applyDelta(event.delta);
      this.finishSlowReplay(event.delta.tMs);
      this.logBenchmark('advance', {
        tMs: event.delta.tMs,
        latency: Math.round(this.state.time() - this.state.requestReal),
        changed: event.delta.changed.length,
        removed: event.delta.removed.length,
        timing: event.timing,
      });
      if (event.delta.tMs >= this.state.duration) {
        this.finishPlayback();
      } else if (this.state.playing) {
        if (wasBuffering) {
          this.state.anchorClock(event.delta.tMs);
          this.setPhase('playing');
        } else this.setPhase('playing');
      } else this.setPhase('paused');
    }
    // Force a paused-state present when a pre-pause advance completes after pause.
    this.present(kind !== 'advance' || wasBuffering || !this.state.playing);
  }

  /** The slow replay is back at its moment, and so are the speed and the pause. */
  private finishSlowReplay(tMs: number): void {
    const { slowReplay } = this.state;
    if (!slowReplay || tMs < slowReplay.untilMs) return;
    if (!slowReplay.playing) this.state.playing = false;
    this.endSlowReplay();
    this.state.anchorClock(tMs);
  }

  private begin(kind: 'open' | 'seek' | 'advance', tMs: number): void {
    const client = this.client;
    if (!client) return;
    this.state.beginRequest(kind, tMs);
    if (kind === 'open') client.open(this.fileBlob!);
    else if (kind === 'seek') client.seek(tMs);
    else client.advance(tMs, this.snapshot?.afterSeq ?? -1, this.state.speed);
    this.gateGeneration = client.gate.generation;
  }

  // ---------------------- internal: snapshot state ----------------------

  private clearState(): void {
    this.state.clear();
    this.stage.clear();
    this.presentationPending = this.forcePresentation = false;
    this.poseMs = 0;
    this.onArrival = null;
    this.sceneSelection = null;
    this.lastUI = -Infinity;
    this.fileBlob = undefined;
  }

  private present(force: boolean): void {
    this.presentationPending = true;
    this.forcePresentation ||= force;
  }

  /** Time of the drawn movements. It follows the clock of this frame and not the
   * worker replies, which come at uneven times. */
  private poseTime(now: number, stateMs: number): number {
    const elapsed = Math.max(0, Math.min(now - this.poseReal, MAX_POSE_LAG_MS));
    this.poseReal = now;
    if (!this.state.playing || this.state.phase !== 'playing') return stateMs;
    const clock = this.state.clockPosition(now), late = Math.min((clock - stateMs) / this.state.speed, MAX_POSE_LAG_MS);
    this.poseLagMs = Math.max(late, MIN_POSE_LAG_MS, this.poseLagMs - elapsed * LAG_DECAY);
    const behind = clock - this.poseLagMs * this.state.speed;
    return Math.min(stateMs, Math.max(behind, this.poseMs));
  }

  /** Merge every received change before drawing. */
  private flushPresentation(now: number): void {
    if (!this.presentationPending) {
      if (!this.snapshot) return;
      const poseMs = this.poseTime(now, this.snapshot.tMs);
      if (poseMs !== this.poseMs) this.scene.movePoses(poseMs);
      this.poseMs = poseMs;
      return;
    }
    const force = this.forcePresentation;
    this.presentationPending = this.forcePresentation = false;
    const snapshot = this.snapshot;
    if (!snapshot) return;
    const update = this.stage.takeSceneUpdate();
    if (update?.kind === 'full') {
      this.poseMs = snapshot.tMs;
      this.scene.setSnapshot(update.snapshot);
      this.sound?.setSnapshot(update.snapshot);
    } else {
      this.poseMs = this.poseTime(now, snapshot.tMs);
      if (update) {
        this.scene.applyDelta(update.delta, this.poseMs);
        this.sound?.applyDelta(update.delta);
      } else this.scene.movePoses(this.poseMs);
    }
    if (force || now - this.lastUI >= UI_REFRESH_MS) {
      this.view.show(this.stage.pageSnapshot(snapshot), this.state.duration);
      this.lastUI = now;
    }
    if (update?.kind === 'full' && this.state.pendingKind !== 'seek') {
      const { onArrival } = this;
      this.onArrival = null;
      onArrival?.();
    }
    const selection = this.view.selectedEntity();
    if (selection !== this.sceneSelection) {
      this.sceneSelection = selection;
      this.scene.setSelection(selection);
    }
    if (force || now - this.lastWarnings > WARNING_REFRESH_MS) {
      this.lastWarnings = now;
      this.view.setWarnings(this.scene.warnings.map(formatWarning));
    }
  }

  private setPhase(next: Phase, reason = ''): void {
    if (!this.state.transition(next, reason)) return;
    this.view.setPhase(next, this.state.displayReason(next, reason));
    this.view.setPlaying(this.state.playing);
  }

  private finishPlayback(): void {
    // A restart seek is in flight: the cursor is about to leave the end.
    if (this.state.pendingKind === 'seek') return;
    this.state.playing = false;
    this.logBenchmark('ended', { tMs: this.state.duration });
    this.setPhase('ended');
  }

  private logBenchmark(event: BenchmarkEvent, data: Record<string, unknown> = {}): void {
    if (!this.benchmark) return;
    console.info(`benchmark ${JSON.stringify({ event, wall: Math.round(this.state.time()), ...data })}`);
  }
}
