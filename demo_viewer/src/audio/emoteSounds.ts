import type { Components, EntityKey, Vec3 } from '../replay/types.ts';
import type { PrefabPlayer } from './prefabPlayer.ts';
import { textSeed } from './random.ts';
import type { GestureSounds, SoundWorld } from './types.ts';
import type { Voice } from './voicePool.ts';

type Emote = NonNullable<Components['emote']>;

/** Height of the hands over the feet, in metres. An estimate. */
const HANDS = 1.3;
/** Seconds in which the sounds of a cancelled emote fade. An estimate. */
const FADE = 0.15;
/** A sound that should have begun this long ago is over, in milliseconds. */
const PAST_MS = 6000;

interface Performer {
  readonly emote: Emote;
  /** The next call of the gesture. */
  next: number;
  readonly voices: Voice[];
}

/** Snaps, claps, and slaps of the emotes, at the moments that their movements give. */
export class EmoteSounds {
  private readonly world: SoundWorld;
  private readonly player: PrefabPlayer;
  private readonly sounds: GestureSounds;
  private readonly performers = new Map<EntityKey, Performer>();

  constructor(world: SoundWorld, player: PrefabPlayer, sounds: GestureSounds) {
    this.world = world;
    this.player = player;
    this.sounds = sounds;
  }

  /** The emote of a player at this moment. */
  see(entity: EntityKey, emote: Emote | null): void {
    const known = this.performers.get(entity);
    if (known && emote && known.emote.id === emote.id && known.emote.startMs === emote.startMs) return;
    if (known) this.remove(entity);
    const gesture = emote && this.sounds.gestures[emote.id];
    if (!gesture) return;
    this.performers.set(entity, { emote, next: 0, voices: [] });
    for (const { sound } of gesture.calls) {
      const definition = this.sounds.definitions[sound];
      if (definition) this.player.load(definition);
    }
  }

  /** Start everything up to `untilMs`. */
  update(untilMs: number): void {
    for (const [entity, performer] of this.performers) {
      const { emote, voices } = performer, { calls, end } = this.sounds.gestures[emote.id];
      for (; performer.next < calls.length; performer.next++) {
        const { time, sound } = calls[performer.next], tMs = emote.startMs + time * 1000;
        if (tMs > untilMs) break;
        if (untilMs - tMs > PAST_MS || (end !== null && time > end)) continue;
        const place = this.placeOf(entity), definition = this.sounds.definitions[sound];
        if (!place || !definition) continue;
        const voice = this.player.sound(definition, {
          tMs, place, seed: textSeed(entity) + Math.round(tMs), own: this.world.eyesOf === entity,
          follow: out => {
            const now = this.world.place(entity);
            if (now) { out[0] = now[0]; out[1] = now[1] + HANDS; out[2] = now[2]; }
            return true;
          },
        });
        if (voice) voices.push(voice);
      }
    }
  }

  private placeOf(entity: EntityKey): Vec3 | null {
    const place = this.world.place(entity);
    return place ? [place[0], place[1] + HANDS, place[2]] : null;
  }

  /** The emote is cancelled, or the player is gone. */
  remove(entity: EntityKey): void {
    for (const voice of this.performers.get(entity)?.voices ?? []) if (!voice.ended) this.player.pool.stop(voice, FADE);
    this.performers.delete(entity);
  }

  /** Forget all players, for a seek. The pool ends the sounds. */
  clear(): void { this.performers.clear(); }
}
