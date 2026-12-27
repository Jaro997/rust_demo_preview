import type { Vec3 } from '../replay/types.ts';
import { curveAt } from './curve.ts';
import { Seeded, textSeed } from './random.ts';
import type { GroundSurface } from './surface.ts';
import type { AmbientEmitter, AmbientEntry, AmbientSounds, SoundDefinition } from './types.ts';
import type { Voice, VoicePool } from './voicePool.ts';

/** What the air is like. The demo gives the hour, but not the weather, so the rest is an
 * estimate: a calm day without rain. */
export interface Weather { hour: number; wind: number; rain: number; snow: number; waves: number }
export const CALM: Readonly<Weather> = { hour: 12, wind: 0.2, rain: 0, snow: 0, waves: 0.5 };

/** Bits of the surroundings in the game. */
export const UNDERGROUND = 1, OUTDOOR = 4;

export interface Spot {
  readonly biome: number;
  readonly ground: number;
  readonly place: number;
}

/** Milliseconds between two looks at what fits a place. */
const LOOK_MS = 500;
/** Seconds in which the sounds come back after a seek. */
const RETURN = 0.8;
/** Milliseconds of the replay after which a longer gap counts as a seek. */
const GAP_MS = 5000;
/** The rain needs the weather, and the first one replaces the others in the deep. */
const UNUSED = ['rainambienceemitter'];
const WAVES = 'waves';

const within = (value: number, [least, most]: readonly [number, number]): boolean => value >= least && value <= most;

/** How well a sound fits a place and an hour, or null when it does not. */
export function rankOf(entry: AmbientEntry, { biome, ground, place }: Spot, weather: Readonly<Weather>): number | null {
  if ((entry.biomes & biome) === 0 || (entry.ground & ground) === 0) return null;
  if (entry.place !== undefined && (entry.place & place) === 0) return null;
  if (!within(weather.rain, entry.rain) || !within(weather.wind, entry.wind) || !within(weather.snow, entry.snow) || !within(weather.waves, entry.waves)) return null;
  return entry.hours.length > 0 ? curveAt(entry.hours, weather.hour) : 0;
}

/** The loop for a place: the one with the highest rank, and the last of several. The
 * later ones in the lists of the game are the more special ones. */
export function chooseLoop(entries: readonly AmbientEntry[], spot: Spot, weather: Readonly<Weather>): AmbientEntry | null {
  let best: AmbientEntry | null = null, most = -Infinity;
  for (const entry of entries) {
    const rank = rankOf(entry, spot, weather);
    if (rank !== null && rank >= most) { best = entry; most = rank; }
  }
  return best;
}

interface Loop { readonly definition: SoundDefinition; voice: Voice | null; gain: number }

/** One emitter near the listener. It goes along with the camera. */
interface Emitter {
  readonly kind: AmbientEmitter;
  readonly offset: Readonly<Vec3>;
  readonly seed: number;
  definition: SoundDefinition | null;
  readonly loops: Loop[];
}

/** Wind, birds, crickets, waves, and caves around the listener. */
export class Ambience {
  weather: Weather = { ...CALM };
  private readonly sounds: AmbientSounds;
  private readonly pool: VoicePool;
  private readonly emitters: Emitter[] = [];
  private readonly random = new Seeded();
  /** Time of the replay at which each single sound comes next. */
  private readonly due = new Map<AmbientEntry, number>();
  private surface: GroundSurface | null = null;
  private poseMs = NaN;
  private lookedMs = -Infinity;
  /** Seconds until which loops start fast. */
  private hurry = 0;
  private seed = 1;

  constructor(sounds: AmbientSounds, pool: VoicePool) {
    this.sounds = sounds;
    this.pool = pool;
    for (const [name, kind] of Object.entries(sounds.emitters)) if (!UNUSED.includes(name)) this.around(name, kind);
    // The emitters of the waves are like those of the sea, three at ten metres.
    const sea = sounds.emitters.oceanambienceemitter;
    if (sea && sounds.waves.length > 0) this.around(WAVES, { ...sea, count: 3, loops: [], stings: [] });
  }

  private around(name: string, kind: AmbientEmitter): void {
    const seed = textSeed(name);
    for (let k = 0; k < kind.count; k++) {
      const angle = 2 * Math.PI * (k / kind.count + this.random.seed(seed).next());
      const offset: Vec3 = [Math.cos(angle) * kind.distance, 0, Math.sin(angle) * kind.distance];
      this.emitters.push({ kind, offset, seed: seed + k, definition: null, loops: [] });
    }
  }

  setGround(surface: GroundSurface | null): void { this.surface = surface; }

  /** The voices have ended, for a seek. */
  clear(): void {
    this.due.clear();
    this.poseMs = NaN;
    this.lookedMs = -Infinity;
    for (const emitter of this.emitters) { emitter.loops.length = 0; emitter.definition = null; }
  }

  /** Runs some times per second. `under` tells whether the ears are under water, and
   * `deep` whether they are below the ground. */
  update(poseMs: number, at: number, under: boolean, deep: boolean): void {
    const { surface } = this;
    if (!surface) return;
    const passed = poseMs - this.poseMs;
    if (!(passed >= 0 && passed < GAP_MS)) { this.due.clear(); this.hurry = RETURN; }
    const seconds = passed >= 0 && passed < GAP_MS ? passed / 1000 : 0;
    this.poseMs = poseMs;
    if (Math.abs(poseMs - this.lookedMs) >= LOOK_MS) {
      this.lookedMs = poseMs;
      for (const emitter of this.emitters) this.look(emitter, surface, under, deep);
      this.sting(surface, poseMs, at, under, deep);
    }
    this.hurry -= seconds;
    for (const emitter of this.emitters) this.fade(emitter, seconds, at);
  }

  private spot(surface: GroundSurface, offset: Readonly<Vec3>, deep: boolean): Spot {
    const { place } = this.pool.listener;
    const x = -(place[0] + offset[0]), z = place[2] + offset[2];
    return { biome: surface.biomeAt(x, z), ground: surface.groundAt(x, z), place: deep ? UNDERGROUND : OUTDOOR };
  }

  private look(emitter: Emitter, surface: GroundSurface, under: boolean, deep: boolean): void {
    const { kind, offset } = emitter;
    let definition: SoundDefinition | null = null;
    if (under ? kind.underwater : kind.above) {
      const spot = this.spot(surface, offset, deep);
      if (kind.loops.length > 0) {
        const entry = chooseLoop(kind.loops, spot, this.weather);
        const name = entry?.sounds[emitter.seed % entry.sounds.length];
        definition = name === undefined ? null : this.sounds.definitions[name] ?? null;
      } else if (!deep && chooseLoop(this.sounds.emitters.oceanambienceemitter?.loops ?? [], spot, this.weather)?.sounds.length) {
        const layer = this.sounds.waves.find(({ gain }) => curveAt(gain, this.weather.waves) > 0.5);
        definition = layer ? this.sounds.definitions[layer.definition] ?? null : null;
      }
    }
    emitter.definition = definition?.loop ? definition : null;
    if (emitter.definition && !emitter.loops.some(loop => loop.definition === emitter.definition)) emitter.loops.push({ definition: emitter.definition, voice: null, gain: 0 });
  }

  private fade(emitter: Emitter, seconds: number, at: number): void {
    const step = seconds / (this.hurry > 0 ? RETURN : Math.max(0.1, emitter.kind.fade));
    const { loops, offset } = emitter;
    for (let i = loops.length - 1; i >= 0; i--) {
      const loop = loops[i], wanted = loop.definition === emitter.definition;
      loop.gain = Math.max(0, Math.min(1, loop.gain + (wanted ? step : -step)));
      if (loop.voice?.ended) loop.voice = null;
      if (!wanted && loop.gain === 0) {
        if (loop.voice) this.pool.stop(loop.voice);
        loops.splice(i, 1);
      } else if (loop.voice) loop.voice.gain = loop.gain;
      else if (loop.gain > 0) {
        const { place } = this.pool.listener;
        loop.voice = this.pool.play(loop.definition, {
          at, place: [place[0] + offset[0], place[1], place[2] + offset[2]], seed: emitter.seed, event: emitter.seed, gain: loop.gain, extra: true,
          follow: out => { out[0] = place[0] + offset[0]; out[1] = place[1]; out[2] = place[2] + offset[2]; return true; },
        });
      }
    }
  }

  /** Birds, wolves, and drops of water from time to time. */
  private sting(surface: GroundSurface, poseMs: number, at: number, under: boolean, deep: boolean): void {
    for (const emitter of this.emitters) {
      const { kind, offset } = emitter;
      // The emitters of a kind share their single sounds.
      if (kind.stings.length === 0 || (under ? !kind.underwater : !kind.above) || this.emitters.find(other => other.kind === kind) !== emitter) continue;
      const spot = this.spot(surface, offset, deep);
      for (const entry of kind.stings) {
        const random = this.random.seed(++this.seed);
        const pause = (entry.pause[0] + random.next() * (entry.pause[1] - entry.pause[0])) * 1000;
        const due = this.due.get(entry);
        // The first one comes somewhere in its pause, so that not all start together.
        if (due === undefined) { this.due.set(entry, poseMs + pause * random.next()); continue; }
        if (poseMs < due) continue;
        this.due.set(entry, poseMs + pause);
        const rank = rankOf(entry, spot, this.weather);
        const definition = this.sounds.definitions[entry.sounds[Math.floor(random.next() * entry.sounds.length)] ?? ''];
        if (rank === null || rank < 0 || !definition || definition.loop) continue;
        const angle = random.next() * 2 * Math.PI, { place } = this.pool.listener;
        this.pool.play(definition, { at, seed: this.seed, extra: true, place: [place[0] + Math.cos(angle) * kind.distance, place[1], place[2] + Math.sin(angle) * kind.distance] });
      }
    }
  }
}
