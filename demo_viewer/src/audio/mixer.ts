import { decibels } from './curve.ts';
import { EchoUnit } from './echo.ts';
import type { MixerFilter, MixerGroup } from './types.ts';

/** An estimate: the mixer of the game does not store a ratio for its compressor. */
const COMPRESSOR_RATIO = 2.5;
/** Frequencies above this pass every filter of the game. */
const HIGHEST = 21000;
const VOICES = 'Player Voices', EXPLOSIONS = 'Explosions', AMBIENCE = 'Ambience';
/** Seconds in which the sound changes when the ears go under water. */
const DIVE = 0.1;
/** Seconds in which everything closes before the audio stops. */
export const SHUT = 0.02;

/** The browser raises the level behind each compressor by this many decibels. */
export function browserMakeup(threshold: number, ratio: number): number { return (threshold / ratio - threshold) * 0.6; }

/** Decibels by which a level above the threshold is lowered, with a soft bend. */
export function duckedBy(level: number, threshold: number, ratio: number, knee: number): number {
  const over = level - threshold, slope = 1 - 1 / ratio;
  if (over <= -knee / 2) return 0;
  return over < knee / 2 ? slope * (over + knee / 2) ** 2 / (2 * knee) : slope * over;
}

/** How loud the game is, as shares of its full level. */
export interface GameVolumes { readonly master: number; readonly game: number; readonly voices: number }

/** Used when the game has no settings on this PC. An estimate: 10 decibels below full. */
const USUAL = 0.3162;

/** The volumes from the settings of the game (`audio.master`, `audio.game`, `audio.voices`).
 * An estimate: each is the share of the level in its group of the mixer, which has a
 * parameter for each of them, and no more than all of it, to be kind to ears. */
export function gameVolumes(set: Partial<GameVolumes> | null): GameVolumes {
  const share = (value: number | undefined, otherwise: number): number => value === undefined ? otherwise : Math.max(0, Math.min(1, value));
  return { master: share(set?.master, USUAL), game: share(set?.game, 1), voices: share(set?.voices, 1) };
}

const valueOf = (filter: MixerFilter, name: string, otherwise: number): number =>
  filter.values.find(([key]) => key === name)?.[1] ?? otherwise;

/** The mixer of the game with its groups, levels, and filters. A group becomes audio
 * nodes when the first sound uses it. */
export class Mixer {
  readonly game: GainNode;
  readonly voice: GainNode;
  readonly master: GainNode;
  /** Wind, waves, and animals, which have a level of their own in the settings. */
  readonly ambience: GainNode;
  /** The rooms around the listener. */
  readonly echoes: EchoUnit;
  /** Everything that goes to the speakers. */
  readonly output: AudioNode;
  private readonly gate: GainNode;
  /** Everything of the world goes through here, open or as under water. */
  private readonly surface: BiquadFilterNode;
  private readonly deep: number;
  private dived = false;
  private readonly context: BaseAudioContext;
  private readonly groups: readonly MixerGroup[];
  private readonly inputs = new Map<number, AudioNode>();
  private readonly numbers = new Map<string, number>();
  /** Lowers the world while explosions are loud. */
  private duck: { gain: GainNode; meter: AnalyserNode; samples: Float32Array<ArrayBuffer>; filter: MixerFilter; lowered: number } | null = null;

  /** `deep` is the highest frequency that is heard under water. */
  constructor(context: BaseAudioContext, groups: readonly MixerGroup[], target: AudioNode = context.destination, deep = 1572) {
    this.context = context;
    this.groups = groups;
    groups.forEach((group, index) => this.numbers.set(group.id, index));
    this.game = context.createGain();
    this.voice = context.createGain();
    this.master = context.createGain();
    // Many loud sounds at once must not crackle. Below its threshold it does nothing.
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = -3;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.1;
    const level = context.createGain();
    level.gain.value = decibels(-browserMakeup(-3, 20));
    this.ambience = context.createGain();
    this.deep = deep;
    this.surface = context.createBiquadFilter();
    this.surface.type = 'lowpass';
    this.surface.frequency.value = context.sampleRate / 2;
    this.surface.Q.value = -3.01;
    this.game.connect(this.surface).connect(this.master);
    this.voice.connect(this.master);
    // In the game each source gives its full level to the room, voices as well.
    const rooms = context.createGain();
    this.surface.connect(rooms);
    this.voice.connect(rooms);
    this.echoes = new EchoUnit(context, rooms, this.master);
    this.gate = context.createGain();
    this.master.connect(limiter).connect(level).connect(this.gate).connect(target);
    this.output = this.gate;
    this.warmUp(limiter);
  }

  /** A compressor of the browser starts closed and opens with its first sound. This one
   * is too quiet to be heard. */
  private warmUp(compressor: DynamicsCompressorNode): void {
    const source = this.context.createConstantSource();
    source.offset.value = 1e-5;
    source.connect(compressor);
    source.start();
    source.stop(this.context.currentTime + 1);
  }

  /** Close everything before the audio stops, and open it when it goes on. A wave that
   * breaks off is a click. */
  shut(closed: boolean): void {
    const { gain } = this.gate, now = this.context.currentTime;
    gain.cancelScheduledValues(now);
    gain.setTargetAtTime(closed ? 0 : 1, now, SHUT / 5);
  }

  /** Put the ears under water or above it. */
  dive(under: boolean): void {
    if (under === this.dived) return;
    this.dived = under;
    this.surface.frequency.setTargetAtTime(under ? this.deep : this.context.sampleRate / 2, this.context.currentTime, DIVE);
  }

  /** Where a sound of this group goes in. */
  input(id: string | null): AudioNode {
    const index = id === null ? undefined : this.numbers.get(id);
    return index === undefined ? this.game : this.group(index);
  }

  /** Level of a group with all groups above it. Its filters are left out. */
  levelOf(id: string | null): number {
    let level = 0;
    let at = id === null ? null : this.numbers.get(id) ?? null;
    for (let depth = 0; at !== null && depth < 16; depth++) {
      level += this.groups[at].level;
      at = this.groups[at].parent;
    }
    return decibels(level);
  }

  private group(index: number): AudioNode {
    const known = this.inputs.get(index);
    if (known) return known;
    const group = this.groups[index];
    const { context } = this;
    const input = context.createGain();
    this.inputs.set(index, input);
    let last: AudioNode = input;
    const add = <T extends AudioNode>(node: T): T => { last.connect(node); last = node; return node; };
    for (const filter of group.filters) this.addFilter(filter, add);
    add(context.createGain()).gain.value = decibels(group.level);
    if (group.name === EXPLOSIONS) this.listen(last);
    if (group.name === AMBIENCE) add(this.ambience);
    last.connect(group.name === VOICES ? this.voice : group.parent === null ? this.game : this.group(group.parent));
    return input;
  }

  private addFilter(filter: MixerFilter, add: <T extends AudioNode>(node: T) => T): void {
    const { context } = this;
    const cut = valueOf(filter, 'Cutoff freq', filter.kind === 'Lowpass' ? 22000 : 10);
    if ((filter.kind === 'Lowpass' && cut < HIGHEST) || (filter.kind === 'Highpass' && cut > 10)) {
      const node = add(context.createBiquadFilter());
      node.type = filter.kind === 'Lowpass' ? 'lowpass' : 'highpass';
      node.frequency.value = cut;
      node.Q.value = 20 * Math.log10(valueOf(filter, 'Resonance', 1) * Math.SQRT1_2);
    } else if (filter.kind === 'ParamEQ') {
      const gain = valueOf(filter, 'Frequency gain', 1), octaves = valueOf(filter, 'Octave range', 1);
      if (gain === 1) return;
      const node = add(context.createBiquadFilter());
      node.type = 'peaking';
      node.frequency.value = Math.min(valueOf(filter, 'Center freq', 8000), context.sampleRate / 2);
      node.Q.value = Math.sqrt(2 ** octaves) / (2 ** octaves - 1);
      node.gain.value = 20 * Math.log10(Math.max(gain, 0.001));
    } else if (filter.kind === 'Compressor') {
      const node = add(context.createDynamicsCompressor());
      const threshold = valueOf(filter, 'Threshold', 0);
      node.threshold.value = threshold;
      node.knee.value = 0;
      node.ratio.value = COMPRESSOR_RATIO;
      node.attack.value = valueOf(filter, 'Attack', 50) / 1000;
      node.release.value = valueOf(filter, 'Release', 50) / 1000;
      this.warmUp(node);
      add(context.createGain()).gain.value = decibels(valueOf(filter, 'Make up gain', 0) - browserMakeup(threshold, COMPRESSOR_RATIO));
    } else if (filter.kind === 'Duck Volume' && valueOf(filter, 'Ratio', 1) > 1) {
      this.duck = { gain: add(context.createGain()), meter: this.duck?.meter ?? context.createAnalyser(), samples: new Float32Array(1024), filter, lowered: 0 };
      this.duck.meter.fftSize = 1024;
    }
  }

  /** Measure the group that lowers the others. */
  private listen(node: AudioNode): void {
    const world = this.groups.findIndex(group => group.filters.some(filter => filter.kind === 'Duck Volume' && valueOf(filter, 'Ratio', 1) > 1));
    if (world < 0) return;
    this.group(world);
    if (this.duck) node.connect(this.duck.meter);
  }

  /** Follow the level of the explosions. Runs some times per second. */
  update(): void {
    const { duck } = this;
    if (!duck) return;
    duck.meter.getFloatTimeDomainData(duck.samples);
    let sum = 0;
    for (let i = 0; i < duck.samples.length; i++) sum += duck.samples[i] * duck.samples[i];
    const level = 10 * Math.log10(sum / duck.samples.length + 1e-10);
    const lower = duckedBy(level, valueOf(duck.filter, 'Threshold', -10), valueOf(duck.filter, 'Ratio', 2), valueOf(duck.filter, 'Knee', 10));
    if (Math.abs(lower - duck.lowered) < 0.1) return;
    // The time constant is a third of the time in which the change is nearly complete.
    const seconds = valueOf(duck.filter, lower > duck.lowered ? 'Attack Time' : 'Release Time', 0.1) / 3;
    duck.gain.gain.setTargetAtTime(decibels(-lower), this.context.currentTime, seconds);
    duck.lowered = lower;
  }
}
