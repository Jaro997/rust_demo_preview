/** More gaps than this at once show everything, which costs less than to look behind each. */
const MAX_GAPS = 64;
/** Metres around the edge of a gap for the way of the camera. */
const GAP_ROOM = 0.5;

/** A slot is hidden when this many answers in a row say so. Each looks at another corner
 * of the pixels, so that thin gaps count as well. */
export const LOOKS = 4;

/** Where the slots are: 16 numbers for each, with its middle at the fourth, eighth, and
 * twelfth, and its radius. */
interface Places { readonly matrices: Float32Array; readonly radii: Float32Array; readonly usedSlots: number }

interface Eye { readonly x: number; readonly y: number; readonly z: number }
/** Middle and radius of something solid that went away, and the first question that knew. */
interface Gap { readonly x: number; readonly y: number; readonly z: number; readonly radius: number; readonly serial: number }
/** What a gap opens to an eye: a direction, the distance of its near side, and a width. */
interface Cone { readonly x: number; readonly y: number; readonly z: number; readonly near: number; readonly width: number }

const coneOf = (eye: Eye, { x: gx, y: gy, z: gz, radius }: Gap): Cone => {
  const x = gx - eye.x, y = gy - eye.y, z = gz - eye.z, away = Math.hypot(x, y, z);
  return { x: x / away, y: y / away, z: z / away, near: away - radius, width: radius / Math.sqrt(Math.max(away * away - radius * radius, 1e-9)) };
};

/** Whether a slot may show through one of the gaps. */
function opens(cones: readonly Cone[], eye: Eye, { matrices, radii }: Places, slot: number): boolean {
  const at = slot * 16, radius = radii[slot];
  const x = matrices[at + 3] - eye.x, y = matrices[at + 7] - eye.y, z = matrices[at + 11] - eye.z;
  for (const cone of cones) {
    if (cone.near < GAP_ROOM) return true;
    const along = x * cone.x + y * cone.y + z * cone.z;
    if (along + radius < cone.near) continue;
    const beside = Math.sqrt(Math.max(0, x * x + y * y + z * z - along * along));
    if (beside <= along * cone.width + radius * (1 + cone.width) + GAP_ROOM) return true;
  }
  return false;
}

/** Whoever draws a slot. */
export interface Watcher { /** One of its slots has appeared or vanished. */ sighted: boolean }

/** Which slots of a pool nobody can see. In doubt a slot counts as seen. */
export class Sight {
  /** 1 for a slot that nobody can see. */
  hidden: Uint8Array;
  /** Grows whenever a slot appears or vanishes. */
  version = 0;
  /** Grows whenever everything appears again. */
  reveals = 0;
  /** Who draws each slot. */
  watchers: (Watcher | undefined)[];
  /** Somebody asks which slots can be seen. */
  watched = false;
  /** Number of the last question. */
  private serial = 0;
  /** The first question whose answer counts for each slot. */
  private since: Uint32Array;
  /** The first question that may hide something. */
  private first = 0;
  /** The last answers, the newest at the end. Each has one bit for each slot. */
  private readonly answers: { bits: Uint32Array; serial: number }[] = [];
  /** The same as `hidden`, with one bit for each slot. */
  private bits: Uint32Array;
  /** New gaps. */
  private gaps: Gap[] = [];
  /** Gaps that the last answers did not all know. */
  private recent: Gap[] = [];

  constructor(slots: number) {
    this.hidden = new Uint8Array(slots);
    this.since = new Uint32Array(slots);
    this.bits = new Uint32Array(Math.ceil(slots / 32));
    this.watchers = new Array<Watcher | undefined>(slots).fill(undefined);
  }

  grow(slots: number): void {
    const { hidden, since, bits } = this;
    this.watchers = [...this.watchers, ...new Array<undefined>(slots - this.watchers.length).fill(undefined)];
    this.hidden = new Uint8Array(slots);
    this.hidden.set(hidden);
    this.since = new Uint32Array(slots);
    this.since.set(since);
    this.bits = new Uint32Array(Math.ceil(slots / 32));
    this.bits.set(bits);
  }

  /** A slot has new contents. Questions that are on their way did not know them. */
  show(slot: number): void {
    this.since[slot] = this.serial + 1;
    if (this.hidden[slot] === 0) return;
    this.set(slot, 0);
    this.version++;
  }

  private set(slot: number, value: number): void {
    this.hidden[slot] = value;
    const watcher = this.watchers[slot];
    if (watcher) watcher.sighted = true;
    const bit = 1 << (slot & 31);
    if (value) this.bits[slot >>> 5] |= bit;
    else this.bits[slot >>> 5] &= ~bit;
  }

  /** The eye is somewhere else. Answers for the new place still count. */
  reveal(): void {
    this.answers.length = 0;
    this.hidden.fill(0);
    this.bits.fill(0);
    this.version++;
    this.reveals++;
  }

  /** Nothing is known any more. */
  reset(): void {
    this.gaps.length = this.recent.length = 0;
    this.first = this.serial + 1;
    this.reveal();
  }

  /** Whether there are enough answers to hide something. */
  get known(): boolean { return this.answers.length === LOOKS; }

  /** Something solid is gone or has moved, and what is behind it may show now. */
  leave(x: number, y: number, z: number, radius: number): void { if (this.watched) this.gaps.push({ x, y, z, radius, serial: this.serial + 1 }); }

  /** Number of a new question. */
  ask(): number { return ++this.serial; }

  /** Take the answer to a question: a bit for each slot, set when it is hidden. */
  answer(found: Uint32Array, serial: number, eye: Eye, places: Places): void {
    const { answers, bits, since } = this;
    const { length } = found;
    const entry = answers.length === LOOKS ? answers.shift()! : { bits: new Uint32Array(length), serial };
    if (entry.bits.length !== length) entry.bits = new Uint32Array(length);
    entry.bits.set(found);
    entry.serial = serial;
    answers.push(entry);
    const oldest = answers[0].serial, enough = this.known;
    this.recent = this.recent.filter(gap => gap.serial > oldest);
    const cones = this.recent.map(gap => coneOf(eye, gap));
    let changed = false;
    for (let word = 0; word < length; word++) {
      let all = enough ? found[word] : 0;
      for (let i = 0; all !== 0 && i < LOOKS - 1; i++) all &= answers[i].bits[word];
      for (let differ = all ^ bits[word]; differ !== 0; differ &= differ - 1) {
        const bit = 31 - Math.clz32(differ & -differ), slot = word * 32 + bit;
        const next = (all >>> bit) & 1;
        if (next && (since[slot] > oldest || this.first > oldest || opens(cones, eye, places, slot))) continue;
        this.set(slot, next);
        changed = true;
      }
    }
    if (changed) this.version++;
  }

  /** Show what the gaps since the last call may have opened to an eye. */
  open(eye: Eye, places: Places): void {
    const { gaps, recent, bits } = this;
    if (!gaps.length) return;
    this.gaps = [];
    recent.push(...gaps);
    const cones = gaps.map(gap => coneOf(eye, gap));
    if (recent.length > MAX_GAPS || cones.some(({ near }) => near < GAP_ROOM)) { this.reset(); return; }
    let changed = false;
    for (let word = 0; word * 32 < places.usedSlots; word++) for (let left = bits[word]; left !== 0; left &= left - 1) {
      const slot = word * 32 + 31 - Math.clz32(left & -left);
      if (!opens(cones, eye, places, slot)) continue;
      this.set(slot, 0);
      changed = true;
    }
    if (changed) this.version++;
  }
}
