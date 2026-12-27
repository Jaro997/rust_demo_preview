// The app window of the launcher, when the viewer does not run in a browser.

/** What the page can ask its window for. `crates/launcher/src/window.rs` answers. `cursor`
 * puts the arrow at a point of the page, in CSS pixels. */
export type HostRequest = 'fullscreen' | 'launcher' | 'launcher:settings' | `open:${string}` | `cursor:${number},${number}` | `at:${number}:${string}` | `keep:${string}:${string}`;

/** What the launcher does with the page. */
export interface HostHooks {
  /** Show a demo. `again`: the page got this very file last, so it can play on. */
  open: (name: string, startMs: number | null, again: boolean) => void;
  /** The launcher window covers the page. */
  pause: () => void;
  /** A file of the page is in this folder now. Without a name it could not be saved. */
  saved: (name: string | null, folder: string) => void;
}

interface HostWindow {
  ipc?: { postMessage(message: string): void };
  __openDemo?: HostHooks['open'];
  __pauseDemo?: HostHooks['pause'];
  __fileSaved?: HostHooks['saved'];
}

const host = (): HostWindow => globalThis as unknown as HostWindow;

/** True inside the app window of the launcher. */
export function inAppWindow(): boolean { return typeof host().ipc?.postMessage === 'function'; }

export function askHost(request: HostRequest): void { host().ipc?.postMessage(request); }

export function bindHost({ open, pause, saved }: HostHooks, signal: AbortSignal): void {
  const target = host();
  target.__openDemo = open;
  target.__pauseDemo = pause;
  target.__fileSaved = saved;
  signal.addEventListener('abort', () => {
    if (target.__openDemo === open) delete target.__openDemo;
    if (target.__pauseDemo === pause) delete target.__pauseDemo;
    if (target.__fileSaved === saved) delete target.__fileSaved;
  }, { once: true });
}

/** Open a page outside the viewer. */
export function openLink(url: string): void {
  if (inAppWindow()) askHost(`open:${url}`);
  else window.open(url, '_blank', 'noopener');
}

/** Show the list of demos. The launcher comes to the front and pauses the demo. */
export function showDemoList(): void { askHost('launcher'); }

/** Show the settings of the launcher, such as its folders. */
export function showLauncherSettings(): void { askHost('launcher:settings'); }

/**
 * Put the arrow of Windows at a point of the page (CSS pixels). A browser cannot do it.
 *
 * Windows brings the arrow back where it was before the lock, so with a locked mouse
 * this waits for the end of the lock.
 */
export function moveCursor(x: number, y: number): void {
  // The window counts in pixels of the display. Only the page knows its own scale.
  const pixels = (css: number): number => Math.max(0, Math.round(css * devicePixelRatio));
  // The arrow of somebody who works in another program by now stays.
  const ask = (): void => { if (document.hasFocus()) askHost(`cursor:${pixels(x)},${pixels(y)}`); };
  if (document.pointerLockElement) document.addEventListener('pointerlockchange', ask, { once: true });
  else ask();
}
