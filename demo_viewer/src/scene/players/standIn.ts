import type * as THREE from 'three';
import type { Crowd, Kind, Member, Seat } from './crowd.ts';
import { isSkin, watchTextures } from './painter.ts';
import { merging, placing, type Placement, type Shape, type Work } from './pieces.ts';

/** Milliseconds for which better textures may keep coming before the picture is painted again. */
const SETTLES = 400;

/** A player as one mesh with one picture. Making it takes some milliseconds, so it comes in
 * small steps over several pictures. */
export class StandIn {
  /** It can draw. */
  ready = false;
  member?: Member;
  private readonly crowd: Crowd;
  private readonly kind: Kind;
  private readonly row: number;
  private readonly shapes: readonly Shape[];
  private readonly prepare: (group: THREE.Group) => Promise<void> | undefined;
  private work?: Work<void>;
  /** A seat that waits for its player. */
  private held?: Seat;
  private placements: Placement[] = [];
  /** Better textures have come than those in the picture. */
  private faded: () => boolean = () => false;
  private fadedAt = NaN;
  private disposed = false;

  constructor(crowd: Crowd, kind: Kind, row: number, shapes: readonly Shape[], prepare: (group: THREE.Group) => Promise<void> | undefined) {
    this.crowd = crowd;
    this.kind = kind;
    this.row = row;
    this.shapes = shapes;
    this.prepare = prepare;
    this.work = this.making();
  }

  /** There is something left to do. */
  get busy(): boolean { return this.work !== undefined; }

  /** Go on until `deadline`, a moment of the page clock. One step always gets done. */
  build(deadline: number): void {
    while (this.work) {
      if (this.work.next().done) this.work = undefined;
      if (performance.now() >= deadline) return;
    }
  }

  private *making(): Work<void> {
    const { crowd, kind, row } = this;
    const placements = this.placements = yield* placing(this.shapes, isSkin);
    let vertices = 0, corners = 0;
    for (const { piece } of placements) { vertices += piece.uv.length / 2; corners += piece.index.length + piece.coarse.length; }
    const seat = this.held = crowd.reserve(kind, vertices, corners);
    yield;
    const merged = yield* merging(placements, seat.group.tile(seat.cell), row);
    yield;
    this.member = crowd.join(seat, merged);
    this.held = undefined;
    yield;
    yield* this.painting(this.member);
    const waits = this.prepare(this.member.sample());
    const show = (): void => { this.ready = !this.disposed; };
    if (waits) void waits.then(show, show); else show();
  }

  private *painting({ group: { picture }, tile }: Member): Work<void> {
    this.faded = watchTextures(this.shapes);
    this.fadedAt = NaN;
    const { placements, crowd: { painter } } = this;
    for (let i = 0; i < placements.length; i++) {
      painter.paint(picture, tile, placements[i], i === placements.length - 1);
      yield;
    }
  }

  /** Look for better textures. True when the picture has to be painted again, also while it
   * waits for more of them: a pause brings no other picture by itself. */
  refresh(): boolean {
    if (this.work || !this.member || !this.faded()) return false;
    const now = performance.now();
    if (Number.isNaN(this.fadedAt)) this.fadedAt = now;
    if (now - this.fadedAt < SETTLES) return true;
    this.work = this.painting(this.member);
    return true;
  }

  dispose(): void {
    this.disposed = true;
    this.ready = false;
    this.work = undefined;
    if (this.held) this.crowd.leave(this.held);
    this.held = undefined;
    this.member?.dispose();
  }
}
