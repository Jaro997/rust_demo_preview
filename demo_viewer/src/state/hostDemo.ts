// The demo that the launcher sent. WATCH on the same demo plays on instead of
// loading it again.

import type { ReplayInput } from '../replay/source.ts';
import type { Phase } from './playback.ts';

/** The part of the controller that plays it. */
export interface HostPlayer {
  readonly state: { readonly phase: Phase; readonly playing: boolean };
  /** Number of files that were opened so far. */
  readonly opened: number;
  openFile(file: ReplayInput, startMs?: number): void;
  setStart(start: { startMs?: number; play?: boolean }): void;
  pause(): void;
  resume(): void;
  seek(tMs: number): void;
}

export class HostDemo {
  private readonly player: HostPlayer;
  private name: string | null = null;
  /** Count of the player when it got this demo. A dropped file makes it wrong. */
  private opened = -1;

  constructor(player: HostPlayer) { this.player = player; }

  /** File name while the demo of the launcher is open, else null. */
  get openName(): string | null {
    const { phase } = this.player.state;
    return phase !== 'open' && phase !== 'error' && this.player.opened === this.opened ? this.name : null;
  }

  /** Show a demo, from `startMs` when it is given. `again`: this very file came last. */
  watch(name: string, startMs: number | null = null, again = false): void {
    const { player } = this;
    if (!again || this.openName !== name) {
      player.openFile({ name, demo: name }, startMs ?? 0);
      this.name = name;
      this.opened = player.opened;
    } else if (player.state.phase === 'loading') {
      player.setStart({ play: true, ...(startMs === null ? {} : { startMs }) });
    } else {
      // At the end this goes back to the beginning, unless a time follows.
      if (!player.state.playing) player.resume();
      if (startMs !== null) player.seek(startMs);
    }
  }

  /** The person looks at the list of demos. */
  pause(): void {
    if (this.player.state.phase === 'loading') this.player.setStart({ play: false });
    else this.player.pause();
  }
}

/** Time between two reports of a demo that plays (ms). */
const REPORT_MS = 10_000;

/** Tells the launcher where the person is, so that they can go on there another day. */
export class PlaceReport {
  private readonly send: (tMs: number, name: string) => void;
  private name: string | null = null;
  private sentMs = 0;
  private sentAt = 0;
  private wasPlaying = false;
  /** A pause or a jump is reported at once. */
  private due = false;

  constructor(send: (tMs: number, name: string) => void) { this.send = send; }

  /** Called for every frame. `name` is null for a file that the launcher did not send. */
  update(name: string | null, phase: Phase, tMs: number, now: number): void {
    if (name !== this.name || phase === 'loading') {
      this.name = name;
      this.sentMs = 0;
      this.sentAt = now;
      this.wasPlaying = this.due = false;
    }
    if (phase === 'seeking') this.due = true;
    if (name === null || (phase !== 'playing' && phase !== 'paused' && phase !== 'ended')) return;
    if (this.wasPlaying && phase !== 'playing') this.due = true;
    this.wasPlaying = phase === 'playing';
    if (!this.due && now - this.sentAt < REPORT_MS) return;
    this.due = false;
    this.sentAt = now;
    if (tMs === this.sentMs) return;
    this.sentMs = tMs;
    this.send(Math.round(tMs), name);
  }
}
