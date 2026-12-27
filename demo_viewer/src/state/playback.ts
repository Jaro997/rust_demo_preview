// Playback state: the clock, its transition rules, and the in-flight request
// bookkeeping. It holds no DOM, worker, or selection state.

export type Phase = 'open' | 'loading' | 'ready' | 'playing' | 'paused' | 'seeking' | 'buffering' | 'ended' | 'error';
export type PendingKind = 'open' | 'seek' | 'advance' | null;

export const DEFAULT_SPEED = 1;

export const SPEED_PRESETS = [0.05, 0.1, 0.25, 0.5, 1, 2, 4, 10, 50, 100];
/** The keys go up to this speed. Faster ones are only in the menu. */
export const FASTEST_KEY_SPEED = 4;

/** The speed that a key brings. From a speed of the menu, down goes back to the fastest
 * one of the keys. */
export function nextSpeed(speed: number, direction: 1 | -1): number {
  if (direction > 0) return speed >= FASTEST_KEY_SPEED ? speed : SPEED_PRESETS.find(value => value > speed) ?? speed;
  return speed > FASTEST_KEY_SPEED ? FASTEST_KEY_SPEED : SPEED_PRESETS.filter(value => value < speed).at(-1) ?? speed;
}

/** Part of the demo that the slow replay shows, and its speed. */
export const SLOW_REPLAY_MS = 5000, SLOW_REPLAY_SPEED = 0.25;

/** The last seconds once more. `untilMs` is the moment of the key press; the speed and the
 * pause of that moment come back there. */
export interface SlowReplay { readonly fromMs: number; readonly untilMs: number; readonly speed: number; readonly playing: boolean }

export class PlaybackState {
  phase: Phase = 'open';
  duration = 0;
  playing = false;
  pendingKind: PendingKind = null;
  pauseReason = '';
  anchorReplay = 0;
  anchorReal = 0;
  requestReal = 0;
  /** Time (ms) that the frames have waited for the pending request. */
  waitedMs = 0;
  lastTarget = 0;
  speed = DEFAULT_SPEED;
  slowReplay: SlowReplay | null = null;
  disposed = false;

  private readonly now: () => number;

  constructor(now: () => number = () => performance.now()) {
    this.now = now;
  }

  get pending(): boolean { return this.pendingKind !== null; }

  time(): number { return this.now(); }

  clampTarget(tMs: number): number {
    return Math.max(0, Math.min(this.duration, Math.round(tMs)));
  }

  /** Playback cursor at wall time `now`. */
  clockPosition(nowTime: number): number {
    return this.anchorReplay + (nowTime - this.anchorReal) * this.speed;
  }

  /** Whole-millisecond advance target. The slow replay ends exactly at its moment. */
  clockTarget(nowTime: number): number {
    return Math.min(this.slowReplay?.untilMs ?? this.duration, Math.floor(this.clockPosition(nowTime)));
  }

  /** Anchor the play clock at a snapshot cursor. */
  anchorClock(tMs: number): void {
    this.anchorReplay = tMs;
    this.anchorReal = this.now();
  }

  beginRequest(kind: Exclude<PendingKind, null>, tMs: number): void {
    this.pendingKind = kind;
    this.requestReal = this.now();
    this.waitedMs = 0;
    this.lastTarget = tMs;
  }

  /** Clear the pending request flags without publishing a reply. */
  settle(): void {
    this.pendingKind = null;
  }

  transition(next: Phase, reason = ''): boolean {
    if (next === 'playing' && this.phase === next && !reason) return false;
    this.phase = next;
    return true;
  }

  displayReason(next: Phase, reason: string): string {
    return reason || (next === 'paused' || next === 'ended' ? this.pauseReason : '');
  }

  clear(): void {
    this.playing = false;
    this.pendingKind = null;
    this.pauseReason = '';
    this.slowReplay = null;
    this.duration = 0;
  }
}
