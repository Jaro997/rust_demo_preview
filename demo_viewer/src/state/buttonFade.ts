// The buttons over the picture come with the mouse and go when it rests, like those of
// a video player.

/** Time without a movement after which the buttons go, and the time between two looks at
 * buttons that may not go yet (ms). */
const REST_MS = 3000, AGAIN_MS = 500;
/** Shorter ways of the mouse do not count, in pixels. */
const MOVE_PX = 3;

export class ButtonFade {
  private readonly show: (on: boolean) => void;
  /** Nothing holds the buttons, such as a pause or an open panel. */
  private readonly mayGo: () => boolean;
  private readonly now: () => number;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private visible = false;
  private travelled = 0;
  private lastMove = 0;

  constructor(show: (on: boolean) => void, mayGo: () => boolean, now: () => number = () => performance.now()) {
    this.show = show;
    this.mayGo = mayGo;
    this.now = now;
  }

  /** The free mouse moved this far. */
  move(pixels: number): void {
    this.travelled += pixels;
    if (this.travelled > MOVE_PX) this.wake();
  }

  /** Show the buttons, and count the rest from now on. */
  wake(): void {
    this.travelled = 0;
    this.lastMove = this.now();
    if (!this.visible) this.show(this.visible = true);
    this.timer ??= setTimeout(this.check, REST_MS);
  }

  /** Take the buttons away at once. */
  hide(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.travelled = 0;
    this.show(this.visible = false);
  }

  private readonly check = (): void => {
    this.timer = undefined;
    const left = this.lastMove + REST_MS - this.now();
    if (left <= 0 && this.mayGo()) this.hide();
    else this.timer = setTimeout(this.check, left > 0 ? left : AGAIN_MS);
  };

  stop(): void { clearTimeout(this.timer); }
}
