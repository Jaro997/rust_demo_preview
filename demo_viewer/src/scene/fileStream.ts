import type { StreamReply, StreamRequest } from './fileStream.worker.ts';
import type { LoadPriority } from './loadQueue.ts';
import type { FileSource } from './localModels.ts';

/** Files that the server works on at once: some more than it has threads, so that none of
 * them waits for the page. The rest waits here, where its order can still change. */
const MAX_OPEN = 24;

interface Waiting {
  readonly url: URL;
  readonly address: string;
  readonly maximum: number;
  readonly needed?: () => boolean;
  readonly order: number;
  priority: LoadPriority;
  readonly resolve: (file: Uint8Array<ArrayBuffer>) => void;
  readonly reject: (error: unknown) => void;
}

export const noLongerNeeded = (url: URL): Error => new Error(`${url.pathname}: no longer needed`);

/** The part of a worker that is used here. */
export interface StreamWorker {
  postMessage(request: StreamRequest): void;
  onmessage: ((event: MessageEvent<StreamReply>) => void) | null;
  terminate(): void;
}

/** Fetches the files of the installed game over one connection, the most urgent one next.
 * A model needs a dozen small ones, and a request of its own for each would take longer
 * than its data. */
export class FileStream implements FileSource {
  private readonly baseUrl: string;
  private readonly worker: StreamWorker;
  /** Takes over when there is no connection. */
  private readonly single: FileSource;
  private broken = false;
  private answered = false;
  /** The most urgent ones stand at the end once they are sorted. */
  private readonly waiting: Waiting[] = [];
  /** The same files by their address. A scene raises thousands of them at once. */
  private readonly byAddress = new Map<string, Waiting[]>();
  private readonly open = new Map<number, Waiting>();
  private sorted = true;
  private scheduled = false;
  private count = 0;
  private disposed = false;

  constructor(baseUrl: URL, worker: StreamWorker, single: FileSource) {
    this.baseUrl = baseUrl.href;
    this.worker = worker;
    this.single = single;
    worker.onmessage = ({ data }) => { this.receive(data); };
    worker.postMessage({ url: `${this.baseUrl.replace(/^http/, 'ws')}stream` });
  }

  fetch(url: URL, maximum: number, priority: LoadPriority, needed?: () => boolean): Promise<Uint8Array<ArrayBuffer>> {
    if (this.disposed) return Promise.reject(new Error('asset library is disposed'));
    if (this.broken) return this.single.fetch(url, maximum, priority, needed);
    return new Promise((resolve, reject) => {
      const file = { url, address: url.href, maximum, needed, order: this.count++, priority, resolve, reject };
      this.waiting.push(file);
      const same = this.byAddress.get(file.address);
      if (same) same.push(file); else this.byAddress.set(file.address, [file]);
      this.sorted = false;
      this.schedule();
    });
  }

  raise(url: URL, priority: LoadPriority): void {
    if (this.broken) this.single.raise(url, priority);
    for (const file of this.byAddress.get(url.href) ?? []) {
      if (file.priority <= priority) continue;
      file.priority = priority;
      this.sorted = false;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.worker.terminate();
    for (const { reject } of [...this.open.values(), ...this.waiting]) reject(new Error('asset library is disposed'));
    this.open.clear();
    this.byAddress.clear();
    this.waiting.length = 0;
  }

  /** Whoever asks for one file mostly asks for more in the same moment. */
  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.start();
    });
  }

  private start(): void {
    const room = MAX_OPEN - this.open.size;
    if (room <= 0 || !this.waiting.length) return;
    if (!this.sorted) this.waiting.sort((a, b) => b.priority - a.priority || b.order - a.order);
    this.sorted = true;
    const files: Waiting[] = [];
    while (files.length < room && this.waiting.length) {
      const file = this.waiting.pop()!;
      const same = this.byAddress.get(file.address)!;
      if (same.length > 1) same.splice(same.indexOf(file), 1); else this.byAddress.delete(file.address);
      if (file.needed?.() === false) { file.reject(noLongerNeeded(file.url)); continue; }
      files.push(file);
      this.open.set(file.order, file);
    }
    if (!files.length) return;
    this.worker.postMessage({ files: files.map(({ order, address }) => ({ number: order, target: address.slice(this.baseUrl.length) })) });
  }

  private receive(reply: StreamReply): void {
    if ('closed' in reply) { this.closed(); return; }
    const { number, status, buffer } = reply;
    const file = this.open.get(number);
    if (!file) return;
    this.answered = true;
    this.open.delete(number);
    if (status !== 200) file.reject(new Error(`asset request failed: ${status}`));
    else if (buffer.byteLength > file.maximum) file.reject(new Error('asset response exceeds byte limit'));
    else file.resolve(new Uint8Array(buffer));
    this.schedule();
  }

  /** The server has gone, or it does not know this way. */
  private closed(): void {
    const files = [...this.open.values()];
    this.open.clear();
    if (this.answered) {
      this.answered = false;
      for (const { reject } of files) reject(new Error('asset request failed'));
      this.schedule();
      return;
    }
    this.broken = true;
    this.byAddress.clear();
    for (const { url, maximum, priority, needed, resolve, reject } of [...files, ...this.waiting.splice(0)]) this.single.fetch(url, maximum, priority, needed).then(resolve, reject);
  }
}
