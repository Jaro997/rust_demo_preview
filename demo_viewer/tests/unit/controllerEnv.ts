// A controller with a client, a page, and a scene that only write down what happens.

import { ViewerController, type SceneSurface, type ViewSurface } from '../../src/state/controller.ts';
import { PlaybackState, type Phase } from '../../src/state/playback.ts';
import type { DownloadHost } from '../../src/utils.ts';
import type { SoundSurface } from '../../src/audio/replaySound.ts';
import type { ReplayClientEvent } from '../../src/replay/replayClient.ts';
import type { AdvanceDelta, DecorPlacement, EntityState, Manifest, PlayerCatalog, Snapshot, WorkerReply, WorkerRequest } from '../../src/replay/types.ts';
import type { SceneWarning } from '../../src/scene/worldObjects.ts';

export const tick = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

export const row = (entity: string, prefabId: number, overrides: Partial<EntityState['components']> = {}): EntityState => ({
  entity,
  components: {
    network: { prefabId, group: 0 },
    transform: {
      position: [1, 2, 3], rotation: [0, 0, 0], space: 'world',
      positionSource: 'base-entity', rotationSource: 'base-entity', segment: 0, discontinuity: false,
    },
    ...overrides,
  },
});

export const snapshot = (tMs: number, entities: EntityState[] = [], afterSeq = 0): Snapshot =>
  ({ tMs, afterSeq, entities, chat: [], endpoints: [], activity: [], signals: [] });

export const delta = (tMs: number, changed: EntityState[] = [], removed: string[] = [], afterSeq = 0): AdvanceDelta =>
  ({ tMs, afterSeq, changed, removed, chat: [], endpoints: [], activity: [], signals: [] });

export const manifest: Manifest = {
  format: 'rustreplay', version: 1,
  producer: { version: '', schemaRevision: '', prefabCatalogRevision: null, itemCatalogRevision: null },
  inputBytes: 0, durationMs: 1000,
  timing: { method: 'recorded-packet-ms', addedDelayMs: 0, gameDelay: 'unverified' },
  coordinates: {
    space: 'unity-native', units: 'metres', axes: 'x-right-y-up-z-forward', handedness: 'left',
    rotationRepresentation: 'native-xyz', rotationUnits: 'unverified', rotationOrder: 'unverified',
  },
  demo: { version: 3, recorderId: null, recordedAtRaw: null, recordedAtIso: null },
  map: { name: null, sizeMetres: null, seed: null, checksum: null },
  events: [], checkpoints: [],
  aux: { players: { path: 'players', bytes: 0, records: 0 }, chat: [], stats: [], activity: [] },
  terrain: null, decor: [], requiredAssets: [],
  coverage: { packets: [], unknownPrefabIds: [], unsupportedFields: [], gaps: [], warnings: [] },
};

export class FakeDownload implements DownloadHost {
  downloads: Array<{ name: string; data: Blob }> = [];
  revokes = 0;
  download(name: string, data: Blob): void { this.downloads.push({ name, data }); }
  revoke(): void { this.revokes++; }
}

export class FakeClient {
  gate: { readonly generation: number } = { generation: 0 };
  /** Kept after unsubscribe, so a late reply still reaches the session guard. */
  private readonly handlers: Array<(event: ReplayClientEvent) => void> = [];
  opens = 0;
  seeks: number[] = [];
  advances: Array<{ tMs: number; afterSeq: number; speed?: number }> = [];
  closes = 0;
  timings: boolean[] = [];
  subscribe(listener: (event: ReplayClientEvent) => void): () => void {
    this.handlers.push(listener);
    return () => { /* the fake keeps the handler on purpose */ };
  }
  setTimingEnabled(enabled: boolean): void { this.timings.push(enabled); }
  open(): void {
    this.opens++;
    this.bump();
  }
  seek(tMs: number): void {
    this.seeks.push(tMs);
    this.bump();
  }
  advance(tMs: number, afterSeq: number, speed?: number): void {
    this.advances.push(speed === undefined ? { tMs, afterSeq } : { tMs, afterSeq, speed });
    this.bump();
  }
  close(): void { this.closes++; }
  private bump(): void { this.gate = { generation: this.gate.generation + 1 }; }
  /** Deliver a reply even after close or unsubscribe, to test the session guard. */
  emit(event: ReplayClientEvent): void { for (const handler of this.handlers) handler(event); }
}

export class FakeClientFactory {
  clients: FakeClient[] = [];
  create(): FakeClient {
    const client = new FakeClient();
    this.clients.push(client);
    return client;
  }
}

export class FakeExportWorker {
  terminated = 0;
  postMessage(_request: WorkerRequest): void {}
  onMessage(_handler: (reply: WorkerReply) => void): void {}
  onError(_handler: (message: string) => void): void {}
  terminate(): void { this.terminated++; }
}

export class FakeScene implements SceneSurface {
  warnings: readonly SceneWarning[] = [];
  setSnapshots: Snapshot[] = [];
  deltas: AdvanceDelta[] = [];
  selection: string | null = null;
  terrainCalls = 0;
  async setTerrain(): Promise<void> { this.terrainCalls++; }
  expectTerrain(): void { this.terrainExpected++; }
  terrainExpected = 0;
  decorCalls: Array<readonly DecorPlacement[] | null> = [];
  setDecor(placements: readonly DecorPlacement[] | null): void { this.decorCalls.push(placements); }
  setMapSeed(): void {}
  prepareModels(): void {}
  addEarlyBases(): void {}
  reset(): void {}
  update(): void {}
  work(): string[] { return []; }
  dispose(): void {}
  setSnapshot(value: Snapshot): void { this.setSnapshots.push(value); }
  /** Times of the drawn poses. */
  poses: number[] = [];
  applyDelta(value: AdvanceDelta, poseMs = value.tMs): void { this.deltas.push(value); this.poses.push(poseMs); }
  movePoses(poseMs = 0): void { this.poses.push(poseMs); }
  setSelection(entity: string | null): void { this.selection = entity; }
}

export class FakeView implements ViewSurface {
  addActivity(): void {}
  phases: Array<{ phase: Phase; reason: string }> = [];
  playIcons: boolean[] = [];
  shows: Snapshot[] = [];
  showDurations: number[] = [];
  warningSets: string[][] = [];
  manifests: Manifest[] = [];
  players: PlayerCatalog[] = [];
  resetCount = 0;
  selected: string | null = null;
  speedShown: number[] = [];
  setPhase(phase: Phase, reason = ''): void { this.phases.push({ phase, reason }); }
  setPlaying(playing: boolean): void { this.playIcons.push(playing); }
  logged: string[] = [];
  setLogStatus(message: string): void { this.logged.push(message); }
  setActivityExportBusy(_busy: boolean): void {}
  reset(): void { this.resetCount++; }
  setSpeed(value: number, slowReplay: boolean): void { this.speedShown.push(value); this.slowReplay = slowReplay; }
  slowReplay = false;
  targets: number[] = [];
  setTarget(tMs: number): void { this.targets.push(tMs); }
  show(snap: Snapshot, duration: number): void {
    this.shows.push(snap);
    this.showDurations.push(duration);
  }
  setWarnings(messages: readonly string[]): void { this.warningSets.push([...messages]); }
  setManifest(value: Manifest): void { this.manifests.push(value); }
  setPlayers(value: PlayerCatalog): void { this.players.push(value); }
  selectedEntity(): string | null { return this.selected; }
}

export interface Env {
  time: number;
  state: PlaybackState;
  view: FakeView;
  scene: FakeScene;
  clientFactory: FakeClientFactory;
  download: FakeDownload;
  exportWorkers: FakeExportWorker[];
  controller: ViewerController;
  deferred: Array<() => void>;
}

export function makeEnv(opts: { autoplay?: boolean; benchmark?: boolean; benchmarkSpeed?: number; benchmarkAutoplay?: boolean; sound?: SoundSurface } = {}): Env {
  const env: Env = {
    time: 0,
    state: new PlaybackState(() => env.time),
    view: new FakeView(),
    scene: new FakeScene(),
    clientFactory: new FakeClientFactory(),
    download: new FakeDownload(),
    exportWorkers: [],
    deferred: [],
    controller: undefined as unknown as ViewerController,
  };
  env.controller = new ViewerController({
    state: env.state,
    view: env.view,
    scene: env.scene,
    sound: opts.sound,
    clientFactory: () => env.clientFactory.create(),
    exportWorkerFactory: () => {
      const worker = new FakeExportWorker();
      env.exportWorkers.push(worker);
      return worker;
    },
    download: env.download,
    defer: (cb) => { env.deferred.push(cb); },
    autoplay: opts.autoplay,
    benchmark: opts.benchmark,
    benchmarkSpeed: opts.benchmarkSpeed,
    benchmarkAutoplay: opts.benchmarkAutoplay,
  });
  return env;
}

/** Open a file, deliver the ready reply, and flush the first present. */
export async function openAndReady(env: Env, file = 'demo.rustreplay', durationMs = manifest.durationMs): Promise<FakeClient> {
  env.time = 0;
  env.controller.openFile(new File(['x'], file));
  const client = env.clientFactory.clients[0];
  client.emit({
    type: 'ready', manifest: { ...manifest, durationMs }, terrain: null,
    snapshot: snapshot(0, [row('1:0', 1)]),
    players: { players: [] },
  });
  await tick();
  env.controller.frame(1);
  return client;
}
