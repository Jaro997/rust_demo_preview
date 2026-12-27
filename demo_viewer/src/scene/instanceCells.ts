/** Instances of a batch that lie in one part of the world. */
export interface Cell {
  /** Slots of the instances, in no order. */
  slots: Int32Array;
  count: number;
  /** An instance came, went, or changed since the cell was measured. */
  stale: boolean;
  /** Detail level that all of them drew at last, or -1 when `detail` holds it for each. */
  level: number;
  /** All of them drew at their full size last. */
  full: boolean;
  /** Where the cell is in the list and in the world. */
  index: number;
  readonly place: number;
}

/** Metres along one side of a cell. A base is a few cells wide. */
const SIDE = 24;
/** A batch with fewer instances is one cell: more of them would cost more than they save. */
const SPLIT_COUNT = 48;
/** Cells along one axis of the world, which ends far outside of every map. */
const COLUMNS = 4096;
/** Numbers in `bounds` for each cell: the middle of a sphere around the middles of its
 * instances, the radius of that sphere, and the smallest and largest radius of them. */
export const CELL_BOUNDS = 6;

/** The instances of a batch by the place that they are in. Most of a large world is
 * outside the view, or far away as a whole, and one look at a cell tells so. */
export class InstanceCells {
  readonly cells: Cell[] = [];
  /** `CELL_BOUNDS` numbers for each cell. They lie packed, because every picture reads
   * those of all cells. */
  bounds = new Float64Array(CELL_BOUNDS);
  /** Detail level that each slot drew at last, for cells without a common one. */
  detail = new Uint8Array(8);
  private readonly byPlace = new Map<number, Cell>();
  /** The cell of each slot, and where the slot is in its list. */
  private readonly cellOf: Cell[] = [];
  private at = new Int32Array(8);
  private split = false;
  /** Some cells are stale. */
  private stale = false;

  /** Put a new slot, or one that has moved, where it belongs. `spheres` holds the
   * middle and radius of each slot. */
  place(slot: number, spheres: Float32Array): void {
    if (!this.split && slot >= SPLIT_COUNT) this.divide(slot, spheres);
    const known = slot < this.cellOf.length ? this.cellOf[slot] : undefined;
    const cell = this.cellAt(slot, spheres);
    cell.stale = this.stale = true;
    if (cell === known) return;
    if (known) this.leave(slot);
    this.join(slot, cell);
  }

  /** A slot goes, and the last one takes its number. */
  remove(slot: number): void {
    const last = this.cellOf.length - 1;
    this.leave(slot);
    if (slot !== last) {
      this.detail[slot] = this.detail[last];
      const cell = this.cellOf[slot] = this.cellOf[last];
      const at = this.at[slot] = this.at[last];
      cell.slots[at] = slot;
      cell.full = false;
    }
    this.cellOf.pop();
  }

  clear(): void {
    for (const cell of this.cells) this.spread(cell);
    this.cells.length = this.cellOf.length = 0;
    this.byPlace.clear();
    this.split = false;
  }

  /** Give every instance of a cell its own level, which is the common one at first. */
  spread(cell: Cell): void {
    if (cell.level >= 0) for (let i = 0; i < cell.count; i++) this.detail[cell.slots[i]] = cell.level;
    cell.level = -1;
  }

  /** Measure the cells that have changed. */
  measure(spheres: Float32Array): void {
    if (!this.stale) return;
    this.stale = false;
    if (this.bounds.length < this.cells.length * CELL_BOUNDS) {
      const bounds = new Float64Array(this.cells.length * CELL_BOUNDS * 2);
      bounds.set(this.bounds);
      this.bounds = bounds;
    }
    for (const cell of this.cells) if (cell.stale) measure(cell, spheres, this.bounds);
  }

  /** The batch has grown: sort its only cell into places. */
  private divide(count: number, spheres: Float32Array): void {
    this.clear();
    this.split = true;
    for (let slot = 0; slot < count; slot++) this.join(slot, this.cellAt(slot, spheres));
  }

  private cellAt(slot: number, spheres: Float32Array): Cell {
    let place = 0;
    if (this.split) {
      for (let axis = 0; axis < 3; axis++) {
        const step = Math.floor(spheres[slot * 4 + axis] / SIDE) + COLUMNS / 2;
        place = place * COLUMNS + Math.min(Math.max(step, 0), COLUMNS - 1);
      }
    }
    let cell = this.byPlace.get(place);
    if (cell) return cell;
    cell = { slots: new Int32Array(4), count: 0, stale: true, level: -1, full: false, index: this.cells.length, place };
    this.byPlace.set(place, cell);
    this.cells.push(cell);
    return cell;
  }

  private join(slot: number, cell: Cell): void {
    if (cell.count === cell.slots.length) {
      const slots = new Int32Array(cell.count * 2);
      slots.set(cell.slots);
      cell.slots = slots;
    }
    if (slot >= this.at.length) {
      const at = new Int32Array(slot * 2);
      at.set(this.at);
      this.at = at;
      const detail = new Uint8Array(slot * 2);
      detail.set(this.detail);
      this.detail = detail;
    }
    if (cell.level !== this.detail[slot]) this.spread(cell);
    cell.slots[cell.count] = slot;
    cell.stale = this.stale = true;
    cell.full = false;
    this.cellOf[slot] = cell;
    this.at[slot] = cell.count++;
  }

  private leave(slot: number): void {
    const cell = this.cellOf[slot], at = this.at[slot];
    if (cell.level >= 0) this.detail[slot] = cell.level;
    const last = cell.slots[--cell.count];
    cell.slots[at] = last;
    this.at[last] = at;
    cell.stale = this.stale = true;
    if (cell.count > 0) return;
    this.byPlace.delete(cell.place);
    const other = this.cells.pop()!;
    if (other === cell) return;
    // The last cell takes the place of the empty one.
    this.cells[cell.index] = other;
    other.index = cell.index;
    other.stale = true;
  }
}

function measure(cell: Cell, spheres: Float32Array, bounds: Float64Array): void {
  const { slots, count } = cell;
  cell.stale = false;
  let lowX = Infinity, lowY = Infinity, lowZ = Infinity, highX = -Infinity, highY = -Infinity, highZ = -Infinity;
  let smallest = Infinity, largest = 0;
  for (let i = 0; i < count; i++) {
    const at = slots[i] * 4;
    const x = spheres[at], y = spheres[at + 1], z = spheres[at + 2], radius = spheres[at + 3];
    if (x < lowX) lowX = x;
    if (x > highX) highX = x;
    if (y < lowY) lowY = y;
    if (y > highY) highY = y;
    if (z < lowZ) lowZ = z;
    if (z > highZ) highZ = z;
    if (radius < smallest) smallest = radius;
    if (radius > largest) largest = radius;
  }
  const x = (lowX + highX) / 2, y = (lowY + highY) / 2, z = (lowZ + highZ) / 2;
  let reach = 0;
  for (let i = 0; i < count; i++) {
    const at = slots[i] * 4;
    reach = Math.max(reach, (spheres[at] - x) ** 2 + (spheres[at + 1] - y) ** 2 + (spheres[at + 2] - z) ** 2);
  }
  const to = cell.index * CELL_BOUNDS;
  bounds[to] = x;
  bounds[to + 1] = y;
  bounds[to + 2] = z;
  bounds[to + 3] = Math.sqrt(reach);
  bounds[to + 4] = smallest;
  bounds[to + 5] = largest;
}
