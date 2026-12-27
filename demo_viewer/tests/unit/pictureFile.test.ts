import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pictureName, savedText } from '../../src/state/pictureFile.ts';

test('a picture is called after the demo and the time', () => {
  assert.equal(pictureName('raid night-1.dem', 1_070_000, false), 'raid_night-1_17-50.png');
  assert.equal(pictureName('raid night-1.dem', 1_070_000, true), 'raid_night-1_1070s.png');
});

test('the window tells where a picture is, and nothing about exports', () => {
  assert.equal(savedText('a_1-00.png', 'Downloads'), 'Picture saved in Downloads.');
  assert.equal(savedText('a-chat.jsonl', 'Downloads'), null);
});
