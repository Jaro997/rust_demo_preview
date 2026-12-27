import type { DecorPlacement, Vec3 } from '../replay/types.ts';
import type { SoundFiles } from './soundFiles.ts';
import type { Echo, EchoZone, PrefabEchoes, SoundWorld, ZoneShape } from './types.ts';

/** Prefabs of the map whose middle is this near load their echoes, in metres. The
 * largest monuments reach about 200 m from their middle. */
const NEAR = 320;
/** Milliseconds between two looks at which prefabs are near. */
const LOOK_MS = 1000;
/** Prefabs in one request. */
const BATCH = 12;

export interface EchoShare { readonly name: string; readonly echo: Echo; weight: number }

interface Placed {
  readonly at: Vec3;
  readonly min: number;
  readonly max: number;
  readonly shape: ZoneShape;
  /** From the world to the frame of the shape: three rows with four numbers each. */
  readonly inside: readonly number[];
  readonly name: string;
  readonly echo: Echo;
}

/** The first three rows of `a * b`, where `b` has the axes and the origin of a frame. */
function multiply(a: ArrayLike<number>, b: readonly number[]): number[] {
  const out: number[] = [];
  for (let row = 0; row < 3; row++) for (let column = 0; column < 4; column++) {
    out.push(a[row] * b[column * 3] + a[4 + row] * b[column * 3 + 1] + a[8 + row] * b[column * 3 + 2] + (column === 3 ? a[12 + row] : 0));
  }
  return out;
}

/** The way back of a transform with three rows. */
function inverse(m: readonly number[]): number[] {
  const [a, b, c, x, d, e, f, y, g, h, i, z] = m;
  const p = e * i - f * h, q = f * g - d * i, r = d * h - e * g;
  const volume = a * p + b * q + c * r;
  const n = [p, c * h - b * i, b * f - c * e, q, a * i - c * g, c * d - a * f, r, b * g - a * h, a * e - b * d].map(value => value / volume);
  return [0, 3, 6].flatMap(k => [n[k], n[k + 1], n[k + 2], -(n[k] * x + n[k + 1] * y + n[k + 2] * z)]);
}

/** Put an echo of a prefab into the world. */
export function placeZone(zone: EchoZone, echo: Echo, matrix: ArrayLike<number>): Placed {
  const { at: [x, y, z], min, max, shape, place } = zone;
  const spot = (k: number): number => matrix[k] * x + matrix[4 + k] * y + matrix[8 + k] * z + matrix[12 + k];
  return { at: [spot(0), spot(1), spot(2)], min, max, shape, inside: inverse(multiply(matrix, place)), name: zone.echo, echo };
}

/** True when a point in the frame of a shape is in it. */
export function contains(shape: ZoneShape, x: number, y: number, z: number): boolean {
  const { center } = shape;
  const d: Vec3 = [x - center[0], y - center[1], z - center[2]];
  if (shape.kind === 'box') return d.every((value, k) => Math.abs(value) <= shape.size[k] / 2);
  if (shape.kind === 'capsule') {
    const half = Math.max(0, shape.height / 2 - shape.radius);
    d[shape.axis] -= Math.max(-half, Math.min(half, d[shape.axis]));
  }
  return Math.hypot(...d) <= shape.radius;
}

/** How much of an echo is heard at a place: all of it up to `min`, nothing from `max`. */
export function echoWeight({ at, min, max, shape, inside: m }: Placed, [x, y, z]: Readonly<Vec3>): number {
  const distance = Math.hypot(x - at[0], y - at[1], z - at[2]);
  if (distance >= max) return 0;
  if (!contains(shape, m[0] * x + m[1] * y + m[2] * z + m[3], m[4] * x + m[5] * y + m[6] * z + m[7], m[8] * x + m[9] * y + m[10] * z + m[11])) return 0;
  return distance <= min ? 1 : (max - distance) / (max - min);
}

/** The caves, tunnels, and halls of the map that echo. */
export class Rooms {
  private readonly world: SoundWorld;
  private readonly files: SoundFiles;
  private landmarks: readonly DecorPlacement[] | null = null;
  private readonly known = new Set<number>();
  private zones: Placed[] = [];
  private busy = false;
  private looked = -Infinity;
  private readonly shares: EchoShare[] = [];

  constructor(world: SoundWorld, files: SoundFiles) {
    this.world = world;
    this.files = files;
  }

  get size(): number { return this.zones.length; }

  /** The two rooms that echo most at a place. The list is used again. */
  at(place: Readonly<Vec3>, nowMs: number): readonly EchoShare[] {
    const { landmarks } = this.world;
    if (landmarks !== this.landmarks) {
      this.landmarks = landmarks;
      this.known.clear();
      this.zones = [];
      this.looked = -Infinity;
    }
    if (!this.busy && nowMs - this.looked >= LOOK_MS) { this.looked = nowMs; this.look(place); }
    let first: Placed | null = null, second: Placed | null = null, most = 0, next = 0;
    for (const zone of this.zones) {
      const weight = echoWeight(zone, place);
      if (weight === 0) continue;
      if (first?.name === zone.name) { most = Math.max(most, weight); continue; }
      if (weight > most) { second = first; next = most; first = zone; most = weight; }
      else if (weight > next) { second = zone; next = weight; }
    }
    this.shares.length = 0;
    if (first) this.shares.push({ name: first.name, echo: first.echo, weight: most });
    // Both together are never more than one room.
    if (second && second.name !== first?.name && most < 1) this.shares.push({ name: second.name, echo: second.echo, weight: Math.min(next, 1 - most) });
    return this.shares;
  }

  /** Load the prefabs around a place that are not known yet, the nearest first. */
  private look([x, , z]: Readonly<Vec3>): void {
    const near = new Map<number, number>();
    const { landmarks } = this;
    for (const { prefabId, position } of landmarks ?? []) {
      if (this.known.has(prefabId)) continue;
      const distance = Math.hypot(-position[0] - x, position[2] - z);
      if (distance < NEAR && distance < (near.get(prefabId) ?? Infinity)) near.set(prefabId, distance);
    }
    if (near.size === 0) return;
    const ids = [...near].sort((a, b) => a[1] - b[1]).slice(0, BATCH).map(([id]) => id);
    for (const id of ids) this.known.add(id);
    this.busy = true;
    void this.files.json<Record<string, PrefabEchoes | null>>(`reverb/${encodeURIComponent(ids.map(id => `#${id}`).join('|'))}`).then(reply => {
      this.busy = false;
      this.looked = -Infinity;
      if (landmarks !== this.landmarks) return;
      for (const id of ids) {
        const found = reply?.[`#${id}`];
        if (!found || found.zones.length === 0) continue;
        for (const placement of landmarks ?? []) if (placement.prefabId === id) {
          const matrix = this.world.landmark(placement);
          for (const zone of found.zones) this.zones.push(placeZone(zone, found.echoes[zone.echo], matrix));
        }
      }
    });
  }
}
