import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SoundFiles } from '../../src/audio/soundFiles.ts';

const settle = (): Promise<void> => new Promise(done => { setTimeout(done, 5); });

function setup(): { files: SoundFiles; asked: string[]; answer: (() => void)[] } {
  const asked: string[] = [], answer: (() => void)[] = [];
  const load = (url: string, options?: RequestInit): Promise<Response> => new Promise(done => {
    asked.push(`${decodeURIComponent(url).replace('/local/sound/', '')} ${options?.priority ?? 'usual'}`);
    answer.push(() => { done(new Response(url.includes('prefabs') ? '{}' : new Uint8Array(4))); });
  });
  const decode = (): Promise<AudioBuffer> => Promise.resolve({ duration: 1, length: 1000, sampleRate: 1000, numberOfChannels: 1, getChannelData: () => new Float32Array(1000) } as unknown as AudioBuffer);
  return { files: new SoundFiles(decode, load), asked, answer };
}

test('a prefab whose sound is due does not wait for the others', async () => {
  const { files, asked } = setup();
  for (let i = 0; i < 60; i++) files.prefab(`p${i}`);
  await settle();
  assert.equal(asked.length, 2);
  files.withPrefab('p59', () => {}, true);
  files.withPrefab('shot', () => {}, true);
  await settle();
  assert.deepEqual(asked.slice(2), ['prefabs/p59|shot high']);
});

test('recordings for later load a few at a time, and one that is due at once', async () => {
  const { files, asked, answer } = setup();
  for (const name of ['a', 'b', 'c', 'd', 'e']) files.preload(name, true);
  files.preload('a', true);
  await settle();
  assert.deepEqual(asked, ['clip/a low', 'clip/b low', 'clip/c low']);
  const due = files.clip('e', true);
  assert.ok(due instanceof Promise);
  assert.equal(asked[3], 'clip/e high');
  answer[3]();
  const buffer = await due;
  assert.equal(files.clip('e', true), buffer);
  assert.ok(files.clip('e') instanceof Promise, 'both sides are another recording');
  answer[0]();
  await settle();
  assert.equal(asked.at(-1), 'clip/d low');
  answer.forEach(done => { done(); });
  await settle();
  assert.equal(files.memory.clips, 6);
});
