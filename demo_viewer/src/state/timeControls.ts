// What keys, buttons, and menus can do with the time of the demo.

import { keyText } from './commands/index.ts';
import type { ViewerController } from './controller.ts';
import type { Jumps } from './jump.ts';
import { FASTEST_KEY_SPEED, nextSpeed } from './playback.ts';

export interface TimeControls {
  togglePlay(): void;
  /** Go forward, or back with a negative value (ms). `held`: the key repeats, and then it
   * waits for the picture of its last step. */
  skip(ms: number, held?: boolean): void;
  /** The keys , and . : one second while it plays, and one picture on pause. */
  step(direction: 1 | -1, held?: boolean): void;
  toStart(): void;
  toEnd(): void;
  /** One of the usual speeds up or down. */
  faster(): void;
  slower(): void;
  setSpeed(speed: number): void;
  /** Play the last 5 s slowly. */
  replaySlowly(): void;
  /** The speed from before the slow replay is back at once. */
  endSlowReplay(): void;
  /** The slow replay runs. */
  readonly slowReplay: boolean;
}

export class DemoTime implements TimeControls {
  private readonly controller: ViewerController;
  private readonly jumps: Jumps;
  private readonly say: (text: string) => void;

  constructor(controller: ViewerController, jumps: Jumps, say: (text: string) => void) {
    this.controller = controller;
    this.jumps = jumps;
    this.say = say;
  }

  get slowReplay(): boolean { return this.controller.state.slowReplay !== null; }

  togglePlay(): void { this.controller.togglePlay(); }

  skip(ms: number, held = false): void { this.move(() => this.controller.skip(ms, held)); }

  step(direction: 1 | -1, held = false): void { this.move(() => this.controller.step(direction, held)); }

  toStart(): void { this.jumps.go({ tMs: 0 }); }

  toEnd(): void { this.jumps.go({ tMs: this.controller.state.duration }); }

  faster(): void {
    const { speed } = this.controller.state;
    if (this.slowReplay) this.endSlowReplay();
    else this.controller.setSpeed(nextSpeed(speed, 1));
    this.say(speed >= FASTEST_KEY_SPEED ? `Speed ${speed}x. Faster in the speed menu.` : `Speed ${this.controller.state.speed}x`);
  }

  slower(): void {
    this.controller.setSpeed(nextSpeed(this.controller.state.speed, -1));
    this.say(`Speed ${this.controller.state.speed}x`);
  }

  setSpeed(speed: number): void { this.controller.setSpeed(speed); }

  replaySlowly(): void {
    const from = this.controller.cursorMs, again = this.slowReplay;
    if (!this.controller.replaySlowly()) return;
    if (!again) this.jumps.moved(from, false);
    this.say(`Last 5 s slowly. ${keyText('faster')} ends it.`);
  }

  endSlowReplay(): void { this.controller.endSlowReplay(); }

  /** A step that moved can be taken back. */
  private move(run: () => boolean): void {
    const from = this.controller.cursorMs;
    if (run()) this.jumps.moved(from, true);
  }
}
