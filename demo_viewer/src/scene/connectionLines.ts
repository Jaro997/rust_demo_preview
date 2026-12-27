import * as THREE from 'three';
import type { Pose } from './poses.ts';
import type { Poses } from './worldDiff.ts';
import type { ConnectionVisual } from './connections.ts';

const CONNECTION_COLOR = 0x89bacf;
/** Smallest position buffer, in components (16 segments). */
const MIN_CAPACITY = 48;
/** Components per endpoint position. */
const POSITION_STRIDE = 3;

/** Write one native-space pose position into the staging array as renderer space. */
function writePose(values: Float32Array, offset: number, pose: Pose): number {
  const elements = pose.matrix.elements;
  values[offset] = -elements[12];
  values[offset + 1] = elements[13];
  values[offset + 2] = elements[14];
  return offset + POSITION_STRIDE;
}

/** Write one renderer-space matrix position into the staging array. */
function writeMatrix(values: Float32Array, offset: number, matrix: THREE.Matrix4): number {
  const elements = matrix.elements;
  values[offset] = elements[12];
  values[offset + 1] = elements[13];
  values[offset + 2] = elements[14];
  return offset + POSITION_STRIDE;
}

/** Wires and pipes as one object that grows with their number. */
export class ConnectionLines {
  private geometry = new THREE.BufferGeometry();
  private readonly material = new THREE.LineBasicMaterial({ color: CONNECTION_COLOR, toneMapped: false, fog: false });
  private readonly line: THREE.LineSegments;
  private values = new Float32Array(0);
  private capacity = 0;
  private enabled = true;
  private haveData = false;

  constructor(parent: THREE.Group) {
    this.line = new THREE.LineSegments(this.geometry, this.material);
    this.line.visible = false;
    parent.add(this.line);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.line.visible = enabled && this.haveData;
  }

  /** Draw links from the rendered body matrix, or from the resolved pose when a
   * row has no visual (for example an excluded prefab). */
  set(
    connections: readonly ConnectionVisual[],
    matrices: ReadonlyMap<string, THREE.Matrix4>,
    poses: Poses,
    hasVisual: (key: string) => boolean,
  ): void {
    const available = (key: string): boolean => matrices.has(key) || (!hasVisual(key) && poses.has(key));
    let count = 0;
    for (const link of connections) if (available(link.source) && available(link.target)) count += POSITION_STRIDE * 2;
    const values = this.staging(count);
    let offset = 0;
    for (const link of connections) {
      const fromMatrix = matrices.get(link.source);
      const toMatrix = matrices.get(link.target);
      const fromPose = hasVisual(link.source) ? undefined : poses.get(link.source);
      const toPose = hasVisual(link.target) ? undefined : poses.get(link.target);
      if (!fromMatrix && !fromPose) continue;
      if (!toMatrix && !toPose) continue;
      offset = fromMatrix ? writeMatrix(values, offset, fromMatrix) : writePose(values, offset, fromPose!);
      offset = toMatrix ? writeMatrix(values, offset, toMatrix) : writePose(values, offset, toPose!);
    }
    this.commit(count);
  }

  /** Reusable array for `count` position components. Grows the GPU buffer first. */
  private staging(count: number): Float32Array {
    if (count > this.capacity) {
      this.capacity = Math.max(count, this.capacity * 2, MIN_CAPACITY);
      this.geometry.dispose();
      this.geometry = new THREE.BufferGeometry();
      this.line.geometry = this.geometry;
      this.values = new Float32Array(this.capacity);
      this.geometry.setAttribute('position', new THREE.BufferAttribute(this.values, POSITION_STRIDE).setUsage(THREE.DynamicDrawUsage));
    }
    return this.values;
  }

  /** Upload the first `count` staged components. */
  private commit(count: number): void {
    this.haveData = count > 0;
    this.line.visible = this.enabled && this.haveData;
    this.geometry.setDrawRange(0, count / POSITION_STRIDE);
    const position = this.geometry.getAttribute('position');
    if (position) position.needsUpdate = true;
    const bounds = new THREE.Box3().setFromArray(this.values.subarray(0, count));
    this.geometry.boundingBox = bounds;
    this.geometry.boundingSphere = bounds.getBoundingSphere(new THREE.Sphere());
  }

  dispose(parent: THREE.Group): void {
    parent.remove(this.line);
    this.geometry.dispose();
    this.material.dispose();
  }
}
