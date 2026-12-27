/** A change this large, in seconds, is a jump and not the noise of the audio clock. */
const JUMP = 0.1;
/** Share of an error that is taken over with each picture. */
const FOLLOW = 0.08;
/** Most seconds by which the sounds wait for slow pictures, how late events may be without
 * it, how much more they wait than the last ones were late, and how fast the wait gets
 * shorter. Estimates. */
const LONGEST_WAIT = 0.5, SLACK = 0.02, SPARE = 0.02, RECOVER = 0.04;

/** Turns times of the replay into times of the audio clock. The audio clock moves in
 * steps and the picture clock changes its pace a little, so both are matched slowly;
 * the shots of a burst then keep their distances. */
export class SoundClock {
  private offset = NaN;
  private speed = 1;
  /** A slow page hears of its shots late and all at once. It plays them this much later,
   * so that they keep their distances and their beginnings. */
  private wait = 0;
  private last = NaN;

  /** The replay shows `replayMs` while the audio clock is at `audio` seconds. */
  sync(replayMs: number, audio: number, speed: number): void {
    const offset = audio - replayMs / 1000 / speed;
    if (speed !== this.speed || !(Math.abs(offset - this.offset) < JUMP)) this.offset = offset;
    else this.offset += (offset - this.offset) * FOLLOW;
    this.speed = speed;
    if (audio > this.last) this.wait = Math.max(0, this.wait - (audio - this.last) * RECOVER);
    this.last = audio;
  }

  /** New events from `replayMs` on are known at `audio` seconds. */
  cover(replayMs: number, audio: number): void {
    const late = audio - this.at(replayMs);
    if (late > SLACK) this.wait = Math.min(LONGEST_WAIT, this.wait + late + SPARE);
  }

  /** Audio time in seconds at which something of the replay sounds. */
  at(replayMs: number): number { return this.offset + this.wait + replayMs / 1000 / this.speed; }

  /** The next sync takes the new place without a transition. */
  reset(): void { this.offset = NaN; this.wait = 0; }
}

interface Task { tMs: number; run: (tMs: number) => void }

/** Work that waits for its time in the replay. */
export class Agenda {
  private tasks: Task[] = [];

  add(tMs: number, run: (tMs: number) => void): void { this.tasks.push({ tMs, run }); }

  /** Run everything up to `untilMs`. */
  run(untilMs: number): void {
    if (this.tasks.length === 0) return;
    let kept = 0;
    // A task may add others; they wait for the next call.
    const count = this.tasks.length;
    for (let i = 0; i < count; i++) {
      const task = this.tasks[i];
      if (task.tMs <= untilMs) task.run(task.tMs);
      else this.tasks[kept++] = task;
    }
    for (let i = count; i < this.tasks.length; i++) this.tasks[kept++] = this.tasks[i];
    this.tasks.length = kept;
  }

  clear(): void { this.tasks = []; }
}
