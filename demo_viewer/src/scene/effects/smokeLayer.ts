import * as THREE from 'three';

// Large smoke covers the picture many times over, and with smooth edges every pixel has
// several samples. Its pictures are blurred at that size anyway. So it goes into a small
// picture without samples first, and that one lies over the world once.

const VERTEX = `#version 300 es
void main() { gl_Position = vec4( vec2( gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0 ), 0.0, 1.0 ); }
`;
const HEAD = 'precision highp float;\nprecision highp sampler2D;\nuniform sampler2D deep;\n';

/** The depth of the world for the small picture: at the edge of a thing the near and the
 * far side in turns, so that a pixel finds its own side close by. */
const REDUCE = `#version 300 es
${HEAD}uniform int share;
uniform bool reversed;
void main() {
  ivec2 cell = ivec2( gl_FragCoord.xy ), size = textureSize( deep, 0 ), from = cell * share;
  vec2 range = vec2( 1.0, 0.0 );
  for ( int i = 0; i < 4; i ++ ) {
    float depth = texelFetch( deep, min( from + ivec2( i & 1, i >> 1 ) * ( share / 2 ), size - 1 ), 0 ).r;
    range = vec2( min( range.x, depth ), max( range.y, depth ) );
  }
  // Both grow with the nearness.
  vec2 near = reversed ? range : 1.0 - range.yx;
  bool edge = near.y > near.x * 1.15;
  gl_FragDepth = ! edge ? ( range.x + range.y ) * 0.5 : ( ( cell.x + cell.y ) & 1 ) == 0 ? range.x : range.y;
}
`;

/** Lays the small picture over the world. At the edges of things a pixel takes only what
 * is at its own depth. */
const compose = (both: boolean): string => `#version 300 es
${both ? '#extension GL_EXT_blend_func_extended : require\n' : ''}${HEAD}
uniform sampler2D shallow;
uniform sampler2D tones;
uniform sampler2D covers;
uniform vec4 lens;
/** The part of the small picture that is in use. */
uniform ivec2 size;
${both ? 'layout( location = 0, index = 0 ) out vec4 tone;\nlayout( location = 0, index = 1 ) out vec4 cover;' : 'uniform bool second;\nlayout( location = 0 ) out vec4 result;\nvec4 tone;\nvec4 cover;'}
float away( float depth ) { return lens.x / ( depth * lens.z + lens.w + lens.y ); }
void main() {
  vec2 place = clamp( gl_FragCoord.xy / vec2( textureSize( deep, 0 ) ) * vec2( size ), vec2( 0.5 ), vec2( size ) - 0.5 );
  vec2 at = place / vec2( textureSize( shallow, 0 ) );
  place -= 0.5;
  ivec2 first = ivec2( floor( place ) );
  vec2 part = place - vec2( first );
  float own = away( texelFetch( deep, ivec2( gl_FragCoord.xy ), 0 ).r );
  vec4 parts = vec4( ( 1.0 - part.x ) * ( 1.0 - part.y ), part.x * ( 1.0 - part.y ), ( 1.0 - part.x ) * part.y, part.x * part.y ), other;
  ivec2 cells[ 4 ];
  for ( int i = 0; i < 4; i ++ ) {
    cells[ i ] = clamp( first + ivec2( i & 1, i >> 1 ), ivec2( 0 ), size - 1 );
    other[ i ] = away( texelFetch( shallow, cells[ i ], 0 ).r );
  }
  vec4 differ = abs( other - own ) / own;
  if ( max( max( differ.x, differ.y ), max( differ.z, differ.w ) ) < 0.05 ) {
    tone = textureLod( tones, at, 0.0 );
    cover = textureLod( covers, at, 0.0 );
  } else {
    parts = ( parts + 0.01 ) / ( differ * differ + 0.0025 );
    parts /= dot( parts, vec4( 1.0 ) );
    tone = cover = vec4( 0.0 );
    for ( int i = 0; i < 4; i ++ ) {
      tone += texelFetch( tones, cells[ i ], 0 ) * parts[ i ];
      cover += texelFetch( covers, cells[ i ], 0 ) * parts[ i ];
    }
  }
  if ( max( max( cover.r, cover.g ), cover.b ) <= 0.0 ) discard;
  ${both ? '' : 'result = second ? tone : cover;'}
}
`;

/** The first of the texture units, behind all that the renderer uses. */
const UNIT = 27;
/** Where the particles find the smoke in front of them. */
export const BEFORE_UNIT = UNIT + 4;
const NOTHING = new Float32Array(4);

/** Pixels of the picture for one of the small one, along each side. One is no small one. */
export type SmokeShare = 1 | 2 | 4;

/** Smoke covers the picture this many times before the small picture pays off, and it
 * stays in use down to the lower number, so that it does not come and go. */
const PAYS = 10, STAYS = 6;
/** This much of the smoke must be blurred for the smallest picture, and the same. */
const BLURRED = 0.85, STAYS_BLURRED = 0.7;

/** Which small picture smoke gets that covers the whole one `layers` times. `blurred` is
 * its share with a very blurred picture, and `last` what the picture before had. */
export function shareFor(wanted: SmokeShare, layers: number, blurred: number, last: SmokeShare): SmokeShare {
  if (wanted === 1 || !(layers > (last > 1 ? STAYS : PAYS))) return 1;
  return wanted === 4 || blurred > (last === 4 ? STAYS_BLURRED : BLURRED) ? 4 : 2;
}

type Gl = WebGL2RenderingContext;
interface Program { readonly program: WebGLProgram; readonly places: Map<string, WebGLUniformLocation | null> }
interface Blending { readonly ONE_MINUS_SRC1_COLOR_WEBGL: number }

/** A picture with fewer pixels and without samples for large smoke. It holds what the
 * smoke adds to the world, and how much of each colour it covers. */
export class SmokeLayer {
  private readonly gl: Gl;
  private readonly blending: Blending | null;
  private readonly reduce: Program;
  private readonly compose: Program;
  private readonly parallel: { readonly COMPLETION_STATUS_KHR: number } | null;
  private built = false;
  private width = 0;
  private height = 0;
  private readonly textures: Record<'deep' | 'shallow' | 'tones' | 'covers' | 'before', WebGLTexture | null> = { deep: null, shallow: null, tones: null, covers: null, before: null };
  /** Targets of the whole depth, of the small one, and of the small picture. */
  private frames: Record<'deep' | 'shallow' | 'small', WebGLFramebuffer | null> = { deep: null, shallow: null, small: null };

  /** Pixels of the small picture that the last `fill` used. */
  private wide = 0;
  private high = 0;

  constructor(gl: Gl) {
    this.gl = gl;
    this.blending = gl.getExtension('WEBGL_blend_func_extended') as Blending | null;
    this.parallel = gl.getExtension('KHR_parallel_shader_compile') as SmokeLayer['parallel'];
    this.reduce = this.build(REDUCE);
    this.compose = this.build(compose(this.blending !== null));
  }

  /** The browser builds the programs without holding up the page, unless one asks. */
  private build(fragment: string): Program {
    const { gl } = this, program = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    return { program, places: new Map() };
  }

  /** Whether the programs are there. */
  get ready(): boolean {
    if (this.built) return true;
    const { gl, parallel } = this, programs = [this.reduce.program, this.compose.program];
    if (parallel && !programs.every(program => gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR) as boolean)) return false;
    return this.built = programs.every(program => gl.getProgramParameter(program, gl.LINK_STATUS) as boolean);
  }

  private place({ program, places }: Program, name: string): WebGLUniformLocation | null {
    let place = places.get(name);
    if (place === undefined) places.set(name, place = this.gl.getUniformLocation(program, name));
    return place;
  }

  private resize(width: number, height: number): void {
    if (this.width === width && this.height === height) return;
    this.release();
    this.width = width;
    this.height = height;
    const { gl, textures, frames } = this, small = [Math.ceil(width / 2), Math.ceil(height / 2)] as const;
    const make = (format: number, [w, h]: readonly [number, number], filter: number): WebGLTexture => {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
      for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, filter);
      for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, name, gl.CLAMP_TO_EDGE);
      return texture;
    };
    textures.deep = make(gl.DEPTH_COMPONENT32F, [width, height], gl.NEAREST);
    textures.shallow = make(gl.DEPTH_COMPONENT32F, small, gl.NEAREST);
    textures.tones = make(gl.RGBA8, small, gl.LINEAR);
    textures.covers = make(gl.RGBA8, small, gl.LINEAR);
    textures.before = make(gl.RGBA8, small, gl.LINEAR);
    const frame = (depth: WebGLTexture, ...colors: WebGLTexture[]): WebGLFramebuffer => {
      const made = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, made);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
      colors.forEach((color, i) => { gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, color, 0); });
      gl.drawBuffers(colors.length ? colors.map((_, i) => gl.COLOR_ATTACHMENT0 + i) : [gl.NONE]);
      return made;
    };
    frames.deep = frame(textures.deep);
    frames.shallow = frame(textures.shallow);
    frames.small = frame(textures.shallow, textures.tones, textures.covers, textures.before);
  }

  /** Fill the small picture. `main` is where the world is, and `paint` draws the smoke with
   * the program that is in use. One pixel stands for `share` pixels along each side: 2 or 4. */
  fill({ state }: THREE.WebGLRenderer, main: WebGLFramebuffer, program: WebGLProgram, width: number, height: number, share: number, paint: () => void): void {
    const { gl, frames, reduce } = this, wide = this.wide = Math.ceil(width / share), high = this.high = Math.ceil(height / share);
    if (this.width !== width || this.height !== height) {
      state.activeTexture(gl.TEXTURE0 + UNIT);
      this.resize(width, height);
      // The renderer still believes in what it had there.
      state.unbindTexture();
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, main);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, frames.deep);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, frames.shallow);
    gl.viewport(0, 0, wide, high);
    this.use(state, reduce, ['deep']);
    gl.uniform1i(this.place(reduce, 'share'), share);
    gl.uniform1i(this.place(reduce, 'reversed'), state.buffers.depth.getReversed() ? 1 : 0);
    gl.depthMask(true);
    gl.depthFunc(gl.ALWAYS);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.depthMask(false);
    gl.depthFunc(state.buffers.depth.getReversed() ? gl.GEQUAL : gl.LEQUAL);
    gl.bindFramebuffer(gl.FRAMEBUFFER, frames.small);
    gl.clearBufferfv(gl.COLOR, 0, NOTHING);
    gl.clearBufferfv(gl.COLOR, 1, NOTHING);
    gl.clearBufferfv(gl.COLOR, 2, NOTHING);
    // A picture must not be read while it is drawn, not even by chance.
    state.bindTexture(gl.TEXTURE_2D, this.textures.deep!, gl.TEXTURE0 + BEFORE_UNIT);
    state.useProgram(program);
    paint();
    gl.bindFramebuffer(gl.FRAMEBUFFER, main);
    gl.viewport(0, 0, width, height);
  }

  /** From here on, one channel of the small picture counts the smoke anew. */
  count(place: number): void {
    const { gl } = this;
    gl.colorMask(place === 0, place === 1, place === 2, place === 3);
    gl.clearBufferfv(gl.COLOR, 2, NOTHING);
    gl.colorMask(true, true, true, true);
  }

  /** What a pixel of the whole picture has to be multiplied with to find its place in the
   * small one. */
  get scale(): readonly [number, number] { return [this.wide / Math.ceil(this.width / 2) / this.width, this.high / Math.ceil(this.height / 2) / this.height]; }

  /** Lay the small picture over the world. Before and after it, the blending is that of
   * a paint that covers. */
  lay({ state }: THREE.WebGLRenderer, program: WebGLProgram, camera: THREE.Camera): void {
    const { gl, compose, blending } = this, e = camera.projectionMatrix.elements;
    this.use(state, compose, ['deep', 'shallow', 'tones', 'covers']);
    const reversed = state.buffers.depth.getReversed();
    gl.uniform4f(this.place(compose, 'lens'), e[14], e[10], reversed ? 1 : 2, reversed ? 0 : -1);
    gl.uniform2i(this.place(compose, 'size'), this.wide, this.high);
    gl.disable(gl.DEPTH_TEST);
    if (blending) {
      gl.blendFunc(gl.ONE, blending.ONE_MINUS_SRC1_COLOR_WEBGL);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } else for (const second of [0, 1]) {
      gl.uniform1i(this.place(compose, 'second'), second);
      if (second) gl.blendFunc(gl.ONE, gl.ONE); else gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_COLOR);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.enable(gl.DEPTH_TEST);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    state.bindTexture(gl.TEXTURE_2D, this.textures.before!, gl.TEXTURE0 + BEFORE_UNIT);
    state.useProgram(program);
  }

  private use(state: THREE.WebGLState, program: Program, names: readonly (keyof SmokeLayer['textures'])[]): void {
    const { gl } = this;
    state.useProgram(program.program);
    names.forEach((name, i) => {
      state.bindTexture(gl.TEXTURE_2D, this.textures[name]!, gl.TEXTURE0 + UNIT + i);
      gl.uniform1i(this.place(program, name), UNIT + i);
    });
  }

  dispose(): void {
    this.release();
    for (const { program } of [this.reduce, this.compose]) this.gl.deleteProgram(program);
  }

  private release(): void {
    const { gl, textures, frames } = this;
    for (const name of Object.keys(textures) as (keyof typeof textures)[]) { gl.deleteTexture(textures[name]); textures[name] = null; }
    for (const name of Object.keys(frames) as (keyof typeof frames)[]) { gl.deleteFramebuffer(frames[name]); frames[name] = null; }
    this.width = this.height = 0;
  }
}
