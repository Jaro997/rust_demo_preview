import { fold, measure } from './envelope.ts';
import type { GameVolumes } from './mixer.ts';
import type { MixerGroup, PrefabSounds } from './types.ts';

/** Most memory of decoded recordings. A big raid uses about 250 MB; with less, the shots
 * that loaded ahead are gone when they are needed. */
const MAX_BYTES = 320 * 1024 * 1024;
/** Prefabs in one request, and requests at once. */
const BATCH = 24, REQUESTS = 2;
/** Recordings that load at the same time before they are needed. */
const TOGETHER = 3;
/** A sound that is due now goes before the pictures and shapes of the scene, and files
 * that are only wanted soon go after them. */
const NOW: RequestInit = { priority: 'high' }, SOON: RequestInit = { priority: 'low' };
/** End of the name of a recording whose two sides are one. */
const ONE = '|1';

/** Prefab sounds and recordings of the installed game, loaded when they are needed. */
export class SoundFiles {
  private readonly prefabs = new Map<string, PrefabSounds | null>();
  private readonly wanted = new Set<string>();
  /** Prefabs whose sound is due. */
  private readonly urgent = new Set<string>();
  private readonly asked = new Set<string>();
  private readonly waiting = new Map<string, ((sounds: PrefabSounds | null) => void)[]>();
  private requests = 0;
  /** Recordings that are wanted soon. They load a few at a time. */
  private readonly ahead = new Set<string>();
  private preloading = 0;
  private planned = false;
  /** Decoded recordings, the one that was used longest ago first. */
  private readonly clips = new Map<string, AudioBuffer>();
  private readonly loading = new Map<string, Promise<AudioBuffer | null>>();
  private readonly broken = new Set<string>();
  private clipBytes = 0;
  private readonly decode: (data: ArrayBuffer) => Promise<AudioBuffer>;
  private readonly fetchFile: (url: string, options?: RequestInit) => Promise<Response>;

  constructor(decode: (data: ArrayBuffer) => Promise<AudioBuffer>, fetchFile = (url: string, options?: RequestInit): Promise<Response> => fetch(url, options)) {
    this.decode = decode;
    this.fetchFile = fetchFile;
  }

  get memory(): { clips: number; bytes: number; prefabs: number } { return { clips: this.clips.size, bytes: this.clipBytes, prefabs: this.prefabs.size }; }

  async json<T>(name: string, options?: RequestInit): Promise<T | null> {
    try {
      const reply = await this.fetchFile(`/local/sound/${name}`, options);
      return reply.ok ? await reply.json() as T : null;
    } catch { return null; }
  }

  mixer(): Promise<{ groups: readonly MixerGroup[]; underwater: number | null; volumes?: Partial<GameVolumes> } | null> { return this.json('mixer'); }

  /** Sounds of a prefab, null when it has none, or undefined while they load. */
  prefab(name: string): PrefabSounds | null | undefined {
    const known = this.prefabs.get(name);
    if (known === undefined && !this.asked.has(name)) {
      this.asked.add(name);
      this.wanted.add(name);
      this.plan();
    }
    return known;
  }

  /** Call `take` with the sounds of a prefab, at once when they are there. A sound that
   * waits for them is `due`, so they load before all others. */
  withPrefab(name: string, take: (sounds: PrefabSounds) => void, due = false): void {
    const known = this.prefab(name);
    if (known !== undefined) { if (known) take(known); return; }
    if (due && this.wanted.delete(name)) { this.urgent.add(name); this.plan(); }
    const list = this.waiting.get(name) ?? [];
    list.push(sounds => { if (sounds) take(sounds); });
    this.waiting.set(name, list);
  }

  private plan(): void {
    if (this.planned) return;
    this.planned = true;
    queueMicrotask(() => { this.planned = false; this.request(); });
  }

  private request(): void {
    // Prefabs that are due do not wait for a free place.
    while (this.urgent.size > 0) this.ask(this.urgent, NOW);
    while (this.wanted.size > 0 && this.requests < REQUESTS) this.ask(this.wanted);
  }

  private ask(from: Set<string>, options?: RequestInit): void {
    const names: string[] = [];
    for (const name of from) {
      names.push(name);
      from.delete(name);
      if (names.length === BATCH) break;
    }
    this.requests++;
    void this.json<Record<string, PrefabSounds | null>>(`prefabs/${encodeURIComponent(names.join('|'))}`, options).then(reply => {
      this.requests--;
      for (const name of names) {
        const sounds = reply?.[name] ?? null;
        this.prefabs.set(name, sounds);
        const list = this.waiting.get(name);
        this.waiting.delete(name);
        for (const take of list ?? []) take(sounds);
      }
      this.request();
    });
  }

  /** Load a recording that is wanted soon. */
  preload(name: string, one: boolean): void {
    const key = one ? name + ONE : name;
    if (this.clips.has(key) || this.loading.has(key) || this.broken.has(name)) return;
    this.ahead.add(key);
    if (this.preloading < TOGETHER) { this.preloading++; void this.loadAhead(); }
  }

  private async loadAhead(): Promise<void> {
    for (const key of this.ahead) {
      this.ahead.delete(key);
      // What is in memory already is worth more than what may come.
      if (!this.clips.has(key) && this.clipBytes < MAX_BYTES * 0.9) await this.recording(key, SOON);
    }
    this.preloading--;
  }

  /** A decoded recording, or a promise of one. `one` asks for both sides as one. */
  clip(name: string, one = false): AudioBuffer | Promise<AudioBuffer | null> | null {
    const key = one ? name + ONE : name;
    const known = this.clips.get(key);
    if (known) {
      this.clips.delete(key);
      this.clips.set(key, known);
      return known;
    }
    if (this.broken.has(name)) return null;
    this.ahead.delete(key);
    return this.recording(key, NOW);
  }

  private recording(key: string, options: RequestInit): Promise<AudioBuffer | null> {
    let request = this.loading.get(key);
    if (!request) {
      request = this.load(key, options).finally(() => this.loading.delete(key));
      this.loading.set(key, request);
    }
    return request;
  }

  private async load(key: string, options: RequestInit): Promise<AudioBuffer | null> {
    const one = key.endsWith(ONE), name = one ? key.slice(0, -ONE.length) : key;
    try {
      const reply = await this.fetchFile(`/local/sound/clip/${name}`, options);
      if (!reply.ok) throw new Error(String(reply.status));
      const decoded = await this.decode(await reply.arrayBuffer()), buffer = one ? fold(decoded) : decoded;
      measure(buffer);
      this.clips.set(key, buffer);
      this.clipBytes += size(buffer);
      for (const [old, unused] of this.clips) {
        if (this.clipBytes <= MAX_BYTES || old === key) break;
        this.clips.delete(old);
        this.clipBytes -= size(unused);
      }
      return buffer;
    } catch {
      this.broken.add(name);
      return null;
    }
  }
}

const size = (buffer: AudioBuffer): number => buffer.length * buffer.numberOfChannels * 4;
