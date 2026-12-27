import * as THREE from 'three';
import type { Held, Wear } from './rig.ts';

// Things that a player carries but does not hold. Each hangs on a bone. Clothes move it a
// little so that it does not sink into them, and a backpack takes it to one of its sides.

/** The place that a thing takes. One place shows one thing. */
export function placeOf({ slot, right }: Held, backpack: boolean): number {
  return backpack && right && slot === 0 ? -1 : slot;
}

/** The bone and the place on it, or null for a thing that nobody sees. */
export function hang(held: Held, wears: readonly Wear[]): { readonly bone: string; readonly offset: THREE.Matrix4 } | null {
  const backpack = wears.some(wear => wear.backpack);
  const mount = backpack ? held.backpackHolster ?? held.holster : held.holster;
  if (!mount) return null;
  const position = new THREE.Vector3(...mount.position), rotation = new THREE.Quaternion(...mount.rotation);
  const [shift] = wears.flatMap(wear => wear.shifts).filter(({ slot }) => slot === held.slot).sort((a, b) => b.priority - a.priority);
  if (shift) {
    const [by, turn] = backpack && held.right ? shift.right : [shift.position, shift.rotation];
    position.add(new THREE.Vector3(...by));
    rotation.multiply(new THREE.Quaternion(...turn));
  }
  return { bone: mount.bone, offset: new THREE.Matrix4().compose(position, rotation, new THREE.Vector3(1, 1, 1)) };
}
