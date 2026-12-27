import { MAX_EFFECTS } from '../replay/effects.ts';
import { limitSignals } from '../replay/signals.ts';
import type { AdvanceDelta, EntityState, Snapshot } from '../replay/types.ts';
import { forgetClans, meetClans } from '../clanColors.ts';
import type { IndexedSnapshot } from './players.ts';

/** Scene work staged for the next presentation: a whole snapshot, or the
 * changed and removed rows since the last presentation. */
export type SceneUpdate = { kind: 'full'; snapshot: Snapshot } | { kind: 'delta'; delta: AdvanceDelta };

/** The applied playback data of the open replay: the cursor (with its chat,
 * activity, endpoints, signals, and effects) and entity rows from the last snapshot or delta. It
 * also records the scene changes that have not been presented yet. */
export class SnapshotStage {
  private cursor: Omit<Snapshot, 'entities'> | undefined;
  private entities = new Map<string, EntityState>();
  /** The rows of `entities` that are players. */
  private readonly players = new Map<string, EntityState>();
  private dayMs: number | null = null;
  private sceneChanges = new Map<string, EntityState>();
  private sceneRemovals = new Set<string>();
  /** A full snapshot replaces every row; a delta only patches the staged rows. */
  private sceneUpdate: 'full' | 'delta' | null = null;

  get snapshot(): Omit<Snapshot, 'entities'> | undefined { return this.cursor; }

  /** Rows of the present moment, and the time of day in the game (ms since midnight), or
   * null when the demo does not have it. */
  get moment(): { players: number; entities: number; dayMs: number | null } {
    return { players: this.players.size, entities: this.entities.size, dayMs: this.dayMs };
  }

  private entityList(): EntityState[] { return [...this.entities.values()]; }

  /** The state for the page, which seldom needs the list of every row. */
  pageSnapshot(cursor: Omit<Snapshot, 'entities'>): IndexedSnapshot {
    let list: EntityState[] | undefined;
    const entityList = (): EntityState[] => list ??= this.entityList();
    return { ...cursor, get entities() { return entityList(); }, players: [...this.players.values()], find: entity => this.entities.get(entity) };
  }

  private put(row: EntityState): void {
    this.entities.set(row.entity, row);
    if (row.components.player) this.players.set(row.entity, row);
    else this.players.delete(row.entity);
    if (row.components.environment) this.dayMs = row.components.environment.dayMs;
  }

  clear(): void {
    forgetClans();
    this.entities.clear();
    this.players.clear();
    this.dayMs = null;
    this.cursor = undefined;
    this.sceneUpdate = null;
    this.sceneChanges.clear();
    this.sceneRemovals.clear();
  }

  applyFull(value: Snapshot): void {
    this.entities = new Map();
    this.players.clear();
    this.dayMs = null;
    for (const row of value.entities) this.put(row);
    meetClans(this.players.values());
    this.cursor = { tMs: value.tMs, afterSeq: value.afterSeq, chat: value.chat, endpoints: value.endpoints, activity: value.activity, signals: value.signals, effects: value.effects };
    this.sceneUpdate = 'full';
    this.sceneChanges.clear();
    this.sceneRemovals.clear();
  }

  applyDelta(delta: AdvanceDelta): void {
    // Signals and effects happen once, so the scene must get those of every step.
    const waiting = this.sceneUpdate === null ? undefined : this.cursor?.effects;
    const effects = waiting?.length ? [...waiting, ...delta.effects ?? []].slice(-MAX_EFFECTS) : delta.effects;
    const waitingSignals = this.sceneUpdate === null ? [] : this.cursor?.signals ?? [];
    const signals = limitSignals([...waitingSignals, ...delta.signals]);
    // A pending full snapshot already carries every merged row.
    if (this.sceneUpdate === null) this.sceneUpdate = 'delta';
    meetClans(delta.changed);
    for (const row of delta.changed) {
      this.put(row);
      this.sceneChanges.set(row.entity, row);
      this.sceneRemovals.delete(row.entity);
    }
    for (const key of delta.removed) {
      this.entities.delete(key);
      this.players.delete(key);
      this.sceneChanges.delete(key);
      this.sceneRemovals.add(key);
    }
    this.cursor = { tMs: delta.tMs, afterSeq: delta.afterSeq, chat: delta.chat, endpoints: delta.endpoints, activity: delta.activity, signals, effects };
  }

  /** Take the staged scene work and reset the staging. Null when nothing changed. */
  takeSceneUpdate(): SceneUpdate | null {
    const kind = this.sceneUpdate, cursor = this.cursor;
    let update: SceneUpdate | null = null;
    if (cursor && kind === 'full') update = { kind, snapshot: { ...cursor, entities: this.entityList() } };
    else if (cursor && kind === 'delta') {
      update = { kind, delta: { tMs: cursor.tMs, afterSeq: cursor.afterSeq, changed: [...this.sceneChanges.values()], removed: [...this.sceneRemovals], chat: cursor.chat, endpoints: cursor.endpoints, activity: cursor.activity, signals: cursor.signals, effects: cursor.effects } };
    }
    this.sceneUpdate = null;
    this.sceneChanges.clear();
    this.sceneRemovals.clear();
    return update;
  }
}
