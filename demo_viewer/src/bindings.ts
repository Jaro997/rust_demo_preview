import { Vector3 } from 'three';
import type { ReplayUI } from './state/replayUi.ts';
import type { ReplayScene } from './scene/replayScene.ts';
import type { ViewerController } from './state/controller.ts';
import type { ReplaySound } from './audio/replaySound.ts';
import { isDemoFile } from './replay/demoFile.ts';
import { Jumps } from './state/jump.ts';
import { inAppWindow } from './state/host.ts';
import { pictureName } from './state/pictureFile.ts';
import { getSnapshot } from './state/store.ts';
import { DemoTime } from './state/timeControls.ts';
import { createDownloadHost } from './utils.ts';

// Event wiring between the page, the controller, and the scene. DOM listeners
// are tied to an AbortSignal, so one abort removes all of them. The remaining
// bindings assign callbacks on the facade, which teardown discards.

export function bindUi(ui: ReplayUI, controller: ViewerController, scene: ReplayScene, signal: AbortSignal): void {
  let newest: File | null = null;
  /** A wrong file does not close the open demo. */
  const open = async (file: File): Promise<void> => {
    newest = file;
    const keeps = getSnapshot().manifest !== null && !await isDemoFile(file);
    if (newest !== file) return;
    if (keeps) ui.say(`${file.name} is not a demo.`, 'error');
    else controller.openFile(file);
  };
  ui.file.addEventListener('change', () => {
    const file = ui.file.files?.[0];
    if (!file) return;
    void open(file);
    ui.file.value = '';
  }, { signal });
  // A dropped file opens like a picked one; the page must not navigate to it.
  window.addEventListener('dragover', event => {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
  }, { signal });
  window.addEventListener('drop', event => {
    const file = event.dataTransfer?.files[0];
    if (!file) return;
    event.preventDefault();
    void open(file);
  }, { signal });
  ui.onOpenFile = file => { void open(file); };
  bindTime(ui, controller, scene);
  ui.onSelect = entity => controller.onSelect(entity);
  // The reader types the position of the game. The renderer turns X around.
  ui.onCameraPosition = ([x, y, z]) => ui.jump({ pose: { position: [-x, y, z] } });
  ui.explosions = () => scene.explosions;
  ui.overlook = point => scene.controls.overlook(point);
  ui.onExport = () => controller.log.exportChat();
  ui.onActivityExport = () => controller.log.exportActivity();
}

/** The time of the demo, and the jumps with their way back. */
function bindTime(ui: ReplayUI, controller: ViewerController, { controls }: ReplayScene): void {
  const jumps = new Jumps(ui, {
    seek: (tMs, then) => controller.seek(tMs, then),
    cursorMs: () => controller.cursorMs,
    pose: () => ({ position: controls.position, direction: controls.camera.getWorldDirection(new Vector3()).toArray() }),
    setPose: ({ position, direction }) => {
      controls.setPosition(position);
      if (direction) controls.camera.lookAt(position[0] + direction[0], position[1] + direction[1], position[2] + direction[2]);
    },
    now: () => performance.now(),
  });
  ui.time = new DemoTime(controller, jumps, text => ui.say(text));
  ui.jump = target => jumps.go(target);
  ui.back = () => jumps.back();
  ui.keepCamera = () => jumps.keepCamera();
  ui.onStart = recorderId => {
    jumps.clear();
    ui.camera.start(recorderId);
  };
}

/** A saved picture is a download, in the browser as in the app window. */
export function bindPicture(ui: ReplayUI, scene: ReplayScene): void {
  const files = createDownloadHost();
  ui.savePicture = () => {
    const { fileName, currentMs, settings } = getSnapshot();
    void scene.savedPicture().then(picture => {
      if (!picture) { ui.say('The picture could not be saved.', 'error'); return; }
      files.download(pictureName(fileName, currentMs, settings.seconds), picture);
      // The app window says it by itself, once the file is there.
      if (!inAppWindow()) ui.say('Picture saved.');
    });
  };
}

/** Browsers start sound only after a click or a key. */
export function bindSound(sound: ReplaySound, signal: AbortSignal): void {
  for (const event of ['pointerup', 'keydown'] as const) window.addEventListener(event, () => sound.wake(), { signal, capture: true });
}

export function bindPage(controller: ViewerController, signal: AbortSignal, dispose: () => void): void {
  document.addEventListener('visibilitychange', () => controller.onVisibility(document.hidden), { signal });
  window.addEventListener('pagehide', dispose, { signal });
}
