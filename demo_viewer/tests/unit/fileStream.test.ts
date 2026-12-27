import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FileStream, type StreamWorker } from '../../src/scene/fileStream.ts';
import type { StreamReply, StreamRequest } from '../../src/scene/fileStream.worker.ts';
import { LOAD_PRIORITY } from '../../src/scene/loadQueue.ts';

const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
const url = (name: string): URL => new URL(name, 'http://127.0.0.1/local/');

function setup() {
  const sent: StreamRequest[] = [], alone: string[] = [];
  const worker: StreamWorker = { postMessage: request => { sent.push(request); }, onmessage: null, terminate: () => {} };
  const stream = new FileStream(url(''), worker, { fetch: async one => { alone.push(one.href); return new Uint8Array([1]); }, raise: () => {} });
  const asked = (): { number: number; target: string }[] => sent.flatMap(request => 'files' in request ? request.files : []);
  const reply = (data: StreamReply): void => { worker.onmessage!({ data } as MessageEvent<StreamReply>); };
  const answer = (target: string, bytes: number[], status = 200): void => reply({ number: asked().find(file => file.target === target)!.number, status, buffer: new Uint8Array(bytes).buffer });
  return { sent, alone, stream, asked, reply, answer };
}

test('the most urgent files go first, and answers come in any order', async () => {
  const { sent, stream, asked, answer } = setup();
  const far = stream.fetch(url('model/a%20b?level=1'), 10, LOAD_PRIORITY.decor), near = stream.fetch(url('texture/x?limit=2'), 1, LOAD_PRIORITY.people);
  const gone = stream.fetch(url('skin/1'), 10, LOAD_PRIORITY.decor);
  await settle();
  assert.deepEqual(sent[0], { url: 'ws://127.0.0.1/local/stream' });
  assert.deepEqual(asked().map(({ target }) => target), ['texture/x?limit=2', 'model/a%20b?level=1', 'skin/1']);
  answer('model/a%20b?level=1', [7]);
  assert.deepEqual([...await far], [7]);
  answer('texture/x?limit=2', [1, 2]);
  await assert.rejects(near, /byte limit/);
  answer('skin/1', [], 404);
  await assert.rejects(gone, /404/);
});

test('each answer makes room for the file that is the most urgent one by then', async () => {
  const { stream, asked, answer } = setup();
  let failed = 0;
  for (let i = 0; i < 100; i++) stream.fetch(url(`texture/${i}`), 1, LOAD_PRIORITY.details).catch(() => { failed++; });
  await settle();
  const first = asked().length;
  assert.ok(first < 100);
  stream.raise(url('texture/99'), LOAD_PRIORITY.walls);
  answer('texture/0', [1]);
  await settle();
  assert.deepEqual(asked().slice(first).map(({ target }) => target), ['texture/99']);
  stream.dispose();
  await settle();
  assert.equal(failed, 99, 'nobody waits for ever');
});

test('without a connection every file is a request of its own', async () => {
  const { alone, stream, asked, reply } = setup();
  const file = stream.fetch(url('skin/1'), 9, LOAD_PRIORITY.shown);
  await settle();
  reply({ closed: true });
  assert.deepEqual([...await file], [1]);
  await stream.fetch(url('skin/2'), 9, LOAD_PRIORITY.shown);
  assert.deepEqual(alone, [url('skin/1').href, url('skin/2').href]);
  assert.equal(asked().length, 1);

  const other = setup();
  const [before, lost] = ['skin/3', 'skin/4'].map(name => other.stream.fetch(url(name), 9, LOAD_PRIORITY.shown));
  await settle();
  other.answer('skin/3', [3]);
  other.reply({ closed: true });
  await before;
  await assert.rejects(lost, /failed/, 'a server that went away can come back');
  void other.stream.fetch(url('skin/5'), 9, LOAD_PRIORITY.shown);
  await settle();
  assert.equal(other.asked().at(-1)!.target, 'skin/5');
});

test('a file that nobody needs any more is never asked for', async () => {
  const { stream, asked } = setup();
  const old = assert.rejects(stream.fetch(url('texture/1'), 1, LOAD_PRIORITY.shown, () => false), /no longer needed/);
  void stream.fetch(url('texture/2'), 1, LOAD_PRIORITY.details, () => true);
  await settle();
  await old;
  assert.deepEqual(asked().map(({ target }) => target), ['texture/2']);
});
