import type { EntityState, Vec3 } from '../replay/types.ts';

/** Side of a cell of the grid in metres. */
const CELL = 4;
/** Half the side of a building block. */
const HALF = 1.5;
const TRIANGLE_HEIGHT = 2.598;
/** The feet may be this far above or below the top of a floor. */
const STEP_UP = 0.45, STEP_DOWN = 0.35;
/** Steps of the search for walls between two places, in metres. */
const STRIDE = 1.5;
/** Nobody hears a wall between places that are farther apart. */
const FARTHEST = 120;

/** Steps of the search for a hill, and how far below the ground a cave starts, in metres. */
const HILL_STRIDE = 3, UNDER = 0.5;

/** What a building block is made of, by its grade: twig, wood, stone, metal, armored. */
const GRADES = ['wood', 'wood', 'rock', 'metal', 'metal'] as const;

type Shape = 'square' | 'triangle' | 'box' | 'wall';

/** Shape of a block by its short name. Null for a frame, which one walks and hears through. */
export function blockShape(name: string): Shape | null {
  if (name.endsWith('.frame')) return null;
  if (/^(floor|foundation)\.triangle/.test(name)) return 'triangle';
  if (/^(floor|foundation)$/.test(name)) return 'square';
  if (/^wall(\.(half|low|doorway|window))?$/.test(name)) return 'wall';
  if (/^(foundation\.steps|ramp|roof|stairs|block\.stair)/.test(name)) return 'box';
  return null;
}

/** An opening in a wall: half its width, and its lower and upper edge, in metres. */
interface Hole { readonly half: number; readonly low: number; readonly high: number }
/** From the colliders of the doors and of the bars that fill them. */
const DOOR_HOLE: Hole = { half: 0.6, low: 0, high: 2.1 }, DOUBLE_HOLE: Hole = { half: 1.2, low: 0, high: 2.1 }, WINDOW_HOLE: Hole = { half: 1.05, low: 1, high: 2.25 };
/** Flag of an entity that is open. */
const OPEN = 8;

/** What a door covers. It stands where its wall or frame stands, in the same axes. The
 * leaves of bars, nets, and fences let nearly everything through, so they are left out. */
export function doorShape(name: string): 'single' | 'double' | 'full' | null {
  if (/^door\.hinged\./.test(name)) return 'single';
  if (/door\.double\.hinged\./.test(name)) return 'double';
  return /garage\.?door|^wall\.frame\.shopfront/.test(name) ? 'full' : null;
}

interface Block {
  readonly shape: Shape;
  /** Height of a wall in metres. */
  readonly tall: number;
  readonly half: number;
  hole: Hole | null;
  /** An open door has nothing in the way. */
  gone: boolean;
  /** Place in the axes of the game. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly sin: number;
  readonly cos: number;
  readonly cell: number;
  material: string;
}

const cellOf = (x: number, z: number): number => (Math.floor(x / CELL) + 32768) * 65536 + Math.floor(z / CELL) + 32768;

/** The building blocks of the replay in a grid: what is under the feet of a player, and
 * whether a wall is between two places. Places are in the axes of the game. */
export class Buildings {
  private readonly blocks = new Map<string, Block>();
  private readonly cells = new Map<number, Block[]>();
  private readonly grades = new Map<string, number>();

  get size(): number { return this.blocks.size; }

  clear(): void { this.blocks.clear(); this.cells.clear(); this.grades.clear(); }

  /** Take over a new or changed row. Returns the new grade of a block that was upgraded. */
  see({ entity, components }: EntityState, name: string | null): number | null {
    const { building } = components;
    if (!building) return null;
    // The game leaves out a grade of 0, which is twigs.
    const grade = building.grade ?? 0, before = this.grades.get(entity);
    this.grades.set(entity, grade);
    this.shape(entity, components, name);
    return before !== undefined && grade > before ? grade : null;
  }

  private shape(entity: string, components: EntityState['components'], name: string | null): void {
    const { building, transform } = components;
    if (!building || !transform) return;
    const material = GRADES[building.grade ?? 0] ?? 'generic';
    const known = this.blocks.get(entity);
    if (known) { known.material = material; return; }
    const shape = name === null ? null : blockShape(name);
    const { position } = transform;
    // A block of a boat moves with it.
    if (!shape || !position || components.parent?.networkId) return;
    const [x, y, z] = position;
    if (x === null || y === null || z === null) return;
    const angle = (transform.rotation?.[1] ?? 0) * Math.PI / 180;
    this.put(entity, {
      shape, x, y, z, material, sin: Math.sin(angle), cos: Math.cos(angle), cell: cellOf(x, z),
      tall: name === 'wall.half' ? 1.5 : name === 'wall.low' ? 1 : 3, half: HALF, gone: false,
      hole: name === 'wall.doorway' ? DOOR_HOLE : name === 'wall.window' ? WINDOW_HOLE : null,
    });
  }

  private put(entity: string, block: Block): void {
    this.blocks.set(entity, block);
    const cell = this.cells.get(block.cell);
    if (cell) cell.push(block);
    else this.cells.set(block.cell, [block]);
  }

  /** Take over a new or changed door. */
  door({ entity, components }: EntityState, name: string | null): void {
    const kind = name === null ? null : doorShape(name);
    if (kind === null) return;
    const open = ((components.flags?.entity ?? 0) & OPEN) !== 0;
    let block = this.blocks.get(entity);
    if (!block) {
      const [x, y, z] = components.transform?.position ?? [null, null, null];
      if (x === null || y === null || z === null || components.parent?.networkId) return;
      const angle = (components.transform?.rotation?.[1] ?? 0) * Math.PI / 180;
      block = {
        shape: 'wall', x, y, z, material: 'metal', sin: Math.sin(angle), cos: Math.cos(angle), cell: cellOf(x, z),
        tall: kind === 'single' ? DOOR_HOLE.high : 3, half: kind === 'single' ? DOOR_HOLE.half : HALF, gone: false, hole: null,
      };
      this.put(entity, block);
    }
    // A double door brings the frame around it, which stays.
    if (kind === 'double') block.hole = open ? DOUBLE_HOLE : null;
    else block.gone = open;
  }

  remove(entity: string): void {
    this.grades.delete(entity);
    const block = this.blocks.get(entity);
    if (!block) return;
    this.blocks.delete(entity);
    const cell = this.cells.get(block.cell);
    if (!cell) return;
    cell.splice(cell.indexOf(block), 1);
    if (cell.length === 0) this.cells.delete(block.cell);
  }

  /** Material of the block that carries feet at this place, or null. */
  under(x: number, y: number, z: number): string | null {
    let best: Block | null = null, bestTop = -Infinity;
    for (let i = -1; i <= 1; i++) for (let k = -1; k <= 1; k++) {
      const cell = this.cells.get(cellOf(x + i * CELL, z + k * CELL));
      if (!cell) continue;
      for (const block of cell) {
        if (block.shape === 'wall') continue;
        const dx = x - block.x, dz = z - block.z;
        const side = dx * block.cos - dz * block.sin, ahead = dx * block.sin + dz * block.cos;
        let top = block.y;
        if (block.shape === 'triangle') {
          if (ahead < -0.2 || Math.abs(side) > HALF * (1 - ahead / TRIANGLE_HEIGHT) + 0.2) continue;
        } else if (block.shape === 'square') {
          if (Math.abs(side) > HALF + 0.2 || Math.abs(ahead) > HALF + 0.2) continue;
        } else {
          // Stairs, ramps, and roofs: anywhere in their space. A floor right under the feet wins.
          if (side < -HALF - 0.2 || side > 2 * HALF + 0.2 || Math.abs(ahead) > HALF + 0.2 || y < block.y - 1.6 || y > block.y + 3.1) continue;
          top = y - STEP_DOWN;
        }
        if (y > top + STEP_UP || y < top - STEP_DOWN || top <= bestTop) continue;
        best = block;
        bestTop = top;
      }
    }
    return best?.material ?? null;
  }

  /** True when a wall, floor, or foundation lies between two places. */
  between(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    const length = Math.hypot(bx - ax, by - ay, bz - az);
    if (this.blocks.size === 0 || length < 0.5 || length > FARTHEST) return false;
    const steps = Math.ceil(length / STRIDE);
    for (let i = 0; i < steps; i++) {
      const from = i / steps, to = (i + 1) / steps;
      const x1 = ax + (bx - ax) * from, y1 = ay + (by - ay) * from, z1 = az + (bz - az) * from;
      const x2 = ax + (bx - ax) * to, y2 = ay + (by - ay) * to, z2 = az + (bz - az) * to;
      const left = Math.floor((Math.min(x1, x2) - 2.6) / CELL), right = Math.floor((Math.max(x1, x2) + 2.6) / CELL);
      const back = Math.floor((Math.min(z1, z2) - 2.6) / CELL), front = Math.floor((Math.max(z1, z2) + 2.6) / CELL);
      for (let cx = left; cx <= right; cx++) for (let cz = back; cz <= front; cz++) {
        const cell = this.cells.get((cx + 32768) * 65536 + cz + 32768);
        if (!cell) continue;
        for (const block of cell) if (crosses(block, x1, y1, z1, x2, y2, z2)) return true;
      }
    }
    return false;
  }
}

/** True when the way from one place to the other goes through the face of a block. */
function crosses(block: Block, x1: number, y1: number, z1: number, x2: number, y2: number, z2: number): boolean {
  const { sin, cos, shape } = block;
  if (block.gone) return false;
  const side1 = (x1 - block.x) * cos - (z1 - block.z) * sin, ahead1 = (x1 - block.x) * sin + (z1 - block.z) * cos, up1 = y1 - block.y;
  const side2 = (x2 - block.x) * cos - (z2 - block.z) * sin, ahead2 = (x2 - block.x) * sin + (z2 - block.z) * cos, up2 = y2 - block.y;
  if (shape === 'wall') {
    if (side1 * side2 > 0 || side1 === side2) return false;
    const t = side1 / (side1 - side2);
    const up = up1 + (up2 - up1) * t;
    const { hole } = block, along = Math.abs(ahead1 + (ahead2 - ahead1) * t);
    return up >= 0 && up <= block.tall && along <= block.half && !(hole && along < hole.half && up > hole.low && up < hole.high);
  }
  if (shape === 'box' || up1 * up2 > 0 || up1 === up2) return false;
  const t = up1 / (up1 - up2);
  const side = side1 + (side2 - side1) * t, ahead = ahead1 + (ahead2 - ahead1) * t;
  return shape === 'square' ? Math.abs(side) <= HALF && Math.abs(ahead) <= HALF : ahead >= 0 && Math.abs(side) <= HALF * (1 - ahead / TRIANGLE_HEIGHT);
}

/** True when a hill lies between two places in renderer space. Both of them below the
 * ground are in a cave or a tunnel, where the ground has no say. */
export function hillBetween(groundAt: (x: number, z: number) => number | null, a: Readonly<Vec3>, b: Readonly<Vec3>): boolean {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  if (length < 2 * HILL_STRIDE || length > FARTHEST) return false;
  const under = ([x, y, z]: Readonly<Vec3>): boolean => y < (groundAt(x, z) ?? -Infinity) - UNDER;
  if (under(a) || under(b)) return under(a) !== under(b);
  const steps = Math.ceil(length / HILL_STRIDE);
  for (let i = 1; i < steps; i++) {
    const t = i / steps, ground = groundAt(a[0] + (b[0] - a[0]) * t, a[2] + (b[2] - a[2]) * t);
    if (ground !== null && a[1] + (b[1] - a[1]) * t < ground) return true;
  }
  return false;
}

/** Metres by which a sound is heard from above its place, because things stand on floors,
 * and by which the way to it ends before it, because doors and walls have sounds
 * themselves. Estimates. */
const ABOVE = 0.5, SHORT = 0.3;

/** Where the way from the ears to a sound ends, written to `out`. */
export function soundSpot(ear: Readonly<Vec3>, place: Readonly<Vec3>, out: Vec3): Vec3 {
  const x = place[0] - ear[0], y = place[1] + ABOVE - ear[1], z = place[2] - ear[2];
  const share = Math.max(0, 1 - SHORT / Math.max(SHORT, Math.hypot(x, y, z)));
  out[0] = ear[0] + x * share; out[1] = ear[1] + y * share; out[2] = ear[2] + z * share;
  return out;
}

/** Between two places in renderer space. */
export const wallBetween = (buildings: Buildings, a: Readonly<Vec3>, b: Readonly<Vec3>): boolean =>
  buildings.between(-a[0], a[1], a[2], -b[0], b[1], b[2]);
