import { DISPLAY_FPS, NO_FPS_LIMIT, type GraphicsSettings } from '../graphics.ts';

declare global {
  /** The Windows app sets it before the page runs. Its frames do not wait for the monitor. */
  var __display: { readonly refresh: number } | undefined;
}

/** A frame may come this much before its time (ms), because clocks are not exact. */
const EARLY_MS = 0.5;
/** A timer, and the first frame after it, come late by a time (ms) that depends on the PC.
 * The page wakes up earlier by the longest that it has seen. After some seconds this fades,
 * so that a busy moment does not keep the page awake for ever. */
const LEAST_LATE_MS = 1, MOST_LATE_MS = 20, FADE = 0.9995;

/** Most frames per second for now, or zero without a limit. `refresh` is the rate of the
 * monitor, or zero when nobody knows it. A picture that stands still never needs more. */
export function frameLimit({ maxFps, backgroundFps }: Pick<GraphicsSettings, 'maxFps' | 'backgroundFps'>, refresh: number, focused: boolean, moving: boolean): number {
  const limits = [maxFps === DISPLAY_FPS ? refresh : maxFps === NO_FPS_LIMIT ? 0 : maxFps];
  if (!moving) limits.push(refresh);
  if (!focused && backgroundFps !== 'same') limits.push(Number(backgroundFps));
  const real = limits.filter(limit => limit > 0);
  return real.length ? Math.min(...real) : 0;
}

/** Most pictures per second on the screen with a made one after each drawn one. Zero when
 * nobody knows the rate of the monitor, or for a window in the background with a limit. */
export function doubledLimit({ maxFps, backgroundFps }: Pick<GraphicsSettings, 'maxFps' | 'backgroundFps'>, refresh: number, focused: boolean): number {
  if (!focused && backgroundFps !== 'same') return 0;
  return maxFps === DISPLAY_FPS || maxFps === NO_FPS_LIMIT ? refresh : Math.min(refresh, 2 * maxFps);
}

/** Longest wait inside a frame. With 30 drawn pictures per second, each one of 60 waits up to 17 ms. */
const MOST_HOLD_MS = 20;

/** Spreads frames evenly over the time. */
export class FramePace {
  private due = -Infinity;
  private late = LEAST_LATE_MS;
  private slept = false;

  /** The next frame does not wait. */
  restart(): void { this.due = -Infinity; }

  /** Take a frame at `now` unless it comes too early. */
  take(now: number, limit: number): boolean {
    if (limit <= 0) { this.due = now; return true; }
    if (now < this.due - EARLY_MS) return false;
    if (this.slept && now - this.due > EARLY_MS) this.late = Math.min(MOST_LATE_MS, this.late + now - this.due);
    else this.late = Math.max(LEAST_LATE_MS, this.late * FADE);
    this.slept = false;
    const interval = 1000 / limit;
    // From the time that was meant, so that small delays do not add up.
    this.due = now - this.due > interval ? now + interval : this.due + interval;
    return true;
  }

  /** Take each frame, and wait for its time without giving the thread away. Only for short waits. */
  hold(clock: () => number, limit: number): number {
    let now = clock();
    const until = Math.min(this.due, now + MOST_HOLD_MS);
    while (now < until) now = clock();
    // Two pictures after each other to catch up would be a visible jerk.
    this.due = (Math.abs(now - this.due) > EARLY_MS ? now : this.due) + 1000 / limit;
    return now;
  }

  /** Milliseconds to sleep before it is worth asking for the next frame. */
  sleep(now: number): number {
    const wait = this.due - now - this.late;
    this.slept ||= wait > 1;
    return wait > 1 ? wait : 0;
  }
}
