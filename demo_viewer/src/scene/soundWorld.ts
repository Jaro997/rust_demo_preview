import * as THREE from 'three';
import type { SoundWorld } from '../audio/types.ts';
import type { DecorPlacement, EntityState, Vec3 } from '../replay/types.ts';
import { nativeQuaternion, rendererMatrix } from './poses.ts';
import type { WorldObjects } from './worldObjects.ts';

/** Parts of the scene. They change while it runs, so each one is asked for. */
interface SceneParts {
  camera(): THREE.Camera;
  world(): WorldObjects | undefined;
  eyesOf(): string | null;
  prefabName(prefabId: number): string | null;
  groundAt(x: number, z: number): number | null;
  landmarks(): readonly DecorPlacement[];
}

/** The drawn world as the sounds see it. */
export class SceneSounds implements SoundWorld {
  private readonly parts: SceneParts;
  private readonly spot: Vec3 = [0, 0, 0];

  constructor(parts: SceneParts) { this.parts = parts; }

  get view(): ArrayLike<number> { return this.parts.camera().matrixWorld.elements; }
  get eyesOf(): string | null { return this.parts.eyesOf(); }
  get players(): Iterable<{ entity: string; position: Vec3 | null }> { return this.parts.world()?.players ?? []; }

  run(entity: string): Vec3 | null { return this.parts.world()?.runOf(entity) ?? null; }

  get empty(): boolean { return this.parts.world() === undefined; }

  rows(): readonly EntityState[] { return [...this.parts.world()?.rows ?? []]; }

  row(entity: string): EntityState | undefined { return this.parts.world()?.row(entity); }

  place(entity: string): Readonly<Vec3> | null {
    const world = this.parts.world();
    if (!world) return null;
    const { spot } = this;
    // A thing without a place of its own is where its carrier is.
    let key: string | null | undefined = entity;
    for (let step = 0; key && step < 4; step++) {
      const matrix = world.matrixOf(key);
      if (matrix) {
        spot[0] = matrix.elements[12]; spot[1] = matrix.elements[13]; spot[2] = matrix.elements[14];
        return spot;
      }
      const position = world.getVisual(key)?.position;
      if (position) return position;
      key = world.row(key)?.components.parent?.entity;
    }
    return null;
  }

  heading(entity: string): number {
    const matrix = this.parts.world()?.matrixOf(entity);
    return matrix ? Math.atan2(matrix.elements[8], matrix.elements[10]) : 0;
  }

  prefabName(prefabId: number): string | null { return this.parts.prefabName(prefabId); }

  groundAt(x: number, z: number): number | null { return this.parts.groundAt(x, z); }

  get landmarks(): readonly DecorPlacement[] { return this.parts.landmarks(); }

  landmark({ position, rotation, scale }: DecorPlacement): ArrayLike<number> {
    const native = new THREE.Matrix4().compose(new THREE.Vector3(...position), nativeQuaternion(rotation), new THREE.Vector3(...scale));
    return rendererMatrix(native).elements;
  }
}
