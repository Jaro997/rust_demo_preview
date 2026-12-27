// Shows two pictures for each one that is drawn. The work for a drawn picture takes longer
// than the time between two shown ones, so it runs in two parts of about the same length.

/** Share of the newest value in a running mean. */
const NEWS = 0.1;
/** Parts that tell the usual length. One long part, such as a model that arrives, changes nothing. */
const USUAL = 5;
/** Milliseconds after which the rule looks at the frame rate again. */
const LOOK_MS = 500;
/** A PC that draws so much of the wanted rate by itself gains little, and its own pictures would
 * become fewer. Above the second share it does not need help any more. */
const NEARLY = 0.75, EASILY = 1.15;
/** Who does not even show this share of the wanted rate with made pictures is not fast enough alone. */
const REACHED = 0.9;
/** Milliseconds for which the rule keeps an answer that was wrong the last time. It doubles each time. */
const PATIENCE_MS = 2000, MOST_PATIENCE_MS = 60_000;
/** A longer time between two pictures is a pause. */
const PAUSE_MS = 250;

/** Decides whether made pictures help now. There is no lower end: who turns them on wants them
 * on a slow PC too, with more faults in them. */
export class Doubling {
  on = false;
  private pictures = 0;
  private time = 0;
  private patience = PATIENCE_MS;
  /** Milliseconds since the last change. */
  private since = Infinity;

  /** A drawn picture came `ms` after the one before. `most` pictures per second are wanted, and
   * the work for a drawn one takes `work` ms. Without made pictures there are `alone` at most,
   * or zero without a limit. */
  add(ms: number, most: number, work: number, alone = 0): void {
    if (most <= 0 || ms > PAUSE_MS) return;
    this.pictures++;
    this.time += ms;
    this.since += ms;
    if (this.time < LOOK_MS) return;
    const rate = this.pictures * 1000 / this.time;
    this.pictures = this.time = 0;
    if (!this.on) {
      if (rate < most * NEARLY) this.turn(true);
    } else if (this.since >= this.patience && 1000 / work > most * EASILY && rate * 2 > most * REACHED && (alone <= 0 || alone >= most * NEARLY)) {
      // The graphics card can be the slow part, and nobody knows its time. Then this comes back soon.
      this.patience = Math.min(this.patience * 2, MOST_PATIENCE_MS);
      this.turn(false);
    }
  }

  private turn(on: boolean): void {
    this.on = on;
    this.since = 0;
  }
}

/** What a part may take longer than usual, and milliseconds that the browser needs after each. */
const ROOM = 1.05, BETWEEN_MS = 0.4;

/** The work for one picture in pieces. Each one gives the name of the next. */
type Pieces = Iterator<string, unknown>;

export interface TwoPartsWork {
  /** Begin a picture for this moment. */
  begin(now: number): Pieces;
  /** All pieces of the picture for this moment have run. */
  done(now: number): void;
  /** This piece and those after it belong to the second part. */
  readonly finish: string;
  /** The last piece of the first part, which must not come sooner. */
  readonly last: string;
  /** Grows when something outside of the pieces changes what they work with. */
  news(): number;
  clock(): number;
}

/** Runs the work for drawn pictures in two parts. The second one completes a picture and begins
 * the next, as far as both parts take the same time. */
export class TwoParts {
  private readonly work: TwoPartsWork;
  private readonly costs = new Map<string, number>();
  /** Milliseconds of both parts, as running means. */
  private readonly parts: [number, number] = [0, 0];
  private readonly times: readonly [number[], number[]] = [[], []];
  private pieces?: Pieces;
  private next = '';
  private news = 0;
  /** There is a picture that `second` must complete. */
  private due = false;
  /** The moment of the picture in the making. */
  private moment = 0;

  constructor(work: TwoPartsWork) { this.work = work; }

  /** Milliseconds of both parts together. */
  get both(): number { return this.parts[0] + this.parts[1]; }

  /** Pictures per second that come at even times. The shorter part waits for the longer one. */
  limit(most: number): number { return Math.min(most, 1000 / (Math.max(...this.parts) * ROOM + BETWEEN_MS)); }

  /** Forget a picture that nobody will complete. */
  drop(): void {
    this.pieces = undefined;
    this.due = false;
  }

  /** A whole picture at once, before the first one in two parts. */
  whole(now: number): void {
    this.drop();
    this.open(this.moment = now);
    while (this.pieces) this.step();
    this.news = this.work.news();
    this.work.done(now);
  }

  /** The first part, up to the finish. `from` is when it began. */
  first(from: number): void {
    if (!this.pieces) this.moment = from;
    this.open(this.moment);
    while (this.pieces && this.next !== this.work.finish) this.step();
    this.due = this.pieces !== undefined;
    if (!this.due) this.work.done(this.moment);
    this.close(0, from);
  }

  /** Complete the picture, and begin the one for the moment `now`. */
  second(now: number, from: number): void {
    if (this.due) {
      this.open(this.moment);
      while (this.pieces) this.step();
      this.work.done(this.moment);
    }
    this.moment = now;
    this.open(now);
    const { clock, last } = this.work;
    // The middle of the next piece decides on which side it is.
    const half = this.both / 2;
    while (this.pieces && this.next !== last && clock() - from + (this.costs.get(this.next) ?? 0) / 2 < half) this.step();
    this.close(1, from);
  }

  /** Go on with a picture, or begin one. A change from outside makes the begun part void. */
  private open(moment: number): void {
    if (this.pieces && this.news === this.work.news()) return;
    this.pieces = this.work.begin(moment);
    this.next = 'begin';
  }

  private step(): void {
    const { work: { clock }, costs, next } = this, from = clock();
    const { done, value } = this.pieces!.next();
    const cost = clock() - from, usual = costs.get(next) ?? cost;
    costs.set(next, usual + (cost - usual) * NEWS);
    if (done) this.pieces = undefined; else this.next = value;
  }

  private close(part: 0 | 1, from: number): void {
    this.news = this.work.news();
    const times = this.times[part];
    times.push(this.work.clock() - from);
    if (times.length > USUAL) times.shift();
    this.parts[part] = [...times].sort((a, b) => a - b)[times.length >> 1];
  }
}
