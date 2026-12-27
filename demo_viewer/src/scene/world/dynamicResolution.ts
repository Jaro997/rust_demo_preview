/** Shares of the sides of a picture, the best first. */
const SHARES = [1, 0.9, 0.8, 0.7, 0.6, 0.5] as const;
/** The graphics card should work for this part of a frame at most, and a larger picture
 * needs this much room. Between them nothing changes. */
const FULL = 0.92, ROOM = 0.78;
/** Milliseconds of one measurement, and of calm before the picture grows. A growth that
 * did not last makes the next one wait longer. */
const LOOK_MS = 500, CALM_MS = 3000, LONGEST_CALM_MS = 60_000;
/** A smaller picture so soon after a growth means that the growth was wrong. */
const REGRET_MS = 8000;

/** Chooses the size of the picture that keeps a frame rate. It looks only at the work of
 * the graphics card, because a smaller picture does not help a busy processor. */
export class DynamicResolution {
  private step = 0;
  private times: number[] = [];
  private lookFrom = -Infinity;
  private calmFrom = -Infinity;
  private calm = CALM_MS;
  private grown = -Infinity;

  /** The size of the picture along each side, against the one in the settings. */
  get share(): number { return SHARES[this.step]; }

  /** Take the time that the graphics card needed for a picture, and the time that it has.
   * Returns true when the picture gets another size. */
  add(ms: number, budget: number, now: number): boolean {
    if (!this.times.length) this.lookFrom = now;
    this.times.push(ms);
    if (now - this.lookFrom < LOOK_MS) return false;
    const usual = this.times.sort((a, b) => a - b)[this.times.length >> 1];
    this.times = [];
    if (usual > budget * FULL) {
      this.calmFrom = now;
      if (this.step === SHARES.length - 1) return false;
      if (now - this.grown < REGRET_MS) this.calm = Math.min(LONGEST_CALM_MS, this.calm * 2);
      // As many steps at once as the missing time asks for.
      const wanted = this.share * Math.sqrt(budget * FULL / usual);
      while (this.step < SHARES.length - 1 && SHARES[this.step] > wanted) this.step++;
      return true;
    }
    // Every pixel more could cost as much as the ones before.
    const larger = this.step === 0 ? Infinity : usual * (SHARES[this.step - 1] / this.share) ** 2;
    if (larger > budget * ROOM) { this.calmFrom = now; return false; }
    if (now - this.calmFrom < this.calm) return false;
    this.step--;
    this.calmFrom = this.grown = now;
    return true;
  }

  /** Go back to the full size. */
  reset(): void {
    this.step = 0;
    this.times = [];
    this.calm = CALM_MS;
    this.calmFrom = this.grown = -Infinity;
  }
}

/** Pictures between two measured ones, and measurements that may be open at once. An odd number,
 * so that both halves of a picture in two parts take turns. */
const EVERY = 5, MOST_OPEN = 4;

/** Measures how long the graphics card works on a picture. */
export class GpuClock {
  private readonly gl: WebGL2RenderingContext;
  private readonly open: WebGLQuery[] = [];
  private count = 0;

  constructor(gl: WebGL2RenderingContext) { this.gl = gl; }

  /** Do the work for a picture. `done` gets the milliseconds of an earlier one. */
  run(work: () => void, done: (ms: number) => void): void {
    const { gl, open } = this;
    const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2') as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
    if (!timer || this.count++ % EVERY || open.length >= MOST_OPEN) work();
    else {
      const query = gl.createQuery();
      gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
      try { work(); } finally { gl.endQuery(timer.TIME_ELAPSED_EXT); }
      open.push(query);
    }
    while (timer && open.length && gl.getQueryParameter(open[0], gl.QUERY_RESULT_AVAILABLE)) {
      const query = open.shift()!;
      if (!gl.getParameter(timer.GPU_DISJOINT_EXT)) done(gl.getQueryParameter(query, gl.QUERY_RESULT) as number / 1e6);
      gl.deleteQuery(query);
    }
  }
}
