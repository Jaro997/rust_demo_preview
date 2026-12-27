import type { Shape } from './effectFile.ts';
import type { Dice } from './curves.ts';

/** Shapes by Unity's numbers. */
const SPHERE = 0, SPHERE_SHELL = 1, HALF = 2, HALF_SHELL = 3, BOX = 5, CONE_SHELL = 7, CONE_VOLUME = 8, CONE_VOLUME_SHELL = 9;
const CIRCLE = 10, CIRCLE_EDGE = 11, EDGE = 12, BOX_SHELL = 15, BOX_EDGE = 16, RING = 17, RECTANGLE = 18;
const RADIANS = Math.PI / 180;
/** Ways to go around the arc of a shape. */
const LOOP = 1, BACK_AND_FORTH = 2, SPREAD = 3;

/** Start of a particle in the frame of its system. */
export interface Start { x: number; y: number; z: number; dx: number; dy: number; dz: number }

/** Where in its burst a particle stands: its share, and the time of the system. */
function around(mode: number, share: number, time: number, dice: Dice): number {
  if (mode === SPREAD) return share;
  if (mode === LOOP) return time % 1;
  if (mode === BACK_AND_FORTH) return Math.abs(time % 2 - 1);
  return dice.next();
}

/** Turn a vector by angles of the game in degrees: first Z, then X, then Y. */
function turn(out: Start, rotation: Shape['rotation']): void {
  if (!rotation[0] && !rotation[1] && !rotation[2]) return;
  const [cx, cy, cz] = rotation.map(angle => Math.cos(angle * RADIANS)), [sx, sy, sz] = rotation.map(angle => Math.sin(angle * RADIANS));
  const one = (x: number, y: number, z: number): [number, number, number] => {
    const x1 = x * cz - y * sz, y1 = x * sz + y * cz;
    const y2 = y1 * cx - z * sx, z2 = y1 * sx + z * cx;
    return [x1 * cy + z2 * sy, y2, z2 * cy - x1 * sy];
  };
  [out.x, out.y, out.z] = one(out.x, out.y, out.z);
  [out.dx, out.dy, out.dz] = one(out.dx, out.dy, out.dz);
}

function ball(out: Start, dice: Dice): void {
  const height = dice.next() * 2 - 1, turnAt = dice.next() * Math.PI * 2, wide = Math.sqrt(1 - height * height);
  out.dx = wide * Math.cos(turnAt);
  out.dy = wide * Math.sin(turnAt);
  out.dz = height;
}

/** Put a particle on a shape. Without one it starts in the middle and flies along
 * the Z axis. `share` tells its place in a burst, and `time` counts the runs. */
export function startOn(shape: Shape | undefined, share: number, time: number, dice: Dice, out: Start): void {
  out.x = out.y = out.z = out.dx = out.dy = 0;
  out.dz = 1;
  if (!shape) return;
  const { kind, radius, thickness } = shape;
  const deep = (power: number): number => 1 - thickness * (1 - dice.next() ** (1 / power));
  if (kind <= HALF_SHELL) {
    ball(out, dice);
    if (kind >= HALF) out.dz = Math.abs(out.dz);
    if (shape.arc < 360) {
      const angle = Math.atan2(out.dy, out.dx), wide = Math.hypot(out.dx, out.dy), inside = ((angle / Math.PI / 2 + 1) % 1) * shape.arc * RADIANS;
      out.dx = wide * Math.cos(inside);
      out.dy = wide * Math.sin(inside);
    }
    const reach = radius * (kind === SPHERE_SHELL || kind === HALF_SHELL ? 1 : deep(3));
    out.x = out.dx * reach;
    out.y = out.dy * reach;
    out.z = out.dz * reach;
  } else if (kind === BOX || kind === BOX_SHELL || kind === BOX_EDGE) {
    const place = [dice.next() - 0.5, dice.next() - 0.5, dice.next() - 0.5];
    const flat = kind === BOX_SHELL ? 1 : kind === BOX_EDGE ? 2 : 0, first = Math.floor(dice.next() * 3);
    for (let i = 0; i < flat; i++) place[(first + i) % 3] = place[(first + i) % 3] < 0 ? -0.5 : 0.5;
    [out.x, out.y, out.z] = place;
  } else if (kind === EDGE) {
    out.x = (around(shape.radiusMode, share, time, dice) * 2 - 1) * radius;
    out.dy = 1;
    out.dz = 0;
  } else if (kind === RECTANGLE) {
    out.x = dice.next() - 0.5;
    out.y = dice.next() - 0.5;
  } else if (kind === CIRCLE || kind === CIRCLE_EDGE || kind === RING) {
    const angle = around(shape.arcMode, share, time, dice) * shape.arc * RADIANS, cos = Math.cos(angle), sin = Math.sin(angle);
    let reach = radius * (kind === CIRCLE ? deep(2) : 1);
    if (kind === RING) {
      const small = dice.next() * Math.PI * 2, wide = shape.ring * deep(2);
      reach += Math.cos(small) * wide;
      out.z = Math.sin(small) * wide;
    }
    out.x = cos * reach;
    out.y = sin * reach;
    out.dx = cos;
    out.dy = sin;
    out.dz = 0;
  } else if (kind >= 4 && kind <= CONE_VOLUME_SHELL) {
    const angle = around(shape.arcMode, share, time, dice) * shape.arc * RADIANS, cos = Math.cos(angle), sin = Math.sin(angle);
    const wide = kind === CONE_SHELL || kind === CONE_VOLUME_SHELL ? 1 : deep(2), open = wide * shape.angle * RADIANS;
    out.dx = cos * Math.sin(open);
    out.dy = sin * Math.sin(open);
    out.dz = Math.cos(open);
    out.x = cos * wide * radius;
    out.y = sin * wide * radius;
    if (kind >= CONE_VOLUME) {
      const way = dice.next() * shape.length;
      out.x += out.dx * way;
      out.y += out.dy * way;
      out.z = out.dz * way;
    }
  } else if (kind !== SPHERE) ball(out, dice); // The surface of a mesh.
  if (shape.randomDirection > 0 || shape.outward > 0) {
    const own = [out.dx, out.dy, out.dz], far = Math.hypot(out.x, out.y, out.z) || 1;
    ball(out, dice);
    const random = shape.randomDirection, away = shape.outward, rest = Math.max(0, 1 - random - away);
    out.dx = own[0] * rest + out.dx * random + out.x / far * away;
    out.dy = own[1] * rest + out.dy * random + out.y / far * away;
    out.dz = own[2] * rest + out.dz * random + out.z / far * away;
    const long = Math.hypot(out.dx, out.dy, out.dz) || 1;
    out.dx /= long;
    out.dy /= long;
    out.dz /= long;
  }
  if (shape.randomPosition > 0) {
    out.x += (dice.next() * 2 - 1) * shape.randomPosition;
    out.y += (dice.next() * 2 - 1) * shape.randomPosition;
    out.z += (dice.next() * 2 - 1) * shape.randomPosition;
  }
  out.x *= shape.scale[0];
  out.y *= shape.scale[1];
  out.z *= shape.scale[2];
  out.dx *= Math.sign(shape.scale[0]) || 1;
  out.dy *= Math.sign(shape.scale[1]) || 1;
  out.dz *= Math.sign(shape.scale[2]) || 1;
  turn(out, shape.rotation);
  out.x += shape.position[0];
  out.y += shape.position[1];
  out.z += shape.position[2];
}
