import * as THREE from 'three';
import type { Bone, Clip } from './rig.ts';

/** Local rotations and positions of all bones, and the sums that blend movements. */
export class Pose {
  readonly rotation: Float32Array;
  readonly position: Float32Array;
  private readonly turned: Float32Array;
  private readonly moved: Float32Array;

  constructor(bones: number) {
    this.rotation = new Float32Array(bones * 4);
    this.position = new Float32Array(bones * 3);
    this.turned = new Float32Array(bones);
    this.moved = new Float32Array(bones);
  }

  copy(from: Pose): void {
    this.rotation.set(from.rotation);
    this.position.set(from.position);
  }

  /** Begin a sum of movements. */
  clear(): void {
    this.rotation.fill(0);
    this.position.fill(0);
    this.turned.fill(0);
    this.moved.fill(0);
  }

  /** Add a movement at a share of its length. */
  add(clip: Clip, share: number, weight: number, only?: Uint8Array | null): void {
    const { rotation, position, turned, moved } = this;
    const { values, frames } = clip;
    const at = Math.min(Math.max(share, 0), 1) * (frames - 1);
    const from = Math.min(Math.floor(at), frames - 1);
    const next = Math.min(from + 1, frames - 1);
    const part = at - from;
    for (const track of clip.tracks) {
      const { bone, first } = track;
      if (only && !only[bone]) continue;
      const single = track.keys === 1;
      if (track.rotation) {
        const a = first + (single ? 0 : from * 4), b = first + (single ? 0 : next * 4);
        let x = values[a], y = values[a + 1], z = values[a + 2], w = values[a + 3];
        if (part > 0 && b !== a) {
          const near = x * values[b] + y * values[b + 1] + z * values[b + 2] + w * values[b + 3] < 0 ? -part : part;
          const rest = 1 - part;
          x = x * rest + values[b] * near;
          y = y * rest + values[b + 1] * near;
          z = z * rest + values[b + 2] * near;
          w = w * rest + values[b + 3] * near;
          const length = 1 / Math.sqrt(x * x + y * y + z * z + w * w);
          x *= length; y *= length; z *= length; w *= length;
        }
        const to = bone * 4;
        const sign = x * rotation[to] + y * rotation[to + 1] + z * rotation[to + 2] + w * rotation[to + 3] < 0 ? -weight : weight;
        rotation[to] += x * sign;
        rotation[to + 1] += y * sign;
        rotation[to + 2] += z * sign;
        rotation[to + 3] += w * sign;
        turned[bone] += weight;
      } else {
        const a = first + (single ? 0 : from * 3), b = first + (single ? 0 : next * 3);
        const to = bone * 3;
        for (let k = 0; k < 3; k++) position[to + k] += (values[a + k] + (values[b + k] - values[a + k]) * part) * weight;
        moved[bone] += weight;
      }
    }
  }

  /** End the sum. Bones that no movement holds take their place from `rest`. */
  finish(rest: Pose): void {
    const { rotation, position, turned, moved } = this, { rotation: restRotation, position: restPosition } = rest;
    for (let bone = 0; bone < turned.length; bone++) {
      const r = bone * 4, p = bone * 3;
      if (turned[bone] > 1e-5) {
        // `Math.hypot` takes five times as long.
        const x = rotation[r], y = rotation[r + 1], z = rotation[r + 2], w = rotation[r + 3];
        const length = 1 / (Math.sqrt(x * x + y * y + z * z + w * w) || 1);
        rotation[r] = x * length; rotation[r + 1] = y * length; rotation[r + 2] = z * length; rotation[r + 3] = w * length;
      } else {
        rotation[r] = restRotation[r]; rotation[r + 1] = restRotation[r + 1]; rotation[r + 2] = restRotation[r + 2]; rotation[r + 3] = restRotation[r + 3];
      }
      const share = moved[bone];
      if (share > 1e-5) { position[p] /= share; position[p + 1] /= share; position[p + 2] /= share; }
      else { position[p] = restPosition[p]; position[p + 1] = restPosition[p + 1]; position[p + 2] = restPosition[p + 2]; }
    }
  }

  /** Move some bones towards another pose. */
  mix(to: Pose, weight: number, only?: Uint8Array | null): void {
    if (weight <= 0) return;
    const { rotation, position } = this, { rotation: toRotation, position: toPosition } = to;
    const keep = 1 - weight;
    for (let bone = 0; bone < this.turned.length; bone++) {
      if (only && !only[bone]) continue;
      const r = bone * 4, p = bone * 3;
      let x = rotation[r], y = rotation[r + 1], z = rotation[r + 2], w = rotation[r + 3];
      const bx = toRotation[r], by = toRotation[r + 1], bz = toRotation[r + 2], bw = toRotation[r + 3];
      const share = x * bx + y * by + z * bz + w * bw < 0 ? -weight : weight;
      x = x * keep + bx * share; y = y * keep + by * share; z = z * keep + bz * share; w = w * keep + bw * share;
      const length = 1 / (Math.sqrt(x * x + y * y + z * z + w * w) || 1);
      rotation[r] = x * length; rotation[r + 1] = y * length; rotation[r + 2] = z * length; rotation[r + 3] = w * length;
      position[p] = position[p] * keep + toPosition[p] * weight;
      position[p + 1] = position[p + 1] * keep + toPosition[p + 1] * weight;
      position[p + 2] = position[p + 2] * keep + toPosition[p + 2] * weight;
    }
  }
}

/** The pose in which all meshes are stored. */
export function restPose(bones: readonly Bone[]): Pose {
  const pose = new Pose(bones.length);
  bones.forEach(({ position, rotation }, bone) => {
    pose.position.set(position, bone * 3);
    pose.rotation.set(rotation, bone * 4);
  });
  return pose;
}

/** Extra turns around axes of the player, in radians: up and right. */
export interface Twist { readonly bone: number; yaw: number; pitch: number }

const ONE = new THREE.Vector3(1, 1, 1);
const _twist = new THREE.Quaternion();
const _position = new THREE.Vector3();
const _rotation = new THREE.Quaternion();

/** One for the bones of a list, zero for the others. */
export function select(bones: readonly number[], count: number): Uint8Array {
  const only = new Uint8Array(count);
  for (const bone of bones) only[bone] = 1;
  return only;
}

/** The bones from the root to this one. */
export function chainOf(bones: readonly Bone[], bone: number): number[] {
  const chain: number[] = [];
  for (let at: number | null = bone; at !== null; at = bones[at].parent) chain.unshift(at);
  return chain;
}

/** The rotation of the last bone of a chain in the frame of the player, as `Placed.place`
 * would find it, without a look at the other bones. */
export function turnOf(chain: readonly number[], { rotation }: Pose, twists: readonly Twist[], out: THREE.Quaternion): THREE.Quaternion {
  let [x, y, z, w] = [0, 0, 0, 1];
  for (const bone of chain) {
    const r = bone * 4, bx = rotation[r], by = rotation[r + 1], bz = rotation[r + 2], bw = rotation[r + 3];
    out.set(w * bx + x * bw + y * bz - z * by, w * by - x * bz + y * bw + z * bx, w * bz + x * by - y * bx + z * bw, w * bw - x * bx - y * by - z * bz);
    for (const twist of twists) {
      if (twist.bone !== bone) continue;
      const sp = Math.sin(twist.pitch / 2), cp = Math.cos(twist.pitch / 2), sy = Math.sin(twist.yaw / 2), cy = Math.cos(twist.yaw / 2);
      out.premultiply(_twist.set(cy * sp, sy * cp, -sy * sp, cy * cp));
    }
    ({ x, y, z, w } = out);
  }
  return out;
}

/** Where the bones are in the frame of the player. */
export class Placed {
  readonly rotation: Float32Array;
  readonly position: Float32Array;

  constructor(bones: number) {
    this.rotation = new Float32Array(bones * 4);
    this.position = new Float32Array(bones * 3);
  }

  /** The transform of a bone in the frame of the player. */
  matrix(bone: number, out: THREE.Matrix4): THREE.Matrix4 {
    return out.compose(_position.fromArray(this.position, bone * 3), _rotation.fromArray(this.rotation, bone * 4), ONE);
  }

  /** Follow the chain of the bones. A twist turns its bone and all below it. */
  place(bones: readonly Bone[], pose: Pose, twists: readonly Twist[] = []): void {
    const { rotation: R, position: P } = this;
    const { rotation, position } = pose;
    for (let bone = 0; bone < bones.length; bone++) {
      const { parent } = bones[bone];
      const r = bone * 4, p = bone * 3;
      let x = rotation[r], y = rotation[r + 1], z = rotation[r + 2], w = rotation[r + 3];
      if (parent === null) {
        P[p] = position[p]; P[p + 1] = position[p + 1]; P[p + 2] = position[p + 2];
      } else {
        const a = parent * 4, b = parent * 3;
        const ax = R[a], ay = R[a + 1], az = R[a + 2], aw = R[a + 3];
        const vx = position[p], vy = position[p + 1], vz = position[p + 2];
        const tx = 2 * (ay * vz - az * vy), ty = 2 * (az * vx - ax * vz), tz = 2 * (ax * vy - ay * vx);
        P[p] = P[b] + vx + aw * tx + ay * tz - az * ty;
        P[p + 1] = P[b + 1] + vy + aw * ty + az * tx - ax * tz;
        P[p + 2] = P[b + 2] + vz + aw * tz + ax * ty - ay * tx;
        const bx = x, by = y, bz = z, bw = w;
        x = aw * bx + ax * bw + ay * bz - az * by;
        y = aw * by - ax * bz + ay * bw + az * bx;
        z = aw * bz + ax * by - ay * bx + az * bw;
        w = aw * bw - ax * bx - ay * by - az * bz;
      }
      for (const twist of twists) {
        if (twist.bone !== bone || (twist.yaw === 0 && twist.pitch === 0)) continue;
        // Around the right first, then around the up of the player.
        const sp = Math.sin(twist.pitch / 2), cp = Math.cos(twist.pitch / 2), sy = Math.sin(twist.yaw / 2), cy = Math.cos(twist.yaw / 2);
        const qx = cy * sp, qy = sy * cp, qz = -sy * sp, qw = cy * cp;
        const bx = x, by = y, bz = z, bw = w;
        x = qw * bx + qx * bw + qy * bz - qz * by;
        y = qw * by - qx * bz + qy * bw + qz * bx;
        z = qw * bz + qx * by - qy * bx + qz * bw;
        w = qw * bw - qx * bx - qy * by - qz * bz;
      }
      R[r] = x; R[r + 1] = y; R[r + 2] = z; R[r + 3] = w;
    }
  }

  /** Transforms from the rest pose into this one: three rows of four numbers for each bone. */
  matrices(rest: Placed, out: Float32Array): void {
    const { rotation: R, position: P } = this, { rotation: Q, position: S } = rest;
    for (let bone = 0; bone * 4 < R.length; bone++) {
      const r = bone * 4, p = bone * 3, m = bone * 12;
      // This rotation after the inverse of the one at rest.
      const ax = R[r], ay = R[r + 1], az = R[r + 2], aw = R[r + 3];
      const bx = -Q[r], by = -Q[r + 1], bz = -Q[r + 2], bw = Q[r + 3];
      const x = aw * bx + ax * bw + ay * bz - az * by, y = aw * by - ax * bz + ay * bw + az * bx;
      const z = aw * bz + ax * by - ay * bx + az * bw, w = aw * bw - ax * bx - ay * by - az * bz;
      const xx = 2 * x * x, yy = 2 * y * y, zz = 2 * z * z, xy = 2 * x * y, xz = 2 * x * z, yz = 2 * y * z, wx = 2 * w * x, wy = 2 * w * y, wz = 2 * w * z;
      const px = S[p], py = S[p + 1], pz = S[p + 2];
      const a0 = 1 - yy - zz, a1 = xy - wz, a2 = xz + wy, b0 = xy + wz, b1 = 1 - xx - zz, b2 = yz - wx, c0 = xz - wy, c1 = yz + wx, c2 = 1 - xx - yy;
      out[m] = a0; out[m + 1] = a1; out[m + 2] = a2; out[m + 3] = P[p] - (a0 * px + a1 * py + a2 * pz);
      out[m + 4] = b0; out[m + 5] = b1; out[m + 6] = b2; out[m + 7] = P[p + 1] - (b0 * px + b1 * py + b2 * pz);
      out[m + 8] = c0; out[m + 9] = c1; out[m + 10] = c2; out[m + 11] = P[p + 2] - (c0 * px + c1 * py + c2 * pz);
    }
  }
}
