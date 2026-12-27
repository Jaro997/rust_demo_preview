import * as THREE from 'three';
import { Placed, chainOf, restPose, select, type Pose } from './pose.ts';
import type { Rig } from './rig.ts';

/** Everything that all figures share. */
export class Skeletons {
  readonly rig: Rig;
  readonly rest: Pose;
  readonly placed: Placed;
  readonly byName = new Map<string, number>();
  /** The bones that the layer of the hands does not move. */
  readonly free: Uint8Array;
  /** Where the face looks, in the frame of the head. At rest it looks forwards. */
  readonly face = new THREE.Vector3(0, 0, 1);
  /** What the layer of the hands moves, split into the left arm and the others. */
  readonly leftArm: Uint8Array;
  readonly exceptLeft: Uint8Array;
  /** Bones that shrink every mesh to nothing. The graphics card gets its buffers all the same. */
  readonly nowhere: BoneTexture;

  constructor(rig: Rig) {
    this.rig = rig;
    this.nowhere = new BoneTexture(rig.bones.length);
    this.rest = restPose(rig.bones);
    this.placed = new Placed(rig.bones.length);
    this.placed.place(rig.bones, this.rest);
    rig.bones.forEach(({ name }, bone) => this.byName.set(name, bone));
    const mask = rig.controller.layers.find(({ name }) => name === 'Hands')?.mask ?? [], arm = this.byName.get('l_clavicle');
    const ofArm = (bone: number): boolean => arm !== undefined && chainOf(rig.bones, bone).includes(arm);
    this.free = select(mask, rig.bones.length).map(moved => 1 - moved);
    this.leftArm = select(mask.filter(ofArm), rig.bones.length);
    this.exceptLeft = select(mask.filter(bone => !ofArm(bone)), rig.bones.length);
    const head = this.byName.get('head');
    if (head !== undefined) this.face.applyQuaternion(new THREE.Quaternion().fromArray(this.placed.rotation, head * 4).invert());
  }
}

/** Bone transforms for the shader, without a scene object for each bone. */
export class BoneTexture extends THREE.Skeleton {
  constructor(count: number) {
    super([], []);
    const size = Math.max(4, Math.ceil(Math.sqrt(count * 4) / 4) * 4);
    this.boneMatrices = new Float32Array(size * size * 4);
    this.boneTexture = new THREE.DataTexture(this.boneMatrices, size, size, THREE.RGBAFormat, THREE.FloatType);
    this.boneTexture.needsUpdate = true;
  }
  /** Take transforms of three rows of four numbers for each bone. */
  set(skin: Float32Array): void {
    const out = this.boneMatrices as Float32Array;
    for (let from = 0, to = 0; from < skin.length; from += 12, to += 16) {
      for (let k = 0; k < 4; k++) for (let row = 0; row < 3; row++) out[to + k * 4 + row] = skin[from + row * 4 + k];
      out[to + 15] = 1;
    }
    this.boneTexture!.needsUpdate = true;
  }
  /** The transforms come through `set`. */
  override update(): void { /* Nothing to collect. */ }
}
