import { decibels } from './curve.ts';
import type { Echo } from './types.ts';

/** Longest echo in seconds. The rest of a longer one is too quiet to notice. */
const LONGEST = 4;
/** The echo is made until it is this many decibels quieter than at its start. */
const DEPTH = 48;
/** Decibels by which a sound falls in the decay time of a room. */
const DECAY = 60;
const REFLECTIONS = 8;
/** Seconds after the last reflection by which the echo has taken over. */
const SPREAD = 0.04;
/** Samples after which the filter follows the time again. */
const STEP = 64;
/** Samples that are made before the page gets a turn, about half a millisecond. */
const SLICE = 16384;
/** Smallest level that the filter reaches for the high frequencies. */
const DARKEST = 0.003;

/** Decibels from the engine's hundredths. */
const level = (hundredths: number): number => decibels(hundredths / 100);

/** Factor of a filter y += (1 - a) * (x - y) that leaves `gain` at the frequency whose
 * cosine is `cos`. */
export function onePole(gain: number, cos: number): number {
  if (gain >= 0.999) return 0;
  const g = gain * gain, middle = 1 - g * cos, edge = 1 - g;
  return (middle - Math.sqrt(Math.max(0, middle * middle - edge * edge))) / edge;
}

/** Seconds of the recording that stands for the echo of a room. */
export function echoLength({ reflectionsDelay, reverbDelay, decayTime }: Echo): number {
  return Math.min(LONGEST, reflectionsDelay + reverbDelay + Math.max(SPREAD, decayTime * DEPTH / DECAY));
}

/** Answer of a room to one short click, for both ears. The numbers of the room are
 * those of the game, and the course between them is noise: the filter of its sound
 * engine is not in the files. */
export class EchoMaker {
  readonly sides: readonly [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>];
  private readonly echo: Echo;
  private readonly rate: number;
  private at = 0;
  private side = 0;
  private seed = 0x2545f491;
  private high = 0;
  private low = 0;

  constructor(echo: Echo, rate: number) {
    this.echo = echo;
    this.rate = rate;
    const length = Math.ceil(echoLength(echo) * rate);
    this.sides = [new Float32Array(length), new Float32Array(length)];
  }

  private random(): number {
    this.seed ^= this.seed << 13; this.seed ^= this.seed >>> 17; this.seed ^= this.seed << 5;
    return (this.seed >>> 0) / 2 ** 31 - 1;
  }

  /** Make the next part. True when all is done. */
  step(): boolean {
    const { echo, rate } = this;
    const out = this.sides[this.side];
    if (this.at === 0) { this.high = 0; this.low = 0; }
    const start = Math.round((echo.reflectionsDelay + echo.reverbDelay) * rate);
    const fall = Math.log(10) * DECAY / 20 / Math.max(0.1, echo.decayTime);
    // Noise between -1 and 1 has a power of a third. All of it together has the power
    // that the room gives to its echo.
    const first = level(echo.room + echo.reverb) * Math.sqrt(3 * 2 * fall / rate);
    const cos = Math.cos(2 * Math.PI * Math.min(echo.HFReference, rate * 0.45) / rate);
    const dark = level(echo.roomHF), faster = fall * (1 / Math.max(0.1, echo.decayHFRatio) - 1);
    const lows = 1 - level(echo.roomLF), slow = 1 - Math.exp(-2 * Math.PI * echo.LFReference / rate);
    const end = Math.min(out.length, this.at + SLICE);
    let { high, low } = this;
    for (let from = Math.max(this.at, start); from < end;) {
      const to = Math.min(end, from + STEP - (from - start) % STEP);
      const seconds = (from - start) / rate;
      const keep = onePole(Math.max(DARKEST, Math.min(1, dark * Math.exp(-faster * seconds))), cos);
      let now = first * Math.exp(-fall * seconds);
      const next = Math.exp(-fall / rate);
      for (let i = from; i < to; i++) {
        high += (1 - keep) * (this.random() * now - high);
        low += slow * (high - low);
        out[i] = high - lows * low;
        now *= next;
      }
      from = to;
    }
    this.high = high;
    this.low = low;
    this.at = end;
    if (end < out.length) return false;
    this.reflect(out);
    this.at = 0;
    return ++this.side === 2;
  }

  /** The first reflections of the walls. */
  private reflect(out: Float32Array): void {
    const { echo, rate } = this;
    const all = level(echo.room + echo.reflections + echo.roomHF / 2) * Math.sqrt(0.36 / (1 - 0.64 ** REFLECTIONS));
    const span = echo.reverbDelay + SPREAD;
    for (let k = 0; k < REFLECTIONS; k++) {
      const share = k === 0 ? 0 : (k + this.random() * 0.45) / REFLECTIONS;
      const at = Math.round((echo.reflectionsDelay + span * share) * rate);
      if (at < out.length) out[at] += all * 0.8 ** k * (this.random() < 0 ? -1 : 1);
    }
  }
}

/** Seconds of one piece of an echo. The browser prepares a piece in about two
 * milliseconds, and the whole of a long echo would hold up a picture. */
const PIECE = 0.5;

/** An echo that is made in small parts, so that no picture waits for it. The pieces
 * follow each other. */
export async function makeEcho(context: BaseAudioContext, echo: Echo): Promise<AudioBuffer[]> {
  const maker = new EchoMaker(echo, context.sampleRate);
  while (!maker.step()) await new Promise(done => { setTimeout(done); });
  const [left, right] = maker.sides;
  const length = Math.round(PIECE * context.sampleRate), pieces: AudioBuffer[] = [];
  for (let from = 0; from < left.length; from += length) {
    const to = Math.min(left.length, from + length), buffer = context.createBuffer(2, to - from, context.sampleRate);
    buffer.copyToChannel(left.subarray(from, to), 0);
    buffer.copyToChannel(right.subarray(from, to), 1);
    pieces.push(buffer);
  }
  return pieces;
}

/** Most rooms that echo at the same time, and echoes that stay in memory. */
const TOGETHER = 2, KEPT = 6;
/** Seconds in which a room starts and stops to echo. */
const GLIDE = 0.12;

interface Room {
  readonly send: GainNode;
  readonly answer: GainNode;
  readonly pieces: readonly AudioBuffer[];
  /** Pieces that sound already. */
  ready: number;
  weight: number;
  since: number;
  /** Whether the sounds go into it. */
  joined: boolean;
}

/** The rooms in which the listener is. Outside of all of them nothing is computed. */
export class EchoUnit {
  private readonly context: BaseAudioContext;
  private readonly input: AudioNode;
  private readonly output: AudioNode;
  private readonly made = new Map<string, readonly AudioBuffer[] | Promise<void>>();
  private readonly rooms = new Map<string, Room>();

  constructor(context: BaseAudioContext, input: AudioNode, output: AudioNode) {
    this.context = context;
    this.input = input;
    this.output = output;
  }

  get active(): number { let count = 0; for (const { joined } of this.rooms.values()) if (joined) count++; return count; }

  /** Forget the sounds that still ring, for a seek. */
  clear(): void {
    for (const [name, room] of this.rooms) if (room.joined) this.drop(name, room);
  }

  private drop(name: string, room: Room): void {
    this.leave(room);
    room.answer.disconnect();
    this.rooms.delete(name);
  }

  private leave(room: Room): void {
    if (room.joined) this.input.disconnect(room.send);
    room.joined = false;
  }

  /** Give each room its share. Rooms that are not in the list ring out. */
  set(rooms: readonly { readonly name: string; readonly echo: Echo; readonly weight: number }[]): void {
    const now = this.context.currentTime;
    for (const { name, echo, weight } of rooms) {
      const room = this.rooms.get(name) ?? this.open(name, echo);
      if (!room) continue;
      if (!room.joined) {
        // More rooms than usual only while others ring out.
        if (this.active > TOGETHER) continue;
        this.input.connect(room.send);
        room.joined = true;
      }
      this.level(room, weight, now);
    }
    // One piece in each call, the first ones first.
    for (const room of this.rooms.values()) if (room.joined && room.ready < room.pieces.length) { this.extend(room); break; }
    for (const [name, room] of this.rooms) {
      if (!room.joined || rooms.some(other => other.name === name)) continue;
      this.level(room, 0, now);
      // It keeps its pieces, because the listener often comes back.
      if (now - room.since >= LONGEST + 1) this.leave(room);
    }
  }

  private level(room: Room, weight: number, now: number): void {
    if (Math.abs(weight - room.weight) < 0.01 && (weight > 0) === (room.weight > 0)) return;
    room.send.gain.setTargetAtTime(weight, now, GLIDE);
    room.weight = weight;
    room.since = now;
  }

  private open(name: string, echo: Echo): Room | null {
    const pieces = this.made.get(name);
    if (!pieces) {
      this.made.set(name, makeEcho(this.context, echo).then(made => { this.made.set(name, made); }));
      return null;
    }
    if (pieces instanceof Promise) return null;
    this.made.delete(name);
    this.made.set(name, pieces);
    for (const old of this.made.keys()) {
      if (this.made.size <= KEPT) break;
      const room = this.rooms.get(old);
      if (room?.joined || old === name) continue;
      if (room) this.drop(old, room);
      this.made.delete(old);
    }
    const send = this.context.createGain(), answer = this.context.createGain();
    send.gain.value = 0;
    answer.connect(this.output);
    const room: Room = { send, answer, pieces, ready: 0, weight: 0, since: this.context.currentTime, joined: false };
    this.rooms.set(name, room);
    return room;
  }

  /** Add the next piece of an echo, which starts where the one before ends. */
  private extend(room: Room): void {
    const answer = this.context.createConvolver();
    answer.normalize = false;
    answer.buffer = room.pieces[room.ready];
    const wait = room.ready * PIECE;
    if (wait > 0) {
      const delay = this.context.createDelay(LONGEST);
      delay.delayTime.value = wait;
      room.send.connect(delay).connect(answer);
    } else room.send.connect(answer);
    answer.connect(room.answer);
    room.ready++;
  }
}
