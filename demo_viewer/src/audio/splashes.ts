import type { EntityKey, Vec3 } from '../replay/types.ts';
import type { PrefabPlayer } from './prefabPlayer.ts';
import type { Voice } from './voicePool.ts';

/** The prefab whose fields name the sounds of a body in the water. */
export const BODY = 'assets/prefabs/player/player_model.prefab';
/** The water level, from 0 to 1, at which a body is in the water, and the lower one at
 * which it is out again. */
const IN = 0.15, OUT = 0.05;
/** Speed in metres per second at which the water around a body is heard fully, and the
 * one at which it falls silent again. These are the numbers of the prefab. */
const LOUD = 1, SILENT = 0.5;
/** Speeds downwards from which a body makes a larger splash. Estimates. */
const MEDIUM = 2.5, LARGE = 6;
/** Shortest time between two splashes of one player, in milliseconds. */
const APART_MS = 700;

interface Swimmer { wet: boolean; splashMs: number; voice: Voice | null }

/** Players who go into the water and move in it. */
export class Splashes {
  private readonly swimmers = new Map<EntityKey, Swimmer>();
  private readonly player: PrefabPlayer;

  constructor(player: PrefabPlayer) { this.player = player; }

  clear(): void { this.swimmers.clear(); }

  remove(entity: EntityKey): void {
    const swimmer = this.swimmers.get(entity);
    if (swimmer?.voice) this.player.pool.stop(swimmer.voice, 0.2);
    this.swimmers.delete(entity);
  }

  /** Follow one player. `speed` is in metres per second in renderer space. */
  update(entity: EntityKey, water: number, place: Readonly<Vec3>, speed: Readonly<Vec3>, tMs: number, seed: number, own: boolean): void {
    let swimmer = this.swimmers.get(entity);
    if (!swimmer) {
      if (water < IN) return;
      // Somebody who is in the water when the listener comes did not just jump in.
      this.swimmers.set(entity, swimmer = { wet: true, splashMs: tMs, voice: null });
    }
    const sounds = this.player.files.prefab(BODY);
    if (!sounds) return;
    if (!swimmer.wet && water >= IN) {
      swimmer.wet = true;
      if (Math.abs(tMs - swimmer.splashMs) > APART_MS) {
        swimmer.splashMs = tMs;
        const field = -speed[1] >= LARGE ? 'enterWaterLarge' : -speed[1] >= MEDIUM ? 'enterWaterMedium' : 'enterWaterSmall';
        this.player.field(sounds, field, { tMs, place: [...place], seed: seed + Math.round(tMs), own });
      }
    } else if (swimmer.wet && water < OUT) swimmer.wet = false;
    const gain = swimmer.wet ? Math.max(0, Math.min(1, (Math.hypot(...speed) - SILENT) / (LOUD - SILENT))) : 0;
    if (swimmer.voice?.ended) swimmer.voice = null;
    if (swimmer.voice) {
      if (gain === 0) { this.player.pool.stop(swimmer.voice, 0.4); swimmer.voice = null; } else swimmer.voice.gain = gain;
    } else if (gain > 0) {
      swimmer.voice = this.player.loop(sounds, 'waterMovementDef', { tMs, place: [...place], seed, own, gain, follow: out => {
        out[0] = place[0]; out[1] = place[1]; out[2] = place[2];
        return this.swimmers.get(entity) === swimmer;
      } });
    }
  }
}
