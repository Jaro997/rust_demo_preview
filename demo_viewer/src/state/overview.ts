// Explosions over the whole length of a demo. The launcher reads each demo of its
// list once, so they are there before the viewer has loaded that part.

import type { LiveFetch } from '../replay/liveArchive.ts';

export interface DemoOverview {
  /** Length of one step (ms). */
  readonly stepMs: number;
  /** Explosions in each step. Rockets and C4 cannot be told apart. */
  readonly raidTimeline: readonly number[];
}

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * Overview of a demo of the launcher by its file name. Null when the launcher has
 * not read it yet, and for a file that somebody dropped into the viewer.
 */
export async function loadOverview(name: string, signal?: AbortSignal, fetch: LiveFetch = (path, init) => globalThis.fetch(path, init)): Promise<DemoOverview | null> {
  try {
    const response = await fetch(`/api/overview?demo=${encodeURIComponent(name)}`, signal ? { signal } : {});
    if (!response.ok) return null;
    const { stepMs, raidTimeline } = await response.json() as Partial<Record<keyof DemoOverview, unknown>>;
    if (!isCount(stepMs) || stepMs === 0 || !Array.isArray(raidTimeline) || !raidTimeline.every(isCount)) return null;
    return { stepMs, raidTimeline };
  } catch {
    // The timeline works without it.
    return null;
  }
}

/** Time until the launcher is asked again (ms). */
const ASK_AGAIN_MS = 10_000;

/** Gets the overview of the open demo. The launcher may still read it, so this asks until
 * it is there. */
export class OverviewLoader {
  private readonly show: (overview: DemoOverview) => void;
  private readonly load: (name: string, signal: AbortSignal) => Promise<DemoOverview | null>;
  private demo: string | null = null;
  private running = new AbortController();

  constructor(show: (overview: DemoOverview) => void, load: (name: string, signal: AbortSignal) => Promise<DemoOverview | null> = loadOverview) {
    this.show = show;
    this.load = load;
  }

  /** Called for every frame. `name` is null for a file that the launcher did not send, and
   * `opened` counts the files that were opened. */
  update(name: string | null, opened: number): void {
    const demo = name === null ? null : `${opened}:${name}`;
    if (demo === this.demo) return;
    this.demo = demo;
    this.running.abort();
    this.running = new AbortController();
    if (name !== null) void this.ask(name, this.running.signal);
  }

  private async ask(name: string, signal: AbortSignal): Promise<void> {
    const overview = await this.load(name, signal);
    if (signal.aborted) return;
    if (overview) {
      this.show(overview);
      return;
    }
    const timer = setTimeout(() => { void this.ask(name, signal); }, ASK_AGAIN_MS);
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  }
}

/** Explosions in the step around a time. */
export function explosionsAt(overview: DemoOverview | null, tMs: number): number {
  return overview?.raidTimeline[Math.floor(tMs / overview.stepMs)] ?? 0;
}

/** Bars that are at least this wide have a gap of one pixel between them. */
const GAP_FROM = 4;

/** Path of the bars on a timeline, one for each step. The highest one fills the height. */
export function explosionBars({ stepMs, raidTimeline }: DemoOverview, durationMs: number, width: number, height: number): string {
  const most = Math.max(0, ...raidTimeline);
  if (durationMs <= 0 || width <= 0 || most === 0) return '';
  const column = (step: number): number => Math.min(width, Math.round(step * stepMs / durationMs * width));
  const gap = stepMs / durationMs * width >= GAP_FROM ? 1 : 0;
  return raidTimeline.map((count, step) => {
    const from = Math.min(column(step), width - 1), wide = Math.max(1, column(step + 1) - from - gap), high = Math.max(1, Math.round(count / most * height));
    return count > 0 ? `M${from} ${height}v${-high}h${wide}v${high}z` : '';
  }).join('');
}
