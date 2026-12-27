import * as THREE from 'three';
import { shaderText } from './drawOrder.ts';
import type { DrawPool } from './drawPool.ts';
import { LOAD_PRIORITY, type LoadPriority } from './loadQueue.ts';

type Renderer = Pick<THREE.WebGLRenderer, 'compile' | 'initTexture' | 'info'> & Partial<Pick<THREE.WebGLRenderer, 'getContext'>>;
/** The declarations leave out the question whether the driver has finished. */
type Program = THREE.WebGLProgram & { isReady(): boolean };

/** What a texture costs the graphics process, in milliseconds: for itself, and for each
 * million pixels. Measured with block textures on a Radeon RX 6700 XT. */
const TEXTURE_MS = 0.3, MEGAPIXEL_MS = 1.5;
/** Time for the textures of one frame while the replay runs. A larger texture goes alone.
 * The clothes and faces of players get more: they are few, and a player shows only when
 * they are there. */
const UPLOAD_MS = 1.4, PEOPLE_MS = 4;
/** The same while the replay rests, or while all textures change their size: then a long
 * frame shows less than a missing model. */
const HURRY_MS = 8;
/** Frames whose textures may be on their way to the graphics card at once. */
const MAX_FLIGHTS = 3;

/** Hands loaded models to the GPU before the first frame that shows them: their
 * textures, and the shader of each new kind of material. A base whose models
 * loaded ahead then appears without waiting for either. */
export class GpuWarmup {
  private readonly renderer: Renderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  private readonly into: (work: () => void) => void;
  private readonly pool?: Pick<DrawPool, 'sample'>;
  private readonly kinds = new Set<string>();
  private readonly started = new WeakSet<Program>();
  /** Textures to upload for each priority, in the order in which their models loaded,
   * with what waits for each. */
  private readonly queues = Object.values(LOAD_PRIORITY).sort((a, b) => a - b).map(priority => ({ priority, textures: new Map<THREE.Texture, (() => void)[]>() }));
  /** Textures that the GPU has. Several models can bring the same one. */
  private readonly uploaded = new WeakSet<THREE.Texture>();
  /** Images that the GPU has. Another texture with the same one costs nothing. */
  private readonly images = new WeakSet<THREE.Texture['source']>();
  /** Take more textures in each frame. */
  hurry = false;
  /** The shaders of each kind of material that the driver still works on. */
  private readonly unfinished = new Map<string, Program[]>();
  private waiting: { readonly programs: readonly Program[]; readonly done: () => void }[] = [];
  /** Each one signals when the graphics card has the textures of a frame. */
  private readonly flights: WebGLSync[] = [];

  /** `into` runs work with the target of the pictures, which decides the kind of shader. */
  constructor(renderer: Renderer, scene: THREE.Scene, camera: THREE.Camera, into: (work: () => void) => void = work => { work(); }, pool?: Pick<DrawPool, 'sample'>) {
    this.pool = pool;
    this.into = into;
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
  }

  /** Prepare a loaded model for drawing: instanced, unless a mesh says that it is
   * single. The result resolves when its shaders are ready, and is undefined when
   * there is nothing to wait for. */
  add(root: THREE.Object3D): Promise<void> | undefined {
    const group = new THREE.Group();
    const kinds: string[] = [];
    for (const child of root.children) {
      if (!(child instanceof THREE.Mesh) || Array.isArray(child.material)) continue;
      const { geometry, material } = child as THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) this.queueUpload(value);
      const skinned = child instanceof THREE.SkinnedMesh;
      const single = skinned || child.userData.single === true;
      const kind = `${skinned ? 'skinned ' : single ? 'single ' : ''}${shaderKind(material, geometry)}`;
      kinds.push(kind);
      if (this.kinds.has(kind)) continue;
      this.kinds.add(kind);
      if (skinned) {
        const mesh = new THREE.SkinnedMesh(geometry, material);
        mesh.bindMode = THREE.DetachedBindMode;
        mesh.bind(child.skeleton, child.bindMatrix);
        group.add(mesh);
        continue;
      }
      if (single) { group.add(new THREE.Mesh(geometry, material)); continue; }
      if (this.pool && !material.transparent) { group.add(this.pool.sample(geometry, material)); continue; }
      const mesh = new THREE.InstancedMesh(geometry, material, 1);
      mesh.setColorAt(0, new THREE.Color());
      group.add(mesh);
    }
    if (group.children.length) this.compile(group, kinds);
    const programs = [...new Set(kinds.flatMap(kind => this.unfinished.get(kind) ?? []))];
    return programs.length ? new Promise(done => { this.waiting.push({ programs, done }); }) : undefined;
  }

  /** Prepare the shader of something that no model file holds. */
  prepare(sample: THREE.Object3D): void { this.compile(new THREE.Group().add(sample), [`sample ${sample.uuid}`]); }

  private compile(group: THREE.Group, kinds: readonly string[]): void {
    const before = new Set(this.renderer.info.programs);
    this.into(() => { this.renderer.compile(group, this.camera, this.scene); });
    const added = ((this.renderer.info.programs ?? []) as Program[]).filter(program => !before.has(program));
    // One user more than there are materials: the shader stays when they are gone, and
    // the next model of this kind finds it.
    for (const program of added) program.usedTimes++;
    if (added.length) for (const kind of kinds) if (!this.unfinished.has(kind)) this.unfinished.set(kind, added);
  }

  /** Hand one texture to the GPU when its turn comes. A second call can make it more urgent. */
  upload(texture: THREE.Texture, priority: LoadPriority = LOAD_PRIORITY.shown): Promise<void> {
    return new Promise(done => {
      const waiting = this.queueUpload(texture, priority);
      if (waiting) waiting.push(done); else done();
    });
  }

  /** The work of one frame. Uploading the textures of all new models at once
   * would hold up the picture. With `hurry` a frame may take longer. */
  step(hurry = false): void {
    this.uploadTextures(hurry);
    this.readShader();
    if (!this.waiting.length) return;
    this.waiting = this.waiting.filter(({ programs, done }) => {
      // A program without users has gone, and nothing would ever read it.
      if (!programs.every(program => this.started.has(program) || !this.renderer.info.programs?.includes(program))) return true;
      done();
      return false;
    });
    for (const [kind, programs] of this.unfinished) if (programs.every(program => this.started.has(program))) this.unfinished.delete(kind);
  }

  /** What waits for this texture, or undefined when the GPU has it. */
  private queueUpload(texture: THREE.Texture, priority: LoadPriority = LOAD_PRIORITY.shown): (() => void)[] | undefined {
    if (this.uploaded.has(texture)) return undefined;
    const queue = this.queues.find(({ textures }) => textures.has(texture));
    if (queue && queue.priority <= priority) return queue.textures.get(texture);
    const waiting = queue?.textures.get(texture) ?? [];
    if (queue) queue.textures.delete(texture);
    else texture.addEventListener('dispose', this.forget);
    this.queues.find(entry => entry.priority === priority)!.textures.set(texture, waiting);
    return waiting;
  }

  /** A model can unload before its turn. */
  private readonly forget = (event: { target: THREE.Texture }): void => {
    event.target.removeEventListener('dispose', this.forget);
    this.settle(event.target);
    this.uploaded.delete(event.target);
  };

  /** Take a texture out of its queue. */
  private settle(texture: THREE.Texture): void {
    const textures = this.queues.find(queue => queue.textures.has(texture))?.textures;
    const waiting = textures?.get(texture) ?? [];
    textures?.delete(texture);
    for (const done of waiting) done();
  }

  private uploadTextures(hurry: boolean): void {
    this.uploadsDone();
    if (this.flights.length >= MAX_FLIGHTS || !this.queues.some(({ textures }) => textures.size > 0)) return;
    const gl = this.renderer.getContext?.() as WebGL2RenderingContext | undefined;
    let cost = 0;
    for (const { priority, textures } of this.queues) {
      const people = priority === LOAD_PRIORITY.people || priority === LOAD_PRIORITY.peopleDetails;
      const most = hurry || this.hurry ? HURRY_MS : people ? PEOPLE_MS : UPLOAD_MS;
      for (const texture of textures.keys()) {
        const image = texture.image as { width?: number; height?: number } | null;
        const own = this.images.has(texture.source) ? 0 : TEXTURE_MS + (image?.width ?? 0) * (image?.height ?? 0) / 1e6 * MEGAPIXEL_MS;
        if (cost && cost + own > most) break;
        this.send(texture, gl);
        this.uploaded.add(texture);
        this.images.add(texture.source);
        this.settle(texture);
        cost += own;
      }
      if (textures.size > 0) break;
    }
    const fence = gl?.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (fence) this.flights.push(fence);
  }

  /** A busy graphics card gets no more textures before it has taken older ones.
   * Otherwise they pile up, and the page waits for all of them at its next question. */
  uploadsDone(): boolean {
    const { flights } = this;
    if (!flights.length) return true;
    const gl = this.renderer.getContext!() as WebGL2RenderingContext;
    // A fence of a lost card has no state, and never signals.
    while (flights.length && gl.getSyncParameter(flights[0], gl.SYNC_STATUS) !== gl.UNSIGNALED) gl.deleteSync(flights.shift()!);
    return flights.length === 0;
  }

  /** The renderer reserves the memory of a texture first, which the browser then has to
   * clear for each mip. Sending complete mips instead takes less than half the time.
   * Plain pixels go another way in the renderer and need the memory first. */
  private send(texture: THREE.Texture, gl: WebGL2RenderingContext | undefined): void {
    const { mipmaps } = texture;
    if (!gl || !(texture instanceof THREE.CompressedTexture) || texture instanceof THREE.CompressedArrayTexture || (texture.format as THREE.AnyPixelFormat) === THREE.RGBAFormat || !mipmaps?.length) {
      this.renderer.initTexture(texture);
      return;
    }
    gl.texStorage2D = target => { gl.texParameteri(target, gl.TEXTURE_MAX_LEVEL, mipmaps.length - 1); };
    gl.compressedTexSubImage2D = (target: number, level: number, _x: number, _y: number, width: number, height: number, format: number, data: unknown) => {
      gl.compressedTexImage2D(target, level, format, width, height, 0, data as ArrayBufferView);
    };
    try {
      this.renderer.initTexture(texture);
    } finally {
      // The methods of the prototype show again.
      Reflect.deleteProperty(gl, 'texStorage2D');
      Reflect.deleteProperty(gl, 'compressedTexSubImage2D');
    }
  }

  /** Read back at most one shader that the driver has finished. The renderer does
   * this at the first use, where the reads of all new shaders add up. */
  private readShader(): void {
    for (const program of (this.renderer.info.programs ?? []) as Program[]) {
      if (this.started.has(program) || !program.isReady()) continue;
      this.started.add(program);
      program.getUniforms();
      return;
    }
  }
}

/** Text that is equal for draws with the same shader. A difference that it misses
 * costs a late compile, never a wrong picture. */
function shaderKind(material: THREE.Material, geometry: THREE.BufferGeometry): string {
  return `${shaderText(material)} ${Object.keys(geometry.attributes).sort().join()}`;
}
