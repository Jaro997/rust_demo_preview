// Decides which first step or which line with keys stands above the play bar. The page
// tells it every change, and it says when to ask again.

import { cameraLine, STEPS, type HintLine, type Step } from './hints.ts';
import type { HintLevel } from './settings.ts';
import { showAgain, shownRound, shownTimes } from './shown.ts';
import type { CameraMode } from './store.ts';

/** A line stands this long after a change, and a step at most this long (ms). */
const LINE_MS = 8000, STEP_MS = 10_000;
/** A line helps out when the watched player is away this long, or when a player is
 * highlighted this long (ms). */
const GONE_MS = 2000, AIM_MS = 300;
/** How often a line shows on this PC, and a step that nobody did. */
const LINE_LIMIT = 5, STEP_LIMIT = 2;
/** Flying this long counts as done (ms). */
export const FLOWN_MS = 1000;

export interface Situation {
  readonly level: HintLevel;
  readonly mode: CameraMode;
  /** The mouse turns the camera. */
  readonly look: boolean;
  /** Player view in a direction of the user. */
  readonly looking: boolean;
  readonly playing: boolean;
  /** The watched player is dead, offline, or out of range. */
  readonly gone: boolean;
  /** A player is highlighted, under the pointer or under the crosshair. */
  readonly aim: 'pointer' | 'crosshair' | null;
  /** The player list is open. */
  readonly players: boolean;
  /** Time that the user has flown in this demo (ms). */
  readonly flownMs: number;
}

/** What to show now, one of both or nothing, and the time to ask again, or Infinity. */
export interface Lesson { readonly step: Step | null; readonly line: HintLine | null; readonly at: number }

const stepId = (step: Step): string => `step-${step}`;

/** One teacher for each demo. The counters of `shown.ts` last longer. */
export class Teacher {
  private step: { id: Step; until: number } | null = null;
  /** Steps that have had their time in this demo. */
  private readonly passed = new Set<Step>();
  /** Lines that were counted since they last came, and whether they may show. */
  private readonly counted = new Map<HintLine, boolean>();
  /** The user can start all steps again. */
  private round = shownRound();
  private camera: HintLine | null = null;
  private cameraAt = 0;
  private playing: boolean | null = null;
  private pausedAt = -Infinity;
  private goneAt = Infinity;
  private aimAt = Infinity;

  next(now: number, s: Situation): Lesson {
    if (this.round !== shownRound()) this.startAgain(now);
    this.notice(now, s);
    this.finish(s);
    if (s.level === 'off') return { step: null, line: null, at: Infinity };
    const step = this.stepNow(now, s);
    if (step) return { step: step.id, line: null, at: Math.min(...[step.until, this.goneAt + GONE_MS].filter(time => time > now)) };
    return { step: null, ...this.lineNow(now, s) };
  }

  private startAgain(now: number): void {
    this.round = shownRound();
    this.passed.clear();
    this.counted.clear();
    this.step = null;
    this.cameraAt = now;
  }

  /** Remember when the camera, the hand, the playback, and the players changed. */
  private notice(now: number, s: Situation): void {
    const camera = cameraLine(s.mode, s.look, s.looking);
    if (camera !== this.camera) {
      this.camera = camera;
      this.cameraAt = now;
      this.counted.delete(camera);
    }
    if (this.playing !== null && this.playing && !s.playing) {
      this.pausedAt = now;
      this.counted.delete('pause');
    }
    this.playing = s.playing;
    this.goneAt = s.gone && s.mode !== 'free' ? Math.min(this.goneAt, now) : Infinity;
    this.aimAt = s.aim ? Math.min(this.aimAt, now) : Infinity;
    if (!s.aim) {
      this.counted.delete('aim-pointer');
      this.counted.delete('aim-crosshair');
    }
  }

  /** A step that was done never comes again. */
  private finish(s: Situation): void {
    const done: Record<Step, boolean> = {
      look: s.look,
      fly: s.flownMs >= FLOWN_MS,
      pointer: s.players,
    };
    for (const step of STEPS) {
      if (!done[step] || this.passed.has(step)) continue;
      this.passed.add(step);
      while (showAgain(stepId(step), STEP_LIMIT));
      if (this.step?.id === step) this.step = null;
    }
  }

  private stepNow(now: number, s: Situation): { id: Step; until: number } | null {
    if (this.step && now >= this.step.until) {
      this.passed.add(this.step.id);
      this.step = null;
    }
    // With a free pointer there is no need to bring it back.
    const fits = (step: Step): boolean => step !== 'pointer' || s.look;
    if (this.step && !fits(this.step.id)) this.step = null;
    // The line of an absent player tells first what one can do now.
    if (this.tellsGone(now, s)) return null;
    if (this.step) return this.step;
    const id = STEPS.find(step => !this.passed.has(step) && fits(step) && shownTimes(stepId(step)) < STEP_LIMIT);
    if (!id) return null;
    showAgain(stepId(id), STEP_LIMIT);
    return this.step = { id, until: now + STEP_MS };
  }

  private tellsGone(now: number, s: Situation): boolean {
    const from = this.goneAt + GONE_MS;
    return now >= from && (s.level === 'always' || now < from + LINE_MS);
  }

  private lineNow(now: number, s: Situation): Omit<Lesson, 'step'> {
    const always = s.level === 'always';
    const paused = !s.playing && this.pausedAt >= this.cameraAt;
    const usual: HintLine = paused ? 'pause' : this.camera!;
    const usualUntil = (paused ? this.pausedAt : this.cameraAt) + LINE_MS;
    const goneFrom = this.goneAt + GONE_MS, goneUntil = goneFrom + LINE_MS, aimFrom = this.aimAt + AIM_MS;
    // The next moment at which another line can be right without a new change.
    const at = Math.min(...[usualUntil, goneFrom, goneUntil, aimFrom].filter(time => time > now), Infinity);
    const aim: HintLine = s.aim === 'pointer' ? 'aim-pointer' : 'aim-crosshair';
    if (now >= aimFrom && (always || this.mayShow(aim))) return { line: aim, at };
    if (this.tellsGone(now, s)) return { line: 'gone', at };
    return { line: always || (now < usualUntil && this.mayShow(usual)) ? usual : null, at };
  }

  /** Count a line once for each time that it comes. */
  private mayShow(line: HintLine): boolean {
    let may = this.counted.get(line);
    if (may === undefined) this.counted.set(line, may = showAgain(`line-${line}`, LINE_LIMIT));
    return may;
  }
}
