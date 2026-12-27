// Who fired a gun a moment ago.

import type { EntityKey, SignalEvent } from '../replay/types.ts';

/** Number of the signal of an attack. */
const ATTACK = 0;
/** Somebody counts as shooting for this long after the last shot (ms). */
const SHOOTING_MS = 600;

const NOBODY: ReadonlySet<EntityKey> = new Set();

export class Shots {
  /** The players who shoot now. Another set only when somebody begins or ends. */
  shooting: ReadonlySet<EntityKey> = NOBODY;
  private readonly isGun: (entity: EntityKey) => boolean;
  /** Shots that the picture has not reached yet, the earliest first. */
  private waiting: { readonly player: EntityKey; readonly tMs: number }[] = [];
  private readonly last = new Map<EntityKey, number>();

  constructor(isGun: (entity: EntityKey) => boolean) { this.isGun = isGun; }

  /** `anew`: the replay stands at another time, so only these shots count. */
  add(signals: readonly SignalEvent[], anew = false): void {
    if (anew) { this.waiting = []; this.last.clear(); }
    for (const { signal, entity, player, tMs } of signals) {
      if (signal === ATTACK && player !== null && this.isGun(entity)) this.waiting.push({ player, tMs });
    }
  }

  /** Bring it to the drawn time. True when somebody begins or ends. */
  update(nowMs: number): boolean {
    while (this.waiting.length > 0 && this.waiting[0]!.tMs <= nowMs) {
      const { player, tMs } = this.waiting.shift()!;
      this.last.set(player, tMs);
    }
    for (const [player, tMs] of this.last) if (nowMs - tMs >= SHOOTING_MS) this.last.delete(player);
    const { shooting, last } = this;
    if (shooting.size === last.size && [...last.keys()].every(player => shooting.has(player))) return false;
    this.shooting = new Set(last.keys());
    return true;
  }
}
