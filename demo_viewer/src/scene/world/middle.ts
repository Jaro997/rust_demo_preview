// Which two pictures have one between them, and where its camera stands.

import * as THREE from 'three';

/** What a real picture shows. */
export interface Shot {
  readonly camera: THREE.PerspectiveCamera;
  /** Moment of the replay. */
  ms: number;
  /** Another one after each cut: another player, another way to look, or another world. */
  cut: number;
}

/** More than this between two pictures is a jump: metres, radians, and a factor of the lens. */
const FAR = 15, TURNED = THREE.MathUtils.degToRad(45), ZOOMED = 1.25;
/** The same in milliseconds of the replay. */
export const LATER = 400;

const lensOf = ({ projectionMatrix: { elements } }: THREE.Camera): number => elements[5];

/** The second picture goes on from the first one, so there can be one between them. */
export function goesOn(before: Shot, after: Shot): boolean {
  const { camera: a } = before, { camera: b } = after;
  const zoom = lensOf(b) / lensOf(a), passed = after.ms - before.ms;
  return before.cut === after.cut && passed >= 0 && passed <= LATER && a.position.distanceTo(b.position) <= FAR &&
    a.quaternion.angleTo(b.quaternion) <= TURNED && zoom <= ZOOMED && zoom >= 1 / ZOOMED;
}

/** Put a camera on the way from one place to another. */
export function between(before: THREE.PerspectiveCamera, after: THREE.PerspectiveCamera, share: number, out: THREE.PerspectiveCamera): THREE.PerspectiveCamera {
  out.copy(after, false);
  out.position.lerpVectors(before.position, after.position, share);
  out.quaternion.slerpQuaternions(before.quaternion, after.quaternion, share);
  out.zoom = 1;
  out.fov = 2 * THREE.MathUtils.radToDeg(Math.atan(1 / THREE.MathUtils.lerp(lensOf(before), lensOf(after), share)));
  out.updateProjectionMatrix();
  out.updateMatrixWorld();
  return out;
}
