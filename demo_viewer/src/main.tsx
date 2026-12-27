/// <reference types="vite/client" />
import './styles/index.css';
import { Vector3 } from 'three';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { App } from './components/App.tsx';
import { isEditingTarget } from './state/shortcuts.ts';
import { getSnapshot } from './state/store.ts';
import { ReplayUI } from './state/replayUi.ts';
import { FINISH, RENDER, ReplayScene } from './scene/replayScene.ts';
import { LATER } from './scene/world/middle.ts';
import { ReplayClient } from './replay/replayClient.ts';
import { ViewerController, type ViewSurface } from './state/controller.ts';
import { Doubling, TwoParts } from './state/doubling.ts';
import { doubledLimit, FramePace, frameLimit } from './state/framePace.ts';
import { PlaybackState, SPEED_PRESETS, DEFAULT_SPEED } from './state/playback.ts';
import { ReplaySound } from './audio/replaySound.ts';
import { CameraDirector } from './state/cameraDirector.ts';
import { askHost, bindHost } from './state/host.ts';
import { HostDemo, PlaceReport } from './state/hostDemo.ts';
import { OverviewLoader } from './state/overview.ts';
import { sameGroup } from './state/players.ts';
import { bindPage, bindPicture, bindSound, bindUi } from './bindings.ts';
import { savedText } from './state/pictureFile.ts';
import { bindSettings, bindUndo } from './state/applySettings.ts';
import { bindInput } from './input.ts';
import { createDownloadHost } from './utils.ts';
import { createExportWorkerTransport } from './replay/logExport.ts';

interface ViewerApp {
  readonly controller: ViewerController;
  readonly ui: ReplayUI;
  readonly scene: ReplayScene;
  readonly sound: ReplaySound;
  /** Tear the app down (safe to call more than once). */
  dispose(): void;
}

function createViewerApp(root: HTMLElement): ViewerApp {
  const lifetime = new AbortController();

  const reactRoot = createRoot(root);
  const ui = new ReplayUI(() => reactRoot.unmount());
  flushSync(() => {
    reactRoot.render(<App ui={ui} />);
  });
  let scene: ReplayScene;
  try {
    scene = new ReplayScene(ui.canvas, isEditingTarget);
  } catch (error) {
    ui.setPhase('error', `WebGL could not start: ${String(error)}`);
    throw error;
  }
  // Mounted-entity short names come from the scene's loaded asset catalog.
  ui.setPrefabName(prefabId => scene.prefabName(prefabId));
  ui.camera = new CameraDirector(scene, ui);
  const sound = new ReplaySound(scene.sounds);
  scene.feet = () => sound.parts?.steps ?? null;
  scene.covered = (from, to) => sound.covers(from, to);
  scene.mates = (a, b) => sameGroup(a?.components.affiliation, b?.components.affiliation);

  // Playback benchmark mode (?benchmark=1&speed=10&autoplay=1).
  const benchmarkParams = new URLSearchParams(location.search);
  const benchmark = benchmarkParams.has('benchmark');
  const requestedSpeed = Number(benchmarkParams.get('speed') ?? 10);
  const benchmarkSpeed = SPEED_PRESETS.includes(requestedSpeed) ? requestedSpeed : DEFAULT_SPEED;
  const benchmarkAutoplay = benchmarkParams.get('autoplay') === '1';

  const controller = new ViewerController({
    state: new PlaybackState(),
    view: makeView(ui),
    scene,
    sound,
    clientFactory: () => new ReplayClient(),
    exportWorkerFactory: createExportWorkerTransport,
    download: createDownloadHost(),
    defer: (callback, ms) => {
      const timer = window.setTimeout(() => {
        if (!lifetime.signal.aborted) callback();
      }, ms);
      lifetime.signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true });
    },
    moveCamera: () => ui.camera.frame(),
    autoplay: true,
    benchmark,
    benchmarkSpeed,
    benchmarkAutoplay,
  });

  bindUi(ui, controller, scene, lifetime.signal);
  bindPicture(ui, scene);
  bindSettings(ui, scene, sound, lifetime.signal);
  bindUndo(ui, lifetime.signal);
  bindSound(sound, lifetime.signal);
  ui.onSettings(getSnapshot().settings);
  const input = bindInput(ui, scene, lifetime.signal);

  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    // The controller disposes the scene it owns.
    controller.dispose();
    ui.dispose();
    lifetime.abort();
  };

  bindPage(controller, lifetime.signal, dispose);

  // Frame loop, canceled on teardown. A browser asks for as many frames as the monitor
  // shows, and the Windows app for as many as it can.
  let raf = 0;
  let sleep: ReturnType<typeof setTimeout> | undefined;
  const pace = new FramePace();
  // By events, because a page without a visible window never has the focus.
  let focused = true;
  window.addEventListener('blur', () => { focused = false; }, { signal: lifetime.signal });
  window.addEventListener('focus', () => { focused = true; }, { signal: lifetime.signal });
  let fps = 0, frames = 0, shownFps = 0, shown = 0, countedFrom = performance.now();
  const demo = new HostDemo(controller);
  const place = new PlaceReport((tMs, name) => askHost(`at:${tMs}:${name}`));
  const overview = new OverviewLoader(explosions => ui.setOverview(explosions));
  ui.awaitsGround = () => scene.terrainMissing;
  const ahead = new Vector3();
  ui.live = () => ({
    fps, shownFps, position: scene.controls.position, direction: scene.controls.camera.getWorldDirection(ahead).toArray(),
    ...controller.moment, picture: scene.pictureSize,
  });
  // With frame generation, each second frame shows a made picture, and the work for the next drawn
  // one runs in two parts after both have gone to the screen.
  const doubling = new Doubling();
  let doubled = false, lastDrawn = -Infinity;
  const drawn = (now: number): void => {
    if (scene.drawn && scene.canDouble) {
      const { graphics } = getSnapshot().settings;
      const refresh = globalThis.__display?.refresh ?? 0;
      doubling.add(now - lastDrawn, doubledLimit(graphics, refresh, focused), parts.both, frameLimit(graphics, refresh, focused, true));
      lastDrawn = now;
      // A picture that stands still says nothing about the speed.
    } else if (!scene.drawn) lastDrawn = -Infinity;
    place.update(demo.openName, controller.state.phase, getSnapshot().currentMs, now);
    overview.update(demo.openName, controller.opened);
    frames++;
  };
  const parts = new TwoParts({
    begin: now => { input.frame(); return controller.work(now); }, done: drawn,
    finish: FINISH, last: RENDER, news: () => scene.changes, clock: () => performance.now(),
  });
  let second = false, work: (() => void) | undefined;
  const later = new MessageChannel();
  const runWork = (): void => {
    if (disposed || controller.state.disposed) return;
    work?.();
    work = undefined;
  };
  later.port1.onmessage = runWork;
  const double = (now: number): void => {
    second = !second;
    scene.show(!second);
    work = () => { if (second) parts.second(now, now); else parts.first(now); };
    later.port2.postMessage(null);
  };
  const loop = (frameTime: number): void => {
    if (disposed || controller.state.disposed) return;
    runWork();
    const { graphics } = getSnapshot().settings, refresh = globalThis.__display?.refresh ?? 0, most = doubledLimit(graphics, refresh, focused);
    // In a fast replay two pictures are too far apart for one between them.
    const apart = controller.state.speed * 2000 / parts.limit(most) > LATER;
    const wanted = doubling.on && scene.canDouble && most > 0 && !apart;
    if (doubled && !wanted) {
      doubled = scene.double = false;
      parts.drop();
      pace.restart();
    }
    // The browser makes a long pause after a frame that shows nothing new, so doubled pictures
    // take each one and wait for the right moment in it.
    const now = doubled ? pace.hold(() => performance.now(), parts.limit(most)) : frameTime;
    if (!doubled && !pace.take(now, frameLimit(graphics, refresh, focused, scene.drawn))) { next(); return; }
    if (now - countedFrom >= 1000) {
      fps = frames * 1000 / (now - countedFrom);
      shownFps = shown * 1000 / (now - countedFrom);
      frames = shown = 0;
      countedFrom = now;
    }
    shown++;
    if (doubled) { double(now); next(); return; }
    input.frame();
    controller.frame(now);
    drawn(now);
    if (wanted) {
      // This picture stays until there is a first one to double.
      doubled = scene.double = second = true;
      work = () => { parts.whole(performance.now()); };
      later.port2.postMessage(null);
    }
    next();
  };
  const next = (): void => {
    // The same pause comes when nobody has asked for a frame by the end of the last one.
    const wait = doubled ? 0 : pace.sleep(performance.now());
    if (wait > 0) sleep = setTimeout(() => { raf = requestAnimationFrame(loop); }, wait);
    else raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);

  lifetime.signal.addEventListener('abort', () => {
    clearTimeout(sleep);
    later.port1.close();
    overview.update(null, 0);
    if (raf !== 0) cancelAnimationFrame(raf);
  });

  // The launcher's Watch button opens the viewer with ?demo=<file name>, and with
  // &start=<milliseconds> at a raid.
  const query = new URLSearchParams(location.search);
  const watched = query.get('demo');
  if (watched) demo.watch(watched, Number(query.get('start')) || 0);
  bindHost({
    open: (name, startMs, again) => demo.watch(name, startMs, again),
    pause: () => demo.pause(),
    saved: (name, folder) => {
      const text = name === null ? 'The file could not be saved.' : savedText(name, folder);
      if (text !== null) ui.say(text, name === null ? 'error' : 'answer');
    },
  }, lifetime.signal);

  // The welcome card shows a failed asset catalog before any replay is open.
  void scene.catalogLoad.then(message => {
    if (message === null || controller.state.disposed || controller.state.phase !== 'open') return;
    ui.setPhase('open', message);
  });

  return { controller, ui, scene, sound, dispose };
}

/** Adapt the concrete ReplayUI facade to the controller's ViewSurface. */
function makeView(ui: ReplayUI): ViewSurface {
  return {
    setPhase: (phase, reason) => ui.setPhase(phase, reason),
    setPlaying: (playing) => ui.setPlaying(playing),
    setLogStatus: (message) => ui.setLogStatus(message),
    setActivityExportBusy: (busy) => ui.setActivityExportBusy(busy),
    reset: () => ui.reset(),
    setSpeed: (value, slowReplay) => ui.setSpeed(value, slowReplay),
    setTarget: (tMs) => ui.setTarget(tMs),
    show: (snapshot, duration) => ui.show(snapshot, duration),
    setWarnings: (messages) => ui.setWarnings(messages),
    setManifest: (manifest, fileName) => ui.setManifest(manifest, fileName),
    setPlayers: (players) => ui.setPlayers(players),
    addActivity: (rows, complete) => ui.addActivity(rows, complete),
    selectedEntity: () => ui.selectedEntity(),
  };
}

const root = document.querySelector<HTMLElement>('#app');
if (!root) throw new Error('Missing #app element');
createViewerApp(root);
