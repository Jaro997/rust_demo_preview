import * as THREE from 'three';
import { compatible, endpointCalm, endpointPosition, endpointRotation, lostParent } from '../replay/pose.ts';
import type { PoseEndpoint, Snapshot } from '../replay/types.ts';
import type { EntityState, Vec3 } from '../replay/types.ts';
import { isKnownVec3 } from '../utils.ts';
// Poses: native YXZ-degrees quaternions folded up the parent chain.

const NEGATED = [1, 2, 3, 4, 8, 12] as const;
export const UNIT = new THREE.Vector3(1, 1, 1);

/** Deepest parent chain the resolver follows. A deeper chain is treated as a
 * cycle and its placement is withheld. */
const MAX_PARENT_DEPTH = 64;

const _euler = new THREE.Euler();
const _point = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();
const _target = new THREE.Quaternion();
const _back = new THREE.Quaternion();
const IDENTITY = new THREE.Quaternion();

export function nativeQuaternion(rotation: Vec3, into = new THREE.Quaternion()): THREE.Quaternion {
  return into.setFromEuler(_euler.set(THREE.MathUtils.degToRad(rotation[0]), THREE.MathUtils.degToRad(rotation[1]), THREE.MathUtils.degToRad(rotation[2]), 'YXZ'));
}

/** One global X reflection: renderer X is negated native X, Y and Z are unchanged.
 * The conjugation keeps rotations and the handedness correct. */
export function rendererMatrix(native: THREE.Matrix4): THREE.Matrix4 { return mirror(new THREE.Matrix4().copy(native)); }

/** The same change on the matrix itself. It goes both ways. */
export function mirror(matrix: THREE.Matrix4): THREE.Matrix4 {
  const e = matrix.elements;
  // X * M * X negates the first row and the first column, except their crossing.
  for (const i of NEGATED) e[i] = -e[i];
  return matrix;
}

export interface Pose {
  matrix: THREE.Matrix4;
  rotationKnown: boolean;
  spaceUnverified: boolean;
  composed: boolean;
  /** The place comes from the bone of the parent that the entity hangs on. */
  socketed?: boolean;
  /** Where a player sits, in the axes of the game. */
  seat?: Seat;
  /** Where a player who shoots looks without the kicks of the gun, in the frame of his
   * body and the axes of the renderer. */
  aim?: THREE.Vector3;
}

/** The place of the feet of a player who sits, and of the eyes when it is known. */
export interface Seat { readonly at: THREE.Matrix4; readonly eyes: THREE.Matrix4 | null }

export interface PoseResolver<TPose> {
  rows: Map<string, EntityState>;
  endpoints: Map<string, PoseEndpoint>;
  tMs: number;
  result: Map<string, TPose | undefined>;
  failed: Set<string>;
  visiting: Set<string>;
  warn: (code: string, entity: string, message: string) => void;
  /** Place of the bone that an entity hangs on, in the frame of its parent and the axes
   * of the game. Undefined when nobody knows it. */
  socketOf?: (row: EntityState, parent: EntityState) => THREE.Matrix4 | undefined;
  /** Where a player sits in the frame of a seat. Undefined when nobody knows it. */
  seatOf?: (player: EntityState, seat: EntityState) => Seat | undefined;
}

/** What a player sits on, or null. */
export const seatOf = ({ components }: EntityState): string | null => components.player ? components.equipment?.mountedEntity ?? null : null;

function fail(ctx: PoseResolver<Pose>, key: string, message: string): undefined {
  ctx.failed.add(key);
  ctx.warn('placement', key, message);
  return undefined;
}

export function resolvePoseOf(key: string, depth: number, ctx: PoseResolver<Pose>): Pose | undefined {
  const cached = ctx.result.get(key);
  if (cached) return cached;
  if (ctx.failed.has(key)) return undefined;
  const row = ctx.rows.get(key);
  if (!row) return undefined;
  const transform = row.components.transform;
  if (depth > MAX_PARENT_DEPTH || ctx.visiting.has(key)) return fail(ctx, key, 'Parent cycle or depth limit; placement withheld.');
  const parent = row.components.parent;
  const parented = !!parent?.entity && ctx.rows.has(parent.entity);
  if (lostParent(row, entity => ctx.rows.has(entity))) return fail(ctx, key, 'Player is not drawn: what the player stands on is not in the world yet.');
  // Any null component makes the recorded vector unknown for placement.
  const rawPosition = transform?.position;
  const position = isKnownVec3(rawPosition) ? rawPosition : null;
  const rawRotation = transform?.rotation;
  const rotation = isKnownVec3(rawRotation) ? rawRotation : null;
  // A lock draws on a host socket. The scene resolves that host pose explicitly
  // (entityVisual.ts bodyMatrix) and ignores this pose for placement; this pose
  // only supplies the rotation/space flags and keeps a lock with no own
  // transform from failing.
  const socketed = !!row.components.lock && parented;
  if (!position && !socketed) return fail(ctx, key, row.components.lock ? 'Lock has no verified transform/socket; placement withheld.' : 'Position is unknown; placement withheld.');
  if (transform?.space === 'parent-local' && !parented) return fail(ctx, key, 'Parent lifetime is unavailable; local placement withheld.');
  const space = transform?.space;
  const composed = !position || space === 'parent-local' || (space === 'unverified' && parented);
  const matrix = new THREE.Matrix4();
  const mount = seatOf(row), view = mount === null ? null : new THREE.Quaternion();
  let rotationKnown = true;
  let aim: THREE.Vector3 | undefined;
  if (position) {
    let point = _point.fromArray(position);
    let quaternion = IDENTITY;
    if (rotation) quaternion = nativeQuaternion(rotation, _quaternion);
    let turned = false;
    const endpoint = ctx.endpoints.get(key);
    if (endpoint && compatible(endpoint.from, endpoint.to, endpoint.toMs - endpoint.fromMs) &&
        ctx.tMs <= endpoint.toMs && isKnownVec3(endpoint.from.position) && isKnownVec3(endpoint.to.position)) {
      const alpha = Math.max(0, (ctx.tMs - endpoint.fromMs) / (endpoint.toMs - endpoint.fromMs));
      point = _point.fromArray(endpointPosition(endpoint, ctx.tMs));
      // Interpolated endpoint rotations are recorded, so they are known.
      if (isKnownVec3(endpoint.from.rotation) && isKnownVec3(endpoint.to.rotation)) {
        const upright = endpointRotation(endpoint, ctx.tMs);
        quaternion = nativeQuaternion(upright ?? endpoint.from.rotation, _quaternion);
        if (!upright) quaternion.slerp(nativeQuaternion(endpoint.to.rotation, _target), alpha);
        turned = true;
        const calm = endpointCalm(endpoint, ctx.tMs);
        if (calm) {
          aim = new THREE.Vector3(0, 0, 1).applyQuaternion(nativeQuaternion(calm, _target)).applyQuaternion(_back.copy(quaternion).invert());
          aim.x = -aim.x;
        }
      }
    }
    matrix.compose(point, quaternion, UNIT);
    view?.copy(quaternion);
    rotationKnown = turned || rotation !== null;
  }
  // A lock reads its host socket, so resolve the host pose even when the lock
  // keeps its own transform. An incremental pass may visit the lock first.
  if (socketed && !composed) {
    ctx.visiting.add(key);
    const hostPose = resolvePoseOf(parent!.entity!, depth + 1, ctx);
    ctx.visiting.delete(key);
    if (!hostPose) return fail(ctx, key, 'Lock host lifetime is unavailable; placement withheld.');
  }
  let bone: THREE.Matrix4 | undefined;
  if (composed) {
    const parentKey = parent?.entity;
    if (!parentKey) return fail(ctx, key, 'Parent lifetime is unavailable; local placement withheld.');
    ctx.visiting.add(key);
    const parentPose = resolvePoseOf(parentKey, depth + 1, ctx);
    ctx.visiting.delete(key);
    if (!parentPose) return fail(ctx, key, 'Parent lifetime is unavailable; local placement withheld.');
    const host = ctx.rows.get(parentKey);
    bone = parent.bone && host ? ctx.socketOf?.(row, host) : undefined;
    // The recorded place is relative to the bone.
    if (bone) matrix.premultiply(bone);
    matrix.premultiply(parentPose.matrix);
    rotationKnown &&= parentPose.rotationKnown;
  }
  let seat: Seat | undefined;
  if (mount !== null && view) {
    // The view of a player who sits is recorded in the world, even on a boat.
    if (composed) matrix.compose(_point.setFromMatrixPosition(matrix), view, UNIT);
    seat = seated(row, mount, depth, ctx);
    // The recorded place is a little older than that of the vehicle.
    if (seat) matrix.setPosition(_point.setFromMatrixPosition(seat.at));
  }
  const pose: Pose = { matrix, rotationKnown, spaceUnverified: !composed && transform?.space === 'unverified', composed, ...(bone && { socketed: true }), ...(seat && { seat }), ...(aim && { aim }) };
  ctx.result.set(key, pose);
  return pose;
}

function seated(row: EntityState, mount: string, depth: number, ctx: PoseResolver<Pose>): Seat | undefined {
  const host = ctx.rows.get(mount), own = host && ctx.seatOf?.(row, host);
  if (!own) return undefined;
  ctx.visiting.add(row.entity);
  const place = resolvePoseOf(mount, depth + 1, ctx);
  ctx.visiting.delete(row.entity);
  return place && { at: own.at.premultiply(place.matrix), eyes: own.eyes?.premultiply(place.matrix) ?? null };
}

export function resolvePoses(snapshot: Snapshot, warn: (code: string, entity: string, message: string) => void): Map<string, Pose> {
  const result = new Map<string, Pose>();
  const ctx: PoseResolver<Pose> = {
    rows: new Map(snapshot.entities.map(row => [row.entity, row])),
    endpoints: new Map(snapshot.endpoints.map(value => [value.entity, value])),
    tMs: snapshot.tMs,
    result, failed: new Set(), visiting: new Set(), warn,
  };
  for (const row of snapshot.entities) resolvePoseOf(row.entity, 0, ctx);
  return result;
}

// Without the installed game nobody knows the bone that a lock hangs on, so this is a guess.
// Lock socket rule: a lock sits on the thin vertical face of its host, at the
// vertical middle of the host model bounds. The thinner horizontal extent (Z
// against X) selects the face, so a thin wall receives the lock on its Z face.
export function lockSocketPose(hostPose: THREE.Matrix4, bounds?: { min: Vec3; max: Vec3 }): THREE.Matrix4 {
  const euler = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().setFromRotationMatrix(hostPose), 'YXZ');
  let dx = 0, dy = 0, dz = 0, dyaw = 0;
  if (bounds) {
    dy = (bounds.min[1] + bounds.max[1]) / 2;
    if (bounds.max[2] - bounds.min[2] < bounds.max[0] - bounds.min[0]) {
      dyaw = -Math.PI / 2;
      dz = (bounds.min[2] + bounds.max[2]) / 2;
    } else dx = (bounds.min[0] + bounds.max[0]) / 2;
  }
  const yaw = euler.y, cy = Math.cos(yaw), sy = Math.sin(yaw);
  const point = new THREE.Vector3().setFromMatrixPosition(hostPose);
  return new THREE.Matrix4().compose(
    new THREE.Vector3(point.x + dx * cy + dz * sy, point.y + dy, point.z - dx * sy + dz * cy),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(euler.x, yaw + dyaw, euler.z, 'YXZ')), UNIT);
}
