import type { Vec3 } from '../replay/types.ts';
import { curveAt, levelAt, volumeLevel } from './curve.ts';
import { restOf } from './envelope.ts';
import type { Mixer } from './mixer.ts';
import type { SoundFiles } from './soundFiles.ts';
import { Seeded } from './random.ts';
import type { SoundDefinition, SourceShape, WeightedClip } from './types.ts';

/** Most sounds at once. A raid has more than 40 shots and echoes of shots at a time, and
 * they must not push out the steps. */
export const MAX_VOICES = 96;
/** One of so many voices is for loops. They have their own, because a loop that shots
 * break off again and again is noticed more than one that is missing. */
const LOOPS = 3;
/** A quieter sound is not played: 60 decibels below full level. */
const SILENT = 0.001;
/** A loop must be this much louder than another one to take its place. */
const LOUDER = 1.5;
/** A sound that is this late, in seconds, starts from its beginning all the same. */
const LATE = 0.12;
/** The rest of a recording that is still worth playing, in seconds. */
const REST = 0.3;
/** Seconds in which a sound follows a change of its place. */
const GLIDE = 0.03;
/** Speed of sound in metres per second, and the limits of the change of pitch. */
const SOUND_SPEED = 343, LOWEST = 0.5, HIGHEST = 2;
/** Metres per second above which a thing or the camera was moved, not flown. */
const JUMP = 400;
/** Seconds in which the engine follows a change of speed. An estimate. */
const DOPPLER_GLIDE = 0.1;
/** Seconds in which a sound ends that must stop now. */
const CUT = 0.03;
/** Seconds in which a sound begins that does not start at the beginning of its recording. */
const RISE = 0.006;
/** Voices that each look tests for a wall. They take turns. */
const WALL_TESTS = 6;
/** Seconds in which a sound goes behind a wall and comes out again. An estimate. */
const COVER_GLIDE = 0.08;
/** A level that falls for this many times the wanted seconds has no step at its end. */
const FALL = 1.6;

/** The place of a sound, written to `out`. False when it is not known. */
export type Follow = (out: Vec3) => boolean;

export interface PlayOptions {
  /** Audio time at which the sound starts. */
  readonly at: number;
  readonly place: Readonly<Vec3>;
  readonly follow?: Follow | null;
  readonly seed: number;
  /** Level on top of the one of the definition. */
  readonly gain?: number;
  readonly rate?: number;
  /** The player whose eyes the camera uses makes this sound. */
  readonly own?: boolean;
  /** Sounds of one event do not limit each other. */
  readonly event?: number;
  /** Does not count for the limit of the pool, so that shots do not cut the wind. */
  readonly extra?: boolean;
}

/** Tells whether something solid is between the listener and a place. */
export type Blocked = (place: Readonly<Vec3>) => boolean;

export interface Voice {
  readonly definition: SoundDefinition;
  readonly place: Vec3;
  readonly loop: boolean;
  ended: boolean;
  /** Level and rate that the owner may change while it plays. */
  gain: number;
  rate: number;
}

interface Playing extends Voice {
  readonly shape: SourceShape;
  readonly follow: Follow | null;
  readonly event: number;
  readonly extra: boolean;
  readonly start: number;
  readonly level: number;
  readonly clip: string;
  readonly phase: number;
  /** Second of the recording that sounds at the audio time `since`. */
  offset: number;
  since: number;
  source: AudioBufferSourceNode | null;
  volume: GainNode | null;
  pan: StereoPannerNode | null;
  /** The ways to its group and to the group for sounds behind a wall, when it has both. */
  open: GainNode | null;
  covered: GainNode | null;
  /** Something solid is between it and the listener. */
  hidden: boolean;
  readonly own: boolean;
  /** Level of its group in the mixer, to compare the voices. */
  readonly weight: number;
  /** Values that the nodes have now. */
  heard: number;
  side: number;
  pace: number;
  stopping: boolean;
  /** Change of pitch by movement, from the distance and the time of the last look. */
  shift: number;
  away: number;
  looked: number;
}

export function pickClip(clips: readonly WeightedClip[], random: number): string | null {
  let total = 0;
  for (const [, weight] of clips) total += weight;
  let rest = random * total;
  for (const [clip, weight] of clips) if ((rest -= weight) < 0) return clip;
  return clips.at(-1)?.[0] ?? null;
}

/** The recordings and the source for a listener at this distance. */
export function chooseRange(definition: SoundDefinition, distance: number): { clips: readonly WeightedClip[]; shape: SourceShape | null; far: boolean } {
  let clips = definition.clips, reach = -1;
  for (const far of definition.far) if (distance >= far.distance && far.distance > reach && far.clips.length > 0) { clips = far.clips; reach = far.distance; }
  const [near, distant] = definition.sources;
  return { clips, shape: reach >= 0 ? distant ?? near : near, far: reach >= 0 };
}

/** Pitch of a source that goes away with this many metres per second, or comes nearer
 * when it is negative. */
export function dopplerPitch(speed: number, strength: number): number {
  const slow = SOUND_SPEED + strength * speed;
  return slow <= SOUND_SPEED / HIGHEST ? HIGHEST : Math.max(LOWEST, SOUND_SPEED / slow);
}

export interface Listener { readonly place: Vec3; readonly right: Vec3 }

/** All sounds that play now. */
export class VoicePool {
  readonly listener: Listener = { place: [0, 0, 0], right: [1, 0, 0] };
  /** Fewer voices while the replay runs fast. */
  limit = MAX_VOICES;
  speed = 1;
  /** Off while nothing is heard, so that no sound waits for the time when it is on again. */
  open = true;
  started = 0;
  private readonly voices: Playing[] = [];
  private extras = 0;
  private loops = 0;
  /** Last start of each definition with its place, for the shortest time between two. */
  private readonly last = new Map<SoundDefinition, { at: number; event: number; place: Vec3 }>();
  private readonly random = new Seeded();
  private readonly context: BaseAudioContext;
  private readonly mixer: Mixer;
  private readonly files: SoundFiles;
  private readonly blocked: Blocked;
  /** The voice that is tested next for a wall. */
  private turn = 0;

  constructor(context: BaseAudioContext, mixer: Mixer, files: SoundFiles, blocked: Blocked = () => false) {
    this.context = context;
    this.mixer = mixer;
    this.files = files;
    this.blocked = blocked;
  }

  get count(): number { return this.voices.length; }
  get playing(): readonly Voice[] { return this.voices; }

  distance(place: Readonly<Vec3>): number {
    const { place: ear } = this.listener;
    return Math.hypot(place[0] - ear[0], place[1] - ear[1], place[2] - ear[2]);
  }

  play(definition: SoundDefinition, options: PlayOptions): Voice | null {
    // Before the first picture that moves, the clock has no time for a sound.
    if (!this.open || !Number.isFinite(options.at)) return null;
    const random = this.random.seed(options.seed);
    const distance = this.distance(options.place);
    const { clips, shape } = chooseRange(definition, distance);
    if (!shape) return null;
    const kind = definition.class;
    const own = options.own ?? false;
    // `playsOccluded` counts only for a class that a wall covers at all.
    const hidden = kind !== null && !own && kind.canOcclude && this.blocked(options.place);
    if (hidden && !kind.playsOccluded) return null;
    const volume = definition.volume + random.both() * definition.volumeVariation;
    const rate = definition.pitch + random.both() * definition.pitchVariation;
    const clip = pickClip(clips, random.next());
    if (!clip || rate <= 0) return null;
    const level = volumeLevel(volume) * shape.volume;
    const gain = options.gain ?? 1;
    const output = (own ? kind?.firstPerson : null) ?? (definition.forcedOcclusion ? kind?.occluded : null) ?? kind?.output ?? null;
    const buffer = this.files.clip(clip, staysPoint(shape));
    // A sound that is over already takes the place of no other.
    if (buffer === null || (!(buffer instanceof Promise) && !definition.loop && this.offsetOf(options.at, rate * (options.rate ?? 1), buffer) === null)) return null;
    const weight = this.mixer.levelOf(output);
    const heard = level * gain * levelAt(shape, distance) * (hidden ? kind.occlusionGain : 1);
    if (heard * weight < (definition.loop ? 2 * SILENT : SILENT) || !this.admit(definition, options, heard * weight)) return null;
    const voice: Playing = {
      definition, shape, clip, level, gain, loop: definition.loop, ended: false, stopping: false,
      place: [...options.place], follow: options.follow ?? null, event: options.event ?? options.seed, extra: options.extra ?? false, start: options.at,
      rate: rate * (options.rate ?? 1), phase: definition.randomStart ? random.next() : 0, offset: 0, since: options.at,
      source: null, volume: null, pan: null, open: null, covered: null, hidden, own, weight, heard, side: 0, pace: 1, shift: 1, away: distance, looked: NaN,
    };
    this.voices.push(voice);
    if (voice.extra) this.extras++;
    else if (voice.loop) this.loops++;
    this.started++;
    if (buffer instanceof Promise) void buffer.then(loaded => loaded ? this.begin(voice, loaded, output) : this.end(voice));
    else this.begin(voice, buffer, output);
    return voice;
  }

  /** The limits of the definition and of the whole pool. */
  private admit(definition: SoundDefinition, options: PlayOptions, heard: number): boolean {
    const { voices: limits } = definition;
    const event = options.event ?? options.seed;
    if (!limits.unlimited) {
      const before = definition.loop ? undefined : this.last.get(definition);
      if (before && before.event !== event && Math.abs(options.at - before.at) * this.speed < limits.gap && apart(before.place, options.place) <= limits.range) return false;
      let total = 1, near = 1;
      // A new shot replaces the oldest one. Loops go on, so the quietest gives way.
      const first = (a: Playing, b: Playing | null): boolean => !b || (definition.loop ? loudness(a) < loudness(b) : a.start < b.start);
      let oldest: Playing | null = null, oldestNear: Playing | null = null;
      for (const voice of this.voices) {
        if (voice.definition !== definition || voice.stopping) continue;
        total++;
        if (first(voice, oldest)) oldest = voice;
        if (apart(voice.place, options.place) > limits.range) continue;
        near++;
        if (first(voice, oldestNear)) oldestNear = voice;
      }
      const surplus = near > limits.near ? oldestNear : total > limits.total ? oldest : null;
      if (surplus && definition.loop && loudness(surplus) * LOUDER >= heard) return false;
      if (surplus) this.stop(surplus, limits.fadeOut, options.at);
    }
    const { loop } = definition, places = this.limit / LOOPS;
    if (!options.extra && (loop ? this.loops >= places : this.voices.length - this.extras - this.loops >= this.limit - places)) {
      let quietest: Playing | null = null;
      let least = Infinity;
      for (const voice of this.voices) {
        if (voice.stopping || voice.extra || voice.loop !== loop) continue;
        // The last bit of a shot is worth less than its beginning.
        const loud = loudness(voice) * (loop ? LOUDER : this.restOf(voice));
        if (loud < least) { least = loud; quietest = voice; }
      }
      if (!quietest || least >= heard) return false;
      this.stop(quietest, CUT);
      this.end(quietest);
    }
    const before = this.last.get(definition);
    if (before) { before.at = options.at; before.event = event; copy(options.place, before.place); }
    else this.last.set(definition, { at: options.at, event, place: [...options.place] });
    return true;
  }

  private begin(voice: Playing, buffer: AudioBuffer, output: string | null): void {
    if (voice.ended || voice.stopping) { this.end(voice); return; }
    const { context } = this;
    const pace = voice.rate * Math.min(this.speed, 1);
    const offset = voice.loop ? voice.phase * buffer.duration : this.offsetOf(voice.start, voice.rate, buffer);
    if (offset === null) { this.end(voice); return; }
    const source = context.createBufferSource(), volume = context.createGain(), pan = context.createStereoPanner();
    source.buffer = buffer;
    source.loop = voice.loop;
    source.playbackRate.value = pace;
    // A sound at a place is one point, so both sides of its recording become one.
    const distance = this.distance(voice.place);
    if (isPoint(voice.shape, distance)) { volume.channelCount = 1; volume.channelCountMode = 'explicit'; }
    voice.heard = this.levelOf(voice, distance);
    voice.side = this.sideOf(voice, distance, 0);
    voice.pace = pace;
    const start = Math.max(voice.start, context.currentTime);
    if (offset > 0 || voice.loop) {
      // In the middle of a recording, and in a loop, the first sample is not zero.
      volume.gain.setValueAtTime(0, context.currentTime);
      volume.gain.setTargetAtTime(voice.heard, start, RISE / 3);
    } else volume.gain.value = voice.heard;
    pan.pan.value = voice.side;
    source.connect(volume).connect(pan);
    this.route(voice, pan, output);
    voice.source = source;
    voice.volume = volume;
    voice.pan = pan;
    source.onended = () => this.end(voice);
    voice.offset = offset;
    voice.since = start;
    source.start(start, offset);
  }

  /** Connect a voice with its group, and with the one for sounds behind a wall. */
  private route(voice: Playing, pan: StereoPannerNode, output: string | null): void {
    const kind = voice.definition.class, behind = kind?.occluded ?? null;
    if (!kind?.canOcclude || voice.own || behind === null || behind === output) { pan.connect(this.mixer.input(output)); return; }
    const open = this.context.createGain(), covered = this.context.createGain();
    open.gain.value = voice.hidden ? 0 : 1;
    covered.gain.value = voice.hidden ? 1 : 0;
    pan.connect(open).connect(this.mixer.input(output));
    pan.connect(covered).connect(this.mixer.input(behind));
    voice.open = open;
    voice.covered = covered;
  }

  /** Test some voices for a wall. The listener walks around it, and doors open. */
  private lookForWalls(now: number): void {
    const { voices } = this;
    for (let left = voices.length, tests = WALL_TESTS; left > 0 && tests > 0; left--) {
      const voice = voices[this.turn = (this.turn + 1) % voices.length];
      if (!voice.definition.class?.canOcclude || voice.own || voice.stopping || !voice.source) continue;
      tests--;
      const hidden = this.blocked(voice.place);
      if (hidden === voice.hidden) continue;
      voice.hidden = hidden;
      voice.open?.gain.setTargetAtTime(hidden ? 0 : 1, now, COVER_GLIDE);
      voice.covered?.gain.setTargetAtTime(hidden ? 1 : 0, now, COVER_GLIDE);
    }
  }

  /** Where in its recording a single sound starts now, or null when it is over. */
  private offsetOf(start: number, rate: number, buffer: AudioBuffer): number | null {
    const late = this.context.currentTime - start;
    if (late <= LATE) return 0;
    const offset = late * rate * this.speed;
    return offset > buffer.duration - REST || restOf(buffer, offset) === 0 ? null : offset;
  }

  /** Second of the recording that sounds now. */
  private secondOf({ offset, since, pace }: Playing): number {
    return offset + Math.max(0, this.context.currentTime - since) * pace;
  }

  /** How loud the rest of a single sound gets, as a share of the whole. */
  private restOf(voice: Playing): number {
    const buffer = voice.source?.buffer;
    return buffer ? restOf(buffer, this.secondOf(voice)) : 1;
  }

  private levelOf(voice: Playing, distance: number): number {
    return voice.level * voice.gain * levelAt(voice.shape, distance) * (voice.hidden ? voice.definition.class?.occlusionGain ?? 1 : 1);
  }

  /** Where the sound is between the left (-1) and the right side (1). */
  private sideOf({ place, shape }: Playing, distance: number, played: number): number {
    if (distance < 0.01) return 0;
    const { place: ear, right } = this.listener;
    const side = ((place[0] - ear[0]) * right[0] + (place[1] - ear[1]) * right[1] + (place[2] - ear[2]) * right[2]) / distance;
    const at = distance / shape.max;
    const blend = shape.blend ? curveAt(shape.blend, at) : 1;
    // The part that widens a shot sets the width of the source all the time. The source of
    // the shots has a full circle itself, which nobody ever hears.
    const spread = shape.widen ? curveAt(shape.widen, played) : shape.spread ? curveAt(shape.spread, at) : 0;
    // Nearer than the nearest distance of the source, a sound is around the listener.
    const near = Math.min(1, distance / Math.max(shape.min, 0.01));
    return Math.max(-1, Math.min(1, side * blend * Math.max(0, 1 - 2 * spread) * near));
  }

  /** Pitch from the movement between the sound and the listener. */
  private shiftOf(voice: Playing, distance: number, now: number): number {
    const { doppler } = voice.definition;
    const engine = voice.shape.doppler ?? 0, strength = engine + (doppler?.[0] ?? 0);
    if (strength === 0 || !voice.follow) return 1;
    // The clock of the audio runs on when the replay is slower or faster.
    const seconds = (now - voice.looked) * this.speed, speed = (distance - voice.away) / seconds;
    voice.away = distance;
    voice.looked = now;
    if (!(seconds > 0) || Math.abs(speed) > JUMP) return voice.shift;
    const follow = Math.max(doppler?.[1] ?? 0, engine > 0 ? 1 / DOPPLER_GLIDE : 0);
    voice.shift += (dopplerPitch(speed, strength) - voice.shift) * (1 - Math.exp(-seconds * follow));
    return voice.shift;
  }

  /** Move all sounds with their entities. Runs some times per second. */
  update(): void {
    const now = this.context.currentTime;
    const slow = Math.min(this.speed, 1);
    this.lookForWalls(now);
    for (const voice of this.voices) {
      if (voice.follow && !voice.follow(voice.place) && voice.loop) this.stop(voice);
      const { volume, pan, source } = voice;
      if (!volume || !pan || !source || voice.stopping) continue;
      // The silence at the end of a recording needs no voice.
      if (!voice.loop && this.restOf(voice) === 0) { this.stop(voice, CUT); continue; }
      const distance = this.distance(voice.place);
      const heard = this.levelOf(voice, distance);
      if (voice.loop && heard * voice.weight < SILENT) { this.stop(voice, 0.2); continue; }
      const played = source.buffer && !voice.loop ? this.secondOf(voice) / source.buffer.duration : 0;
      const side = this.sideOf(voice, distance, played), pace = voice.rate * this.shiftOf(voice, distance, now) * slow;
      if (Math.abs(heard - voice.heard) > 0.01 * voice.heard + 0.0002) {
        volume.gain.setTargetAtTime(heard, now, GLIDE);
        voice.heard = heard;
      }
      if (Math.abs(side - voice.side) > 0.01) {
        pan.pan.setTargetAtTime(side, now, GLIDE);
        voice.side = side;
      }
      if (Math.abs(pace - voice.pace) > 0.002) {
        source.playbackRate.setTargetAtTime(pace, now, GLIDE);
        voice.offset = this.secondOf(voice);
        voice.since = Math.max(voice.since, now);
        voice.pace = pace;
      }
    }
  }

  /** End a sound within some seconds. */
  stop(voice: Voice, seconds = 0.05, from = 0): void {
    const known = voice as Playing;
    if (known.ended || known.stopping) return;
    known.stopping = true;
    if (!known.source || !known.volume) return;
    // The clock of the replay may have no time yet.
    const now = this.context.currentTime, start = from > now ? from : now;
    known.volume.gain.setTargetAtTime(0, start, seconds / 4);
    known.source.stop(start + seconds * FALL);
  }

  /** End everything, for a seek or another replay. */
  stopAll(): void {
    // While the audio stands still, a sound that fades would be heard when it goes on.
    const stands = this.context.state !== 'running';
    for (const voice of [...this.voices]) {
      this.stop(voice, CUT);
      if (stands) voice.volume?.disconnect();
      this.end(voice);
    }
    this.last.clear();
  }

  private end(voice: Playing): void {
    if (voice.ended) return;
    voice.ended = true;
    const index = this.voices.indexOf(voice);
    if (index < 0) return;
    if (voice.extra) this.extras--;
    else if (voice.loop) this.loops--;
    this.voices[index] = this.voices[this.voices.length - 1];
    this.voices.pop();
  }
}

/** Whether a sound is heard from one point, and not from around the listener. */
function isPoint({ blend, spread, widen, max }: SourceShape, distance: number): boolean {
  const width = widen ? Math.max(...widen.map(([, share]) => share)) : spread ? curveAt(spread, distance / max) : 0;
  return (blend ? curveAt(blend, distance / max) : 1) > 0.5 && width < 0.5;
}

/** Whether that is so at every distance. */
export function staysPoint({ blend, spread, widen }: SourceShape): boolean {
  return (blend?.every(([, share]) => share > 0.5) ?? true) && ((widen ?? spread)?.every(([, share]) => share < 0.5) ?? true);
}

const loudness = (voice: Playing): number => voice.heard * voice.weight;

const apart = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function copy(from: Readonly<Vec3>, to: Vec3): void { to[0] = from[0]; to[1] = from[1]; to[2] = from[2]; }
