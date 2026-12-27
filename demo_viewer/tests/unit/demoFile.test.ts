import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDemoFile } from '../../src/replay/demoFile.ts';

test('the first bytes of a file tell a demo, whatever its name is', async () => {
  for (const [start, expected] of [
    ['\x10RUST DEMO FORMAT\x01\x02', true], ['RUSTPACK\x05', true], ['PK\x03\x04rest', true],
    ['\x89PNG\r\n', false], ['\x10RUST DEMO', false], ['PK\x05\x06', false], ['', false],
  ] as const) assert.equal(await isDemoFile(new File([start], 'photo.png')), expected, JSON.stringify(start));
});

test('only the start of a large file is read', async () => {
  const sizes: number[] = [];
  const file = new Blob(['RUSTPACK', 'x'.repeat(1000)]);
  await isDemoFile(Object.assign(file, { slice: (from: number, to: number) => { sizes.push(to - from); return new Blob(['RUSTPACK']); } }));
  assert.deepEqual(sizes, [17]);
});

test('a folder or a file that cannot be read is no demo', async () => {
  const broken = { slice: () => ({ arrayBuffer: () => Promise.reject(new Error('no')) }) } as unknown as Blob;
  assert.equal(await isDemoFile(broken), false);
});
