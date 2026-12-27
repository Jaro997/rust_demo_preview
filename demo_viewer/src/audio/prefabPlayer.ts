import type { Vec3 } from '../replay/types.ts';
import { Seeded } from './random.ts';
import type { SoundFiles } from './soundFiles.ts';
import type { PrefabSounds, SoundDefinition, SourceShape, StepForce } from './types.ts';
import { staysPoint, type Follow, type Voice, type VoicePool } from './voicePool.ts';

/** One use of an effect prefab. */
export interface EffectUse {
  readonly tMs: number;
  readonly place: Readonly<Vec3>;
  readonly follow?: Follow | null;
  readonly seed: number;
  readonly gain?: number;
  readonly own?: boolean;
  readonly force?: StepForce;
}

/** Plays what a prefab or a field of it asks for. */
export class PrefabPlayer {
  readonly files: SoundFiles;
  readonly pool: VoicePool;
  private readonly random = new Seeded();
  private readonly at: (tMs: number) => number;

  constructor(files: SoundFiles, pool: VoicePool, at: (tMs: number) => number) {
    this.files = files;
    this.pool = pool;
    this.at = at;
  }

  /** Load a prefab and its recordings ahead of their first use. Loops are long, and
   * nobody notices one that begins a little later. */
  prepare(prefab: string): void {
    this.files.withPrefab(prefab, ({ definitions }) => { for (const definition of Object.values(definitions)) if (!definition.loop) this.load(definition); });
  }

  /** Load the recordings of a sound ahead, also those for far listeners. */
  load({ sources: [near, far], clips, far: ranges }: SoundDefinition): void {
    const ask = (list: SoundDefinition['clips'], shape: SourceShape | null): void => {
      if (shape) for (const [clip] of list) this.files.preload(clip, staysPoint(shape));
    };
    ask(clips, near);
    for (const range of ranges) ask(range.clips, far ?? near);
  }

  /** Audio time of a time of the replay. */
  time(tMs: number): number { return this.at(tMs); }

  /** An effect of the game: everything that its prefab plays when it appears. */
  effect(prefab: string, use: EffectUse): void {
    this.files.withPrefab(prefab, sounds => this.play(sounds, use), true);
  }

  private play(sounds: PrefabSounds, use: EffectUse): void {
    if (sounds.reach !== undefined && this.pool.distance(use.place) > sounds.reach) return;
    const step = sounds.steps?.[use.force ?? 'medium'];
    if (step) this.sound(sounds.definitions[step], use);
    sounds.players.forEach((player, index) => {
      const random = this.random.seed(use.seed, index + 1);
      const [least, most] = player.delay;
      const wait = least + random.next() * Math.max(0, most - least);
      const { offset } = player;
      const place: Vec3 = [use.place[0] - offset[0], use.place[1] + offset[1], use.place[2] + offset[2]];
      this.sound(sounds.definitions[player.definition], { ...use, place, tMs: use.tMs + wait * 1000 }, index + 1);
    });
  }

  sound(definition: SoundDefinition | undefined, use: EffectUse, part = 0): Voice | null {
    // An effect does not tell when its loop ends, so only an entity plays loops.
    if (!definition || definition.loop) return null;
    return this.pool.play(definition, {
      at: this.at(use.tMs), place: use.place, follow: use.follow, seed: Math.imul(use.seed, 31) + part, event: use.seed,
      gain: use.gain, own: use.own,
    });
  }

  /** A loop from a field of a prefab. The caller ends it. */
  loop(sounds: PrefabSounds, field: string, use: EffectUse): Voice | null {
    const definition = sounds.definitions[sounds.fields[field]?.[0] ?? ''];
    if (!definition?.loop) return null;
    return this.pool.play(definition, { at: this.at(use.tMs), place: use.place, follow: use.follow, seed: use.seed, event: use.seed, gain: use.gain, own: use.own });
  }

  /** One of the definitions in a field of a prefab. */
  field(sounds: PrefabSounds, field: string, use: EffectUse, index = 0): boolean {
    const definition = sounds.definitions[sounds.fields[field]?.[index] ?? ''];
    if (!definition) return false;
    this.sound(definition, use);
    return true;
  }
}
