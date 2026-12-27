import * as THREE from 'three';
import { isKnownVec3 } from '../../utils.ts';
import { nativeQuaternion } from '../poses.ts';
import type { PoseEndpoint } from '../../replay/types.ts';

/** Length of the way that is kept. */
const KEEP_MS = 2500;
/** Longest time past the last known place. */
const AHEAD_MS = 150;

interface Point { readonly tMs: number; readonly place: THREE.Vector3; readonly turn: THREE.Quaternion }

const _scale = new THREE.Vector3();
const _place = new THREE.Vector3();
const _turn = new THREE.Quaternion();
const _one = new THREE.Vector3(1, 1, 1);

/** Where something that flies has been, so its smoke can start there. Before the first
 * known place it came straight from behind. */
export class Trail {
  private points: Point[] = [];

  /** Two recorded places give the way after a jump in time. */
  seed({ fromMs, toMs, from, to }: PoseEndpoint): void {
    if (!isKnownVec3(from.position) || !isKnownVec3(to.position) || !isKnownVec3(from.rotation) || !isKnownVec3(to.rotation) || toMs <= fromMs) return;
    this.points = [{ tMs: fromMs, place: new THREE.Vector3(...from.position), turn: nativeQuaternion(from.rotation) }, { tMs: toMs, place: new THREE.Vector3(...to.position), turn: nativeQuaternion(to.rotation) }];
  }

  /** The place at a time, in the axes of the game. */
  add(tMs: number, matrix: THREE.Matrix4): void {
    const last = this.points.at(-1);
    if (last && tMs <= last.tMs) return;
    const place = new THREE.Vector3(), turn = new THREE.Quaternion();
    matrix.decompose(place, turn, _scale);
    this.points.push({ tMs, place, turn });
    while (this.points.length > 2 && this.points[1].tMs < tMs - KEEP_MS) this.points.shift();
  }

  /** Metres per second over the last points. */
  get speed(): number {
    const last = this.points.at(-1), before = this.points.filter(point => point.tMs <= (last?.tMs ?? 0) - 100).at(-1) ?? this.points[0];
    return last && last !== before ? last.place.distanceTo(before.place) / (last.tMs - before.tMs) * 1000 : 0;
  }

  /** Write the place at a time. False without any known place. */
  at(tMs: number, out: THREE.Matrix4): boolean {
    const { points } = this;
    if (!points.length) return false;
    let next = points.findIndex(point => point.tMs >= tMs);
    if (next < 0) next = points.length - 1;
    const b = points[Math.max(next, 1)] ?? points[0], a = points[Math.max(next, 1) - 1];
    if (a === b) {
      out.compose(a.place, a.turn, _one);
      return true;
    }
    const share = (Math.min(tMs, b.tMs + AHEAD_MS) - a.tMs) / (b.tMs - a.tMs);
    out.compose(_place.lerpVectors(a.place, b.place, share), _turn.slerpQuaternions(a.turn, b.turn, Math.max(0, Math.min(share, 1))), _one);
    return true;
  }
}
