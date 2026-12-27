import * as THREE from 'three';

/** Pixels of the texture for one transform: three rows of four numbers. */
export const ROWS = 3;
/** Players at the same time. A vertex keeps the number of its row in one byte. */
const PLAYERS = 192;

/** The part of the renderer that the type declarations leave out. */
interface State { pixelStorei(name: number, value: number | boolean): void; bindTexture(target: number, texture: WebGLTexture): void }

/** The transforms of the bones of all players in one texture, with a row for each. The first
 * transform of a row is that of the player. */
export class BoneRows {
  readonly texture: THREE.DataTexture;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly places: Float32Array<ArrayBuffer>;
  private readonly width: number;
  /** Numbers of one row. */
  private readonly stride: number;
  private readonly taken = new Uint8Array(PLAYERS);
  /** The rows between these two have changed. */
  private first = PLAYERS;
  private last = -1;

  constructor(renderer: THREE.WebGLRenderer, bones: number) {
    this.renderer = renderer;
    this.width = (bones + 1) * ROWS;
    this.stride = this.width * 4;
    this.places = new Float32Array(this.stride * PLAYERS);
    this.texture = new THREE.DataTexture(this.places, this.width, PLAYERS, THREE.RGBAFormat, THREE.FloatType);
    this.texture.needsUpdate = true;
  }

  /** A free row, or -1. The lowest one, so that the rows in use stay together. */
  take(): number {
    const row = this.taken.indexOf(0);
    if (row >= 0) this.taken[row] = 1;
    return row;
  }

  give(row: number): void { if (row >= 0) this.taken[row] = 0; }

  /** Take the place of a player, and the transforms of the bones when they are new. */
  move(row: number, world: THREE.Matrix4, bones: Float32Array | null): void {
    const { places } = this, { elements } = world, at = row * this.stride;
    let moved = bones !== null;
    for (let line = 0; line < ROWS; line++) for (let column = 0; column < 4; column++) {
      const to = at + line * 4 + column, value = Math.fround(elements[column * 4 + line]);
      if (places[to] === value) continue;
      places[to] = value;
      moved = true;
    }
    if (bones) places.set(bones, at + ROWS * 4);
    if (!moved) return;
    if (row < this.first) this.first = row;
    if (row > this.last) this.last = row;
  }

  /** Send the changed rows to the graphics card in one piece. */
  upload(): void {
    const { renderer, texture, first, last, width } = this;
    if (last < 0) return;
    this.first = PLAYERS;
    this.last = -1;
    const { __webglTexture: own } = renderer.properties.get(texture) as { __webglTexture?: WebGLTexture };
    // The first time, the renderer makes the texture and sends all of it.
    if (!own || texture.version === 0) { texture.needsUpdate = true; return; }
    const gl = renderer.getContext() as WebGL2RenderingContext, state = renderer.state as unknown as State;
    state.bindTexture(gl.TEXTURE_2D, own);
    state.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    state.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    state.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, first, width, last - first + 1, gl.RGBA, gl.FLOAT, this.places, first * this.stride);
  }

  /** The graphics card has lost the texture. */
  restore(): void { this.texture.needsUpdate = true; }

  dispose(): void { this.texture.dispose(); }
}
